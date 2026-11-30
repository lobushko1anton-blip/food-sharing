-- Preserve the existing RPC signature, privileges and decision handling.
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
    -- Check before replay lookup so even an older decision cannot be replayed by its owner.
    if exists (
      select 1 from public.dishes as dish where dish.id = dish_id and dish.owner_id = actor
    ) then
      raise exception 'Owners cannot moderate their own dish' using errcode = '42501';
    end if;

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
