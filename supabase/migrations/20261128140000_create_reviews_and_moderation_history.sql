create table public.reviews (
  id text primary key default ('rev-' || gen_random_uuid()::text) check (btrim(id) <> ''),
  booking_id text not null unique,
  dish_id text not null,
  buyer_id uuid not null,
  seller_id uuid not null,
  buyer_name text not null check (private.trim_message_body(buyer_name) <> ''),
  quality smallint not null check (quality between 1 and 5),
  freshness smallint not null check (freshness between 1 and 5),
  rating numeric generated always as ((quality + freshness)::numeric / 2) stored,
  body text not null check (
    body = private.trim_message_body(body) and body <> ''
    and char_length(body) + regexp_count(body, U&'[\+010000-\+10FFFF]') <= 1000
  ),
  -- Missing legacy timestamps stay unknown. The live RPC supplies both.
  created_at timestamptz check (isfinite(created_at)),
  updated_at timestamptz check (isfinite(updated_at) and (created_at is null or updated_at >= created_at)),
  hidden_at timestamptz check (isfinite(hidden_at)),
  check (buyer_id <> seller_id),
  constraint reviews_booking_context_fkey foreign key (booking_id, dish_id, buyer_id, seller_id)
    references public.bookings (id, dish_id, buyer_id, seller_id) on delete restrict
);

create index reviews_buyer_history_idx on public.reviews (buyer_id, created_at desc nulls last, id);
create index reviews_seller_history_idx on public.reviews (seller_id, created_at desc nulls last, id);
create index reviews_public_dish_idx on public.reviews (dish_id, created_at desc nulls last, id) where hidden_at is null;
create index reviews_public_seller_idx on public.reviews (seller_id) include (rating) where hidden_at is null;

alter table public.reviews enable row level security;
revoke all on table public.reviews from public, anon, authenticated, service_role;
grant select on table public.reviews to authenticated;
create policy reviews_participants_read on public.reviews for select to authenticated
  using ((select auth.uid()) in (buyer_id, seller_id));

comment on column public.reviews.hidden_at is 'Visibility marker for trusted maintenance. The client API has no hide, edit or delete operation.';

create function private.create_review(p_booking_id text, p_quality integer, p_freshness integer, p_body text)
returns public.reviews
language plpgsql security definer set search_path = ''
as $$
declare
  actor uuid := auth.uid();
  reviewed public.bookings;
  result public.reviews;
  review_body text := private.trim_message_body(p_body);
  recorded_at timestamptz;
begin
  if actor is null or private.read_my_role() is distinct from 'buyer' then
    raise exception 'Review is forbidden' using errcode = '42501';
  end if;
  select booking.* into reviewed from public.bookings as booking
  where booking.id = p_booking_id and booking.buyer_id = actor and booking.seller_id <> actor;
  if not found then
    raise exception 'Booking is unavailable for review' using errcode = '42501';
  end if;
  -- Received bookings are terminal in the existing booking RPC.
  if reviewed.status <> 'received' then
    raise exception 'Only received bookings can be reviewed' using errcode = '23514';
  end if;
  if p_quality is null or p_quality not between 1 and 5
    or p_freshness is null or p_freshness not between 1 and 5
    or coalesce(review_body, '') = ''
    or char_length(review_body) + regexp_count(review_body, U&'[\+010000-\+10FFFF]') > 1000
  then
    raise exception 'Provide ratings from 1 to 5 and up to 1000 UTF-16 units of review text' using errcode = '23514';
  end if;

  recorded_at := clock_timestamp();
  insert into public.reviews (booking_id, dish_id, buyer_id, seller_id, buyer_name, quality, freshness, body, created_at, updated_at)
  select reviewed.id, reviewed.dish_id, actor, reviewed.seller_id, profile.display_name,
    p_quality, p_freshness, review_body, recorded_at, recorded_at
  from public.profiles as profile where profile.id = actor
  on conflict (booking_id) do nothing
  returning * into result;
  if found then
    insert into public.notifications (recipient_id, kind, event_key, title, body, dish_id, booking_id,
      dish_title, booking_reference, created_at, updated_at)
    values (result.seller_id, 'review', 'review:' || result.id, 'Новий відгук',
      result.buyer_name || ' оцінив(ла) страву «' || reviewed.dish_title || '».', result.dish_id,
      result.booking_id, reviewed.dish_title, reviewed.reference, recorded_at, recorded_at);
    return result;
  end if;

  select review.* into strict result from public.reviews as review where review.booking_id = reviewed.id;
  if result.quality <> p_quality or result.freshness <> p_freshness or result.body <> review_body then
    raise exception 'This booking already has a different review' using errcode = '23505';
  end if;
  return result;
end;
$$;

create function public.create_review(p_booking_id text, p_quality integer, p_freshness integer, p_body text)
returns public.reviews
language sql security invoker set search_path = ''
as $$ select private.create_review(p_booking_id, p_quality, p_freshness, p_body); $$;

revoke all on function private.create_review(text, integer, integer, text), public.create_review(text, integer, integer, text)
  from public, anon, authenticated, service_role;
grant execute on function private.create_review(text, integer, integer, text), public.create_review(text, integer, integer, text)
  to authenticated;

-- Explicit public projection. The view owner can read reviews, so keep the public catalog
-- predicate and visibility filter in the view. Booking IDs and buyer UUIDs never leave it.
create view public.dish_reviews with (security_barrier = true) as
select review.id, review.dish_id, review.buyer_name, review.quality, review.freshness,
  review.rating, review.body, review.created_at, review.updated_at
from public.reviews as review
join public.catalog_dishes as dish on dish.id = review.dish_id
where review.hidden_at is null;

create view public.dish_ratings with (security_invoker = true) as
select dish.id as dish_id, avg(review.rating) as rating, count(review.id) as review_count
from public.catalog_dishes as dish
left join public.dish_reviews as review on review.dish_id = dish.id
group by dish.id;

revoke all on table public.dish_reviews, public.dish_ratings from public, anon, authenticated, service_role;
grant select on table public.dish_reviews, public.dish_ratings to anon, authenticated;

-- Public seller summaries for one catalog page or one profile. The aggregate deliberately
-- includes visible reviews of past dishes without publishing their IDs or review text.
create function public.get_seller_ratings(p_seller_ids uuid[])
returns table (seller_id uuid, seller_display_name text, rating numeric, review_count bigint)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if coalesce(cardinality(p_seller_ids), 0) > 100 then
    raise exception 'Request at most 100 seller IDs' using errcode = '22023';
  end if;
  return query
    select requested.id,
      case when totals.review_count > 0
        or exists (select 1 from public.catalog_dishes as dish where dish.owner_id = requested.id)
        or (requested.id = (select auth.uid()) and (select private.read_my_role()) = 'cook')
      then profile.display_name end,
      totals.rating, totals.review_count
    from (select distinct item.id from unnest(p_seller_ids) as item(id) where item.id is not null) as requested
    left join public.profiles as profile on profile.id = requested.id
    cross join lateral (
      select avg(review.rating) as rating, count(*) as review_count
      from public.reviews as review where review.seller_id = requested.id and review.hidden_at is null
    ) as totals;
end;
$$;

revoke all on function public.get_seller_ratings(uuid[]) from public, anon, authenticated, service_role;
grant execute on function public.get_seller_ratings(uuid[]) to anon, authenticated;

alter table public.dishes add column moderation_submission_id uuid;
comment on column public.dishes.moderation_submission_id is 'Version of the submitted content for moderation requests. Changes on each new submission.';

-- Give pending listings a version without changing their historical update time.
alter table public.dishes disable trigger set_dishes_updated_at;
update public.dishes set moderation_submission_id = gen_random_uuid() where status = 'pending';
alter table public.dishes enable trigger set_dishes_updated_at;

alter table public.dishes add constraint dishes_pending_submission_version
  check (status <> 'pending' or moderation_submission_id is not null);

create function private.version_dish_submission()
returns trigger
language plpgsql set search_path = ''
as $$
begin
  if new.status = 'pending' then
    if tg_op = 'INSERT' or old.status <> 'pending' then
      new.moderation_submission_id := gen_random_uuid();
    end if;
  end if;
  return new;
end;
$$;

revoke all on function private.version_dish_submission() from public, anon, authenticated, service_role;
create trigger dishes_version_submission before insert or update of status on public.dishes
  for each row execute function private.version_dish_submission();

create table public.moderation_decisions (
  id text primary key default ('mod-' || gen_random_uuid()::text) check (btrim(id) <> ''),
  dish_id text not null references public.dishes (id) on delete restrict,
  moderator_id uuid not null references auth.users (id) on delete restrict,
  moderator_name text not null check (private.trim_message_body(moderator_name) <> ''),
  submission_id uuid,
  request_id uuid,
  decision text not null,
  previous_status text not null check (previous_status = 'pending'),
  new_status text not null,
  reason text,
  decided_at timestamptz not null default clock_timestamp() check (isfinite(decided_at)),
  unique (dish_id, submission_id),
  unique (moderator_id, request_id),
  check (request_id is null or submission_id is not null),
  check (
    (decision = 'approved' and new_status = 'published' and reason is null)
    or (decision = 'rejected' and new_status = 'rejected'
      and reason is not null and reason <> '' and reason = private.trim_message_body(reason))
  )
);

create index moderation_decisions_dish_history_idx on public.moderation_decisions (dish_id, decided_at desc, id);
create index moderation_decisions_moderator_history_idx on public.moderation_decisions (moderator_id, decided_at desc, id);

alter table public.moderation_decisions enable row level security;
revoke all on table public.moderation_decisions from public, anon, authenticated, service_role;
grant select on table public.moderation_decisions to authenticated;
create policy moderation_decisions_moderator_read on public.moderation_decisions for select to authenticated
  using ((select private.read_my_role()) = 'moderator');

-- Keep the original status RPC and its wrapper. Moderation uses the same locked dish row
-- as content edits. The existing notification trigger now requires the journal entry.
create or replace function private.write_dish(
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
  expected_submission uuid;
  decision_request uuid;
  decision_reason text;
  decision_row public.moderation_decisions;
begin
  if action is null or action not in ('create', 'save', 'submit', 'pause', 'resume', 'approve', 'reject', 'delete') then
    raise exception 'Unknown dish action' using errcode = '22023';
  end if;
  if actor is null or actor_role is distinct from (
    case when action in ('approve', 'reject') then 'moderator' else 'cook' end
  ) then
    raise exception 'Dish operation is forbidden' using errcode = '42501';
  end if;

  if action in ('approve', 'reject') then
    if jsonb_typeof(details) is distinct from 'object'
      or details - array['submission_id', 'request_id'] <> '{}'::jsonb
      or jsonb_typeof(details -> 'submission_id') is distinct from 'string'
      or jsonb_typeof(details -> 'request_id') is distinct from 'string'
    then
      raise exception 'Moderation requires a submission UUID and a request UUID' using errcode = '22023';
    end if;
    expected_submission := (details ->> 'submission_id')::uuid;
    decision_request := (details ->> 'request_id')::uuid;

    decision_reason := case when action = 'reject' then nullif(private.trim_message_body(rejection_reason), '') end;
    if action = 'reject' and decision_reason is null then
      raise exception 'A rejection reason is required' using errcode = '23514';
    end if;
    if action = 'approve' and rejection_reason is not null then
      raise exception 'Approval does not accept a rejection reason' using errcode = '22023';
    end if;

    -- Serialize retries for the same moderator and key even across different dishes.
    perform pg_advisory_xact_lock(hashtextextended('moderation:' || actor::text || ':' || decision_request::text, 0));
    select entry.* into decision_row from public.moderation_decisions as entry
    where entry.moderator_id = actor and entry.request_id = decision_request;
    if found then
      if decision_row.dish_id is distinct from dish_id
        or decision_row.submission_id <> expected_submission
        or decision_row.decision <> (case when action = 'approve' then 'approved' else 'rejected' end)
        or decision_row.reason is distinct from decision_reason
      then
        raise exception 'Request UUID is already used for a different moderation decision' using errcode = '22023';
      end if;

      select dish.* into current_dish from public.dishes as dish
      where dish.id = dish_id and dish.deleted_at is null
        and dish.moderation_submission_id = expected_submission and dish.status = decision_row.new_status
      for update;
      if not found then
        raise exception 'Decision already recorded for a previous dish state' using errcode = '23514';
      end if;
      return current_dish;
    end if;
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
    if actor_role = 'moderator' and expected_submission is distinct from current_dish.moderation_submission_id then
      raise exception 'Dish submission has changed' using errcode = '23514';
    end if;
    if action in ('submit', 'resume', 'approve') then perform private.validate_dish_submission(current_dish); end if;
    if action in ('approve', 'reject') then
      insert into public.moderation_decisions (
        dish_id, moderator_id, moderator_name, submission_id, request_id, decision, previous_status, new_status, reason
      )
      select current_dish.id, actor, profile.display_name, current_dish.moderation_submission_id, decision_request,
        case when action = 'approve' then 'approved' else 'rejected' end, current_dish.status,
        case when action = 'approve' then 'published' else 'rejected' end, decision_reason
      from public.profiles as profile where profile.id = actor;
    end if;
    update public.dishes as dish set
      status = case action when 'submit' then 'pending' when 'pause' then 'paused'
        when 'reject' then 'rejected' else 'published' end,
      moderation_reason = decision_reason
    where dish.id = current_dish.id returning dish.* into current_dish;
  end if;
  return current_dish;
end;
$$;

-- Replace the function behind the existing pending-to-decision trigger.
create or replace function private.on_dish_moderated()
returns trigger
language plpgsql set search_path = ''
as $$
declare
  entry public.moderation_decisions;
begin
  select decision.* into entry from public.moderation_decisions as decision
  where decision.dish_id = new.id and decision.submission_id = old.moderation_submission_id and decision.request_id is not null
    and decision.moderator_id = auth.uid() and decision.previous_status = old.status
    and decision.new_status = new.status and decision.reason is not distinct from new.moderation_reason;
  if not found or private.read_my_role() is distinct from 'moderator' then
    raise exception 'A recorded moderation decision is required' using errcode = '42501';
  end if;

  insert into public.notifications (recipient_id, kind, event_key, title, body, dish_id, dish_title, created_at, updated_at)
  values (
    new.owner_id, case entry.decision when 'approved' then 'dish_approved' else 'dish_rejected' end,
    'moderation:' || entry.id,
    case entry.decision when 'approved' then 'Оголошення схвалено' else 'Оголошення відхилено' end,
    case entry.decision when 'approved' then 'Страву «' || new.title || '» опубліковано.'
      else 'Страву «' || new.title || '» відхилено: ' || entry.reason end,
    new.id, new.title, entry.decided_at, entry.decided_at
  );
  return new;
end;
$$;

notify pgrst, 'reload schema';
