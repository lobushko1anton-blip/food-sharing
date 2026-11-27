create sequence private.dish_public_code_seq as bigint;
revoke all on sequence private.dish_public_code_seq from public, anon, authenticated, service_role;

create table public.dishes (
  id text primary key default ('dish-' || gen_random_uuid()::text) check (btrim(id) <> ''),
  public_code text not null unique check (
    public_code ~ '^FS-D-([0-9]{6}|[1-9][0-9]{6,})$' and public_code <> 'FS-D-000000'
  ),
  owner_id uuid not null references auth.users(id) on delete restrict,
  title text not null default '',
  description text not null default '',
  category text not null default '',
  ingredients text[] not null default '{}',
  allergens text[] not null default '{}',
  portions_available integer not null default 0 check (portions_available >= 0),
  price numeric not null default 0 check (price >= 0 and price < 'Infinity'::numeric),
  is_free boolean not null default false check (not is_free or price = 0),
  location text not null default '',
  pickup_address jsonb,
  latitude double precision,
  longitude double precision,
  expires_at timestamptz check (pg_catalog.isfinite(expires_at)),
  status text not null default 'draft' check (status in ('draft', 'pending', 'published', 'paused', 'rejected')),
  moderation_reason text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  constraint dishes_coordinates_check check (
    (latitude is null and longitude is null) or (
      latitude is not null and longitude is not null and latitude between -90 and 90 and longitude between -180 and 180
    )
  ),
  constraint dishes_pickup_address_check check (
    pickup_address is null or (
      jsonb_typeof(pickup_address) = 'object'
      and pickup_address = jsonb_strip_nulls(jsonb_build_object(
        'street', pickup_address ->> 'street', 'houseNumber', pickup_address ->> 'houseNumber',
        'locality', pickup_address ->> 'locality', 'fullAddress', pickup_address ->> 'fullAddress'
      ))
    )
  ),
  check (array_position(ingredients, null) is null and array_position(allergens, null) is null),
  check (moderation_reason is null or (status = 'rejected' and btrim(moderation_reason) <> ''))
);

create index dishes_owner_created_idx on public.dishes (owner_id, created_at desc);
create index dishes_catalog_expiry_idx on public.dishes (expires_at)
  where status = 'published' and deleted_at is null and portions_available > 0;
create index dishes_moderation_queue_idx on public.dishes (created_at)
  where status = 'pending' and deleted_at is null;

create table public.dish_photos (
  id uuid primary key default gen_random_uuid(),
  dish_id text not null references public.dishes(id) on delete restrict,
  position smallint not null check (position between 0 and 4),
  storage_path text not null unique,
  uploaded_at timestamptz,
  created_at timestamptz not null default now(),
  removed_at timestamptz
);

create index dish_photos_dish_id_idx on public.dish_photos (dish_id);
create unique index dish_photos_active_position_idx on public.dish_photos (dish_id, position)
  where removed_at is null;

create trigger set_dishes_updated_at before update on public.dishes
  for each row execute function private.set_profile_updated_at();

alter table public.dishes enable row level security;
alter table public.dish_photos enable row level security;
revoke all on table public.dishes, public.dish_photos from public, anon, authenticated, service_role;
grant select on table public.dishes, public.dish_photos to anon, authenticated;

create policy dishes_catalog_read on public.dishes for select to anon, authenticated
  using (deleted_at is null and status = 'published' and portions_available > 0 and expires_at > now());

create policy dishes_owner_or_moderator_read on public.dishes for select to authenticated
  using (
    deleted_at is null and (
      ((select private.read_my_role()) = 'cook' and owner_id = (select auth.uid()))
      or ((select private.read_my_role()) = 'moderator' and status <> 'draft')
    )
  );

-- The catalog stays public-only even when its caller can also read private dishes.
create view public.catalog_dishes with (security_invoker = true) as
  select dish.* from public.dishes as dish
  where dish.deleted_at is null and dish.status = 'published'
    and dish.portions_available > 0 and dish.expires_at > now();
revoke all on table public.catalog_dishes from public, anon, authenticated, service_role;
grant select on table public.catalog_dishes to anon, authenticated;

create policy dish_photos_read on public.dish_photos for select to anon, authenticated
  using (
    removed_at is null
    and exists (
      select 1 from public.dishes as dish
      where dish.id = dish_photos.dish_id
        and (dish.owner_id = (select auth.uid()) or uploaded_at is not null)
    )
  );

create function private.validate_dish_submission(dish public.dishes)
returns void
language plpgsql
set search_path = ''
as $$
begin
  if btrim(dish.title) = '' or btrim(dish.description) = '' or btrim(dish.category) = ''
    or not exists (select 1 from unnest(dish.ingredients) as ingredient where btrim(ingredient) <> '')
    or dish.portions_available < 1 or (not dish.is_free and dish.price <= 0)
    or btrim(dish.location) = '' or dish.latitude is null or dish.longitude is null
    or dish.expires_at is null or dish.expires_at <= now()
    or not exists (
      select 1 from public.dish_photos as photo where photo.dish_id = dish.id and photo.removed_at is null
    )
    or exists (
      select 1 from public.dish_photos as photo where photo.dish_id = dish.id and photo.removed_at is null
        and photo.uploaded_at is null
    )
  then
    raise exception 'Dish is incomplete, expired or has unconfirmed photos' using errcode = '23514';
  end if;
end;
$$;

-- Both dish and photo mutations lock the same parent row before changing content or status.
create function private.write_dish(
  action text, dish_id text, details jsonb, rejection_reason text
)
returns public.dishes
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  actor_role text := private.read_my_role();
  current_dish public.dishes;
  fields public.dishes;
  next_code text;
begin
  if action is null or action not in ('create', 'save', 'submit', 'pause', 'resume', 'approve', 'reject', 'delete') then
    raise exception 'Unknown dish action' using errcode = '22023';
  end if;
  if actor is null or actor_role is distinct from (
    case when action in ('approve', 'reject') then 'moderator' else 'cook' end
  ) then
    raise exception 'Dish operation is forbidden' using errcode = '42501';
  end if;

  if action = 'create' then
    if dish_id is not null then
      raise exception 'Dish IDs are assigned by the server' using errcode = '22023';
    end if;
    next_code := nextval('private.dish_public_code_seq'::regclass)::text;
    insert into public.dishes (owner_id, public_code)
    values (actor, 'FS-D-' || lpad(next_code, greatest(6, length(next_code)), '0'))
    returning * into current_dish;
  else
    select dish.* into current_dish from public.dishes as dish
    where dish.id = dish_id and dish.deleted_at is null
      and ((actor_role = 'cook' and dish.owner_id = actor)
        or (actor_role = 'moderator' and dish.status = 'pending'))
    for update;
    if not found then raise exception 'Dish is unavailable for this operation' using errcode = '42501'; end if;
  end if;

  if action in ('create', 'save') then
    if details is not null and (
      jsonb_typeof(details) <> 'object' or details - array[
        'title', 'description', 'category', 'ingredients', 'allergens', 'portions_available',
        'price', 'is_free', 'location', 'pickup_address', 'latitude', 'longitude', 'expires_at'
      ] <> '{}'::jsonb
    ) then
      raise exception 'Invalid or protected dish fields' using errcode = '22023';
    end if;
    fields := jsonb_populate_record(current_dish, coalesce(details, '{}'::jsonb));
    update public.dishes as dish set
      title = btrim(fields.title), description = btrim(fields.description), category = btrim(fields.category),
      ingredients = fields.ingredients, allergens = fields.allergens,
      portions_available = fields.portions_available, price = case when fields.is_free then 0 else fields.price end,
      is_free = fields.is_free, location = btrim(fields.location), pickup_address = fields.pickup_address,
      latitude = fields.latitude, longitude = fields.longitude, expires_at = fields.expires_at,
      status = 'draft', moderation_reason = null
    where dish.id = current_dish.id returning dish.* into current_dish;
  elsif action = 'delete' then
    update public.dishes as dish set deleted_at = clock_timestamp()
    where dish.id = current_dish.id returning dish.* into current_dish;
  else
    if (action = 'submit' and current_dish.status <> 'draft')
      or (action = 'pause' and current_dish.status <> 'published')
      or (action = 'resume' and current_dish.status <> 'paused')
    then raise exception 'Invalid dish status transition' using errcode = '23514'; end if;
    if action in ('submit', 'resume', 'approve') then perform private.validate_dish_submission(current_dish); end if;
    if action = 'reject' and nullif(btrim(rejection_reason), '') is null then
      raise exception 'A rejection reason is required' using errcode = '23514';
    end if;
    update public.dishes as dish set
      status = case action when 'submit' then 'pending' when 'pause' then 'paused'
        when 'reject' then 'rejected' else 'published' end,
      moderation_reason = case when action = 'reject' then btrim(rejection_reason) end
    where dish.id = current_dish.id returning dish.* into current_dish;
  end if;
  return current_dish;
end;
$$;

create function private.write_dish_photo(
  action text, dish_id text, photo_id uuid, photo_position integer
)
returns public.dish_photos
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  locked_dish text;
  photo public.dish_photos;
begin
  if actor is null or private.read_my_role() is distinct from 'cook' then
    raise exception 'Photo operation is forbidden' using errcode = '42501';
  end if;
  select dish.id into locked_dish from public.dishes as dish
  where dish.id = write_dish_photo.dish_id and dish.owner_id = actor
    and dish.status = 'draft' and dish.deleted_at is null
  for update;
  if not found then raise exception 'Photos can only be changed on an owned draft' using errcode = '42501'; end if;

  if action = 'add' then
    photo.id := gen_random_uuid();
    insert into public.dish_photos (id, dish_id, position, storage_path)
    values (photo.id, locked_dish, photo_position, actor::text || '/' || photo.id::text)
    returning * into photo;
  elsif action in ('confirm', 'remove') then
    select existing.* into photo from public.dish_photos as existing
    where existing.id = photo_id and existing.dish_id = locked_dish and existing.removed_at is null;
    if not found then raise exception 'Photo is unavailable' using errcode = '42501'; end if;
    if action = 'remove' then
      update public.dish_photos as existing set removed_at = clock_timestamp()
      where existing.id = photo.id returning existing.* into photo;
    elsif photo.uploaded_at is null then
      if not exists (
        select 1 from storage.objects as object
        where object.bucket_id = 'dish-photos' and object.name = photo.storage_path
          and object.owner_id = actor::text
          and object.metadata ->> 'mimetype' in ('image/jpeg', 'image/png', 'image/webp')
          and (object.metadata ->> 'size')::bigint between 1 and 1000000
      ) then raise exception 'Photo upload is missing or invalid' using errcode = '23514'; end if;
      update public.dish_photos as existing set uploaded_at = clock_timestamp()
      where existing.id = photo.id returning existing.* into photo;
    end if;
  else
    raise exception 'Unknown photo action' using errcode = '22023';
  end if;
  return photo;
end;
$$;

create function public.write_dish(
  action text, dish_id text default null, details jsonb default null, rejection_reason text default null
)
returns public.dishes
language sql security invoker set search_path = ''
as $$ select private.write_dish(action, dish_id, details, rejection_reason); $$;

create function public.write_dish_photo(
  action text, dish_id text, photo_id uuid default null, photo_position integer default null
)
returns public.dish_photos
language sql security invoker set search_path = ''
as $$ select private.write_dish_photo(action, dish_id, photo_id, photo_position); $$;

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dish-photos', 'dish-photos', false, 1000000, array['image/jpeg', 'image/png', 'image/webp']);

create function private.can_upload_dish_photo(object_name text)
returns boolean
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  locked_dish text;
begin
  if actor is null or private.read_my_role() is distinct from 'cook' then return false; end if;
  select dish.id into locked_dish from public.dishes as dish
  join public.dish_photos as photo on photo.dish_id = dish.id
  where photo.storage_path = object_name and dish.owner_id = actor
    and dish.status = 'draft' and dish.deleted_at is null
  for update of dish;
  return found and exists (
    select 1 from public.dish_photos as photo where photo.dish_id = locked_dish
      and photo.storage_path = object_name and photo.removed_at is null and photo.uploaded_at is null
  );
end;
$$;

create function private.can_clean_up_dish_photo(object_name text)
returns boolean
language sql stable security definer set search_path = ''
as $$
  select (select private.read_my_role()) = 'cook' and exists (
    select 1 from public.dish_photos as photo join public.dishes as dish on dish.id = photo.dish_id
    where photo.storage_path = object_name and photo.removed_at is not null and dish.owner_id = (select auth.uid())
  );
$$;

revoke all on function private.validate_dish_submission(public.dishes),
  private.can_upload_dish_photo(text), private.can_clean_up_dish_photo(text),
  private.write_dish(text, text, jsonb, text), public.write_dish(text, text, jsonb, text),
  private.write_dish_photo(text, text, uuid, integer), public.write_dish_photo(text, text, uuid, integer)
  from public, anon, authenticated, service_role;
grant execute on function private.can_upload_dish_photo(text), private.can_clean_up_dish_photo(text),
  private.write_dish(text, text, jsonb, text), public.write_dish(text, text, jsonb, text),
  private.write_dish_photo(text, text, uuid, integer), public.write_dish_photo(text, text, uuid, integer)
  to authenticated;

create policy dish_photo_objects_read on storage.objects for select to anon, authenticated
  using (
    bucket_id = 'dish-photos'
    -- A direct download rechecks visibility even after an announcement is paused or removed.
    and storage.allow_any_operation(array[
      'object.get_authenticated', 'object.get_authenticated_info', 'object.head_authenticated_info'
    ])
    and exists (
      select 1 from public.dish_photos as photo where photo.storage_path = objects.name
    )
  );

-- Standard uploads only. A signed upload could otherwise outlive the draft reservation.
create policy dish_photo_objects_upload on storage.objects for insert to authenticated
  with check (
    bucket_id = 'dish-photos' and owner_id = (select auth.uid()::text)
    and storage.allow_only_operation('object.upload') and private.can_upload_dish_photo(name)
  );

create policy dish_photo_objects_read_for_cleanup on storage.objects for select to authenticated
  using (
    bucket_id = 'dish-photos' and storage.allow_any_operation(array['object.delete', 'object.delete_many'])
    and private.can_clean_up_dish_photo(name)
  );

create policy dish_photo_objects_delete on storage.objects for delete to authenticated
  using (bucket_id = 'dish-photos' and private.can_clean_up_dish_photo(name));
