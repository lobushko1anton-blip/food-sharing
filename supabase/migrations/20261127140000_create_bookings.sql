-- Composite keys bind both the seller and the snapshot photo to this dish.
alter table public.dishes add constraint dishes_id_owner_key unique (id, owner_id);
alter table public.dish_photos add constraint dish_photos_dish_id_id_key unique (dish_id, id);

create table public.bookings (
  id text primary key check (btrim(id) <> ''),
  reference text not null unique check (reference ~ '^FS-[A-Z0-9]+$'),
  request_id uuid,
  dish_id text not null,
  buyer_id uuid not null references auth.users(id) on delete restrict,
  seller_id uuid not null,
  dish_title text not null,
  buyer_name text not null,
  seller_name text not null,
  cover_photo_id uuid,
  location text not null,
  pickup_address jsonb check (pickup_address is null or jsonb_typeof(pickup_address) = 'object'),
  portions integer not null check (portions > 0),
  unit_price numeric not null check (unit_price >= 0 and unit_price < 'Infinity'::numeric),
  is_free boolean not null check (is_free = (unit_price = 0)),
  total_price numeric generated always as (unit_price * portions) stored,
  status text not null default 'active' check (status in ('active', 'received', 'cancelled')),
  pickup_at timestamptz check (isfinite(pickup_at)),
  dish_expires_at timestamptz check (isfinite(dish_expires_at)),
  seller_comment text check (char_length(seller_comment) + regexp_count(seller_comment, U&'[\+010000-\+10FFFF]') <= 1000),
  created_at timestamptz check (isfinite(created_at)),
  updated_at timestamptz not null default now() check (isfinite(updated_at)),
  received_at timestamptz check (received_at is null or (isfinite(received_at) and status = 'received')),
  handed_off_at timestamptz check (handed_off_at is null or (
    isfinite(handed_off_at) and status = 'received'
    and (created_at is null or handed_off_at >= created_at)
    and (received_at is null or handed_off_at <= received_at)
    and (dish_expires_at is null or handed_off_at < dish_expires_at)
  )),
  cancelled_at timestamptz check (cancelled_at is null or (isfinite(cancelled_at) and status = 'cancelled')),
  constraint bookings_no_self_booking check (buyer_id <> seller_id),
  constraint bookings_request_key unique (buyer_id, request_id),
  constraint bookings_new_timestamps check (
    request_id is null or (created_at is not null and dish_expires_at is not null and
      (status <> 'received' or received_at is not null) and
      (status <> 'cancelled' or cancelled_at is not null))
  ),
  constraint bookings_dish_seller_fkey foreign key (dish_id, seller_id)
    references public.dishes (id, owner_id) on delete restrict,
  constraint bookings_dish_cover_fkey foreign key (dish_id, cover_photo_id)
    references public.dish_photos (dish_id, id) on delete restrict
);

comment on column public.bookings.received_at is 'Server time at which receipt was recorded, not evidence of physical handoff.';
comment on column public.bookings.handed_off_at is 'Actual handoff time only when independently established. No client RPC sets it.';
comment on column public.bookings.dish_expires_at is 'Expiration copied when booked. Later listing edits cannot extend this deadline.';

create index bookings_buyer_history_idx on public.bookings (buyer_id, created_at desc nulls last, id);
create index bookings_seller_history_idx on public.bookings (seller_id, created_at desc nulls last, id);
create index bookings_dish_idx on public.bookings (dish_id);
create index bookings_dish_active_idx on public.bookings (dish_id) where status = 'active';

alter table public.bookings enable row level security;
revoke all on table public.bookings from public, anon, authenticated, service_role;
grant select on table public.bookings to authenticated;

create policy bookings_participants_read on public.bookings for select to authenticated
  using (
    ((select private.read_my_role()) = 'buyer' and buyer_id = (select auth.uid()))
    or ((select private.read_my_role()) = 'cook' and seller_id = (select auth.uid()))
  );

-- A seller may edit available stock. Keep enough integer capacity to release all active reservations.
create function private.check_dish_reservation_capacity()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.portions_available::bigint + (
    select coalesce(sum(booking.portions), 0) from public.bookings as booking
    where booking.dish_id = new.id and booking.status = 'active'
  ) > 2147483647 then
    raise exception 'Available stock plus active reservations exceeds the supported quantity' using errcode = '23514';
  end if;
  return new;
end;
$$;

create trigger dishes_check_reservation_capacity
  before update of portions_available on public.dishes
  for each row when (new.portions_available > old.portions_available)
  execute function private.check_dish_reservation_capacity();

create function private.create_booking(
  p_dish_id text, p_portions integer, p_request_id uuid, p_pickup_at timestamptz, p_comment text
)
returns public.bookings
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  normalized_comment text := nullif(regexp_replace(p_comment, '^[[:space:]]+|[[:space:]]+$', '', 'g'), '');
  dish public.dishes;
  booking public.bookings;
  booking_id text;
  operation_at timestamptz;
  buyer_name text;
  seller_name text;
  cover_photo_id uuid;
begin
  if actor is null or private.read_my_role() is distinct from 'buyer' then
    raise exception 'Only a buyer can create a booking' using errcode = '42501';
  end if;
  if nullif(btrim(p_dish_id), '') is null or p_portions is null or p_portions < 1 or p_request_id is null then
    raise exception 'Dish ID, positive integer portions and a request UUID are required' using errcode = '22023';
  end if;

  -- Serialize retries even when the same buyer reuses the key with a different dish ID.
  perform pg_advisory_xact_lock(hashtext('food-sharing.booking:' || actor::text), hashtext(p_request_id::text));
  select existing.* into booking from public.bookings as existing
  where existing.buyer_id = actor and existing.request_id = p_request_id;
  if found then
    if booking.dish_id is distinct from p_dish_id or booking.portions is distinct from p_portions
      or booking.pickup_at is distinct from p_pickup_at or booking.seller_comment is distinct from normalized_comment then
      raise exception 'Request UUID is already used for different booking details' using errcode = '22023';
    end if;
    return booking;
  end if;

  select listed.* into dish from public.dishes as listed
  where listed.id = p_dish_id
  for update;
  if not found or dish.deleted_at is not null or dish.status <> 'published' then
    raise exception 'Dish is unavailable for booking' using errcode = '23514';
  end if;
  if dish.owner_id = actor then
    raise exception 'You cannot book your own dish' using errcode = '42501';
  end if;
  operation_at := clock_timestamp();
  if dish.expires_at is null or dish.expires_at <= operation_at then
    raise exception 'Dish is unavailable for booking' using errcode = '23514';
  end if;
  if p_portions > dish.portions_available then
    raise exception 'Not enough portions are available' using errcode = '23514';
  end if;
  if p_pickup_at is not null and (not isfinite(p_pickup_at) or p_pickup_at <= operation_at or p_pickup_at >= dish.expires_at) then
    raise exception 'Pickup must be in the future and before expiration' using errcode = '23514';
  end if;

  select buyer.display_name, seller.display_name into strict buyer_name, seller_name
  from public.profiles as buyer cross join public.profiles as seller
  where buyer.id = actor and seller.id = dish.owner_id;
  select photo.id into cover_photo_id from public.dish_photos as photo
  where photo.dish_id = dish.id and photo.removed_at is null and photo.uploaded_at is not null
  order by photo.position
  limit 1;

  update public.dishes as listed set portions_available = listed.portions_available - p_portions
  where listed.id = dish.id;

  loop
    booking_id := 'bkg-' || gen_random_uuid()::text;
    insert into public.bookings (
      id, reference, request_id, dish_id, buyer_id, seller_id, dish_title, buyer_name, seller_name,
      cover_photo_id, location, pickup_address, portions, unit_price, is_free,
      pickup_at, dish_expires_at, seller_comment, created_at, updated_at
    ) values (
      booking_id, 'FS-' || upper(right(booking_id, 8)), p_request_id, dish.id, actor, dish.owner_id, dish.title,
      buyer_name, seller_name, cover_photo_id, dish.location, dish.pickup_address, p_portions, dish.price, dish.is_free,
      p_pickup_at, dish.expires_at, normalized_comment, operation_at, operation_at
    ) on conflict (reference) do nothing
    returning * into booking;
    exit when found;
  end loop;
  return booking;
end;
$$;

create function private.finish_booking(p_booking_id text, p_status text)
returns public.bookings
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  actor_role text := private.read_my_role();
  booking public.bookings;
  current_expiration timestamptz;
  operation_at timestamptz;
begin
  if actor is null or p_status is null or p_status not in ('cancelled', 'received')
    or actor_role is distinct from (case p_status when 'cancelled' then 'buyer' else 'cook' end) then
    raise exception 'This booking operation is forbidden' using errcode = '42501';
  end if;
  select existing.* into booking from public.bookings as existing
  where existing.id = p_booking_id
    and (case p_status when 'cancelled' then existing.buyer_id else existing.seller_id end) = actor;
  if not found then raise exception 'Booking is unavailable' using errcode = '42501'; end if;

  -- Match the dish lock used by booking creation and listing edits.
  select listed.expires_at into strict current_expiration
  from public.dishes as listed where listed.id = booking.dish_id for update;
  select existing.* into strict booking from public.bookings as existing
  where existing.id = p_booking_id for update;

  if booking.status = p_status then return booking; end if;
  if booking.status <> 'active' then
    raise exception 'A completed or cancelled booking cannot change status' using errcode = '23514';
  end if;
  operation_at := clock_timestamp();
  -- The button can record server confirmation time only. A client cannot prove an earlier handoff.
  if p_status = 'received' and (
    booking.dish_expires_at is null or current_expiration is null
    or operation_at >= least(booking.dish_expires_at, current_expiration)
  ) then
    raise exception 'Receipt cannot be first recorded after the verified expiration deadline or without one'
      using errcode = '23514';
  end if;
  update public.bookings as existing set
    status = p_status,
    cancelled_at = case when p_status = 'cancelled' then operation_at end,
    received_at = case when p_status = 'received' then operation_at end,
    updated_at = operation_at
  where existing.id = booking.id returning existing.* into booking;

  if p_status = 'cancelled' then
    update public.dishes as listed set portions_available = listed.portions_available + booking.portions
    where listed.id = booking.dish_id;
  end if;
  return booking;
end;
$$;

create function public.create_booking(
  p_dish_id text, p_portions integer, p_request_id uuid,
  p_pickup_at timestamptz default null, p_comment text default null
)
returns public.bookings
language sql security invoker set search_path = ''
as $$ select private.create_booking(p_dish_id, p_portions, p_request_id, p_pickup_at, p_comment); $$;

create function public.cancel_booking(p_booking_id text)
returns public.bookings
language sql security invoker set search_path = ''
as $$ select private.finish_booking(p_booking_id, 'cancelled'); $$;

create function public.mark_booking_received(p_booking_id text)
returns public.bookings
language sql security invoker set search_path = ''
as $$ select private.finish_booking(p_booking_id, 'received'); $$;

revoke all on function private.check_dish_reservation_capacity(),
  private.create_booking(text, integer, uuid, timestamptz, text), private.finish_booking(text, text),
  public.create_booking(text, integer, uuid, timestamptz, text), public.cancel_booking(text), public.mark_booking_received(text)
  from public, anon, authenticated, service_role;
grant execute on function
  private.create_booking(text, integer, uuid, timestamptz, text), private.finish_booking(text, text),
  public.create_booking(text, integer, uuid, timestamptz, text), public.cancel_booking(text), public.mark_booking_received(text)
  to authenticated;
