create schema private;

-- Keep private out of the Data API's exposed schemas. USAGE below allows
-- the authenticated RPC wrappers to resolve only their granted helpers.
revoke all on schema private from public, anon, authenticated, service_role;

create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  first_name text not null check (first_name ~ '[^[:space:]]'),
  last_name text,
  display_name text not null check (display_name ~ '[^[:space:]]'),
  avatar_url text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table public.profile_private (
  user_id uuid primary key references auth.users (id) on delete cascade,
  bio text not null default '' check (char_length(bio) <= 1024),
  address jsonb,
  latitude double precision,
  longitude double precision,
  location_source text,
  location_accuracy double precision,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  constraint profile_location_is_complete check (
    (address is null and latitude is null and longitude is null
      and location_source is null and location_accuracy is null)
    or
    (address is not null and latitude is not null and longitude is not null
      and location_source is not null
      and latitude between -90 and 90 and longitude between -180 and 180
      and location_source in ('gps', 'manual')
      and (location_accuracy is null
        or (location_accuracy >= 0 and location_accuracy < 'Infinity'::double precision)))
  ),
  constraint profile_address_is_valid check (
    address is null or case jsonb_typeof(address)
      when 'string' then (address #>> '{}') ~ '[^[:space:]]'
      when 'object' then
        (address - array['street', 'houseNumber', 'locality', 'fullAddress']) = '{}'::jsonb
        and coalesce(jsonb_typeof(address -> 'street'), 'string') = 'string'
        and coalesce(jsonb_typeof(address -> 'houseNumber'), 'string') = 'string'
        and coalesce(jsonb_typeof(address -> 'locality'), 'string') = 'string'
        and coalesce(jsonb_typeof(address -> 'fullAddress'), 'string') = 'string'
        and (coalesce(address ->> 'street', '') || coalesce(address ->> 'houseNumber', '')
          || coalesce(address ->> 'locality', '') || coalesce(address ->> 'fullAddress', '')) ~ '[^[:space:]]'
      else false
    end
  )
);

create table private.user_roles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  role text not null default 'buyer' check (role in ('buyer', 'cook', 'moderator')),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table public.profiles enable row level security;
alter table public.profile_private enable row level security;
alter table private.user_roles enable row level security;

revoke all on table public.profiles, public.profile_private, private.user_roles
  from public, anon, authenticated, service_role;

grant select on table public.profiles, public.profile_private to authenticated;
grant update (first_name, last_name, display_name, avatar_url) on table public.profiles to authenticated;
grant update (bio, address, latitude, longitude, location_source, location_accuracy)
  on table public.profile_private to authenticated;

create policy profiles_select_own on public.profiles
  for select to authenticated
  using ((select auth.uid()) = id);

create policy profiles_update_own on public.profiles
  for update to authenticated
  using ((select auth.uid()) = id)
  with check ((select auth.uid()) = id);

create policy profile_private_select_own on public.profile_private
  for select to authenticated
  using ((select auth.uid()) = user_id);

create policy profile_private_update_own on public.profile_private
  for update to authenticated
  using ((select auth.uid()) = user_id)
  with check ((select auth.uid()) = user_id);

create function private.set_profile_updated_at()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.updated_at := pg_catalog.clock_timestamp();
  return new;
end;
$$;

revoke all on function private.set_profile_updated_at() from public, anon, authenticated, service_role;

create trigger set_profiles_updated_at
  before update on public.profiles
  for each row execute function private.set_profile_updated_at();

create trigger set_profile_private_updated_at
  before update on public.profile_private
  for each row execute function private.set_profile_updated_at();

create trigger set_user_roles_updated_at
  before update on private.user_roles
  for each row execute function private.set_profile_updated_at();

create function private.provision_auth_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  signup_name text;
  name_parts text[];
begin
  if pg_catalog.jsonb_typeof(new.raw_user_meta_data -> 'name') = 'string' then
    signup_name := pg_catalog.regexp_replace(new.raw_user_meta_data ->> 'name',
      '^[[:space:]]+|[[:space:]]+$', '', 'g');
  end if;
  signup_name := coalesce(nullif(signup_name, ''), 'Користувач');
  name_parts := pg_catalog.regexp_split_to_array(signup_name, '[[:space:]]+');

  insert into public.profiles (id, first_name, last_name, display_name)
  values (new.id, name_parts[1], nullif(pg_catalog.array_to_string(name_parts[2:], ' '), ''), signup_name);

  insert into public.profile_private (user_id) values (new.id);

  -- Metadata is a signup preference. Only cook can differ from the buyer default.
  insert into private.user_roles (user_id, role)
  values (new.id, case when new.raw_user_meta_data ->> 'role' = 'cook' then 'cook' else 'buyer' end);

  return new;
end;
$$;

revoke all on function private.provision_auth_user() from public, anon, authenticated, service_role;

-- Role assignment after signup is a database administrator operation.
-- There is no policy or RPC for clients to change a role.
create function private.read_my_role()
returns text
language sql
stable
security definer
set search_path = ''
as $$
  select roles.role
  from private.user_roles as roles
  where roles.user_id = (select auth.uid());
$$;

create function private.read_profile_summary(profile_id uuid)
returns table (display_name text, avatar_url text)
language sql
stable
security definer
set search_path = ''
as $$
  select profile.display_name, profile.avatar_url
  from public.profiles as profile
  where profile.id = profile_id and (select auth.uid()) is not null;
$$;

create function public.get_my_role()
returns text
language sql
stable
security invoker
set search_path = ''
as $$
  select private.read_my_role();
$$;

create function public.get_profile_summary(profile_id uuid)
returns table (display_name text, avatar_url text)
language sql
stable
security invoker
set search_path = ''
as $$
  select summary.display_name, summary.avatar_url
  from private.read_profile_summary(profile_id) as summary;
$$;

revoke all on function private.read_my_role(), private.read_profile_summary(uuid),
  public.get_my_role(), public.get_profile_summary(uuid)
  from public, anon, authenticated, service_role;

grant usage on schema private to authenticated;
grant execute on function private.read_my_role(), private.read_profile_summary(uuid),
  public.get_my_role(), public.get_profile_summary(uuid) to authenticated;

create trigger provision_food_sharing_user
  after insert on auth.users
  for each row execute function private.provision_auth_user();
