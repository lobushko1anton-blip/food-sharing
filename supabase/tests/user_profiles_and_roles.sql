-- Run only against a local test database. Fixtures are rolled back.
begin;

create function pg_temp.profile_assert(test_number integer, passed boolean, description text)
returns text
language sql
as $$
  select (case when passed is true then 'ok ' else 'not ok ' end)
    || test_number || ' - ' || description;
$$;

create function pg_temp.profile_sqlstate(statement text)
returns text
language plpgsql
security invoker
as $$
begin
  execute statement;
  return '00000';
exception when others then
  return sqlstate;
end;
$$;

select '1..27';

-- The migration runner can insert Auth fixtures without assuming Supabase's managed role.
insert into auth.users (id, email, raw_user_meta_data) values
  ('26000000-0000-4000-8000-000000000001', 'profiles-buyer@example.test', '{"name":"  Ada Buyer  ","role":"buyer"}'),
  ('26000000-0000-4000-8000-000000000002', 'profiles-cook@example.test', '{"name":"Iryna Cook","role":"cook"}'),
  ('26000000-0000-4000-8000-000000000003', 'profiles-default@example.test', '{}'),
  ('26000000-0000-4000-8000-000000000004', 'profiles-claimed-moderator@example.test', '{"role":"moderator"}'),
  ('26000000-0000-4000-8000-000000000005', 'profiles-invalid-role@example.test', '{"role":["cook"]}');
select pg_temp.profile_assert(1, (select role = 'buyer' from private.user_roles
  where user_id = '26000000-0000-4000-8000-000000000001'), 'buyer signup');
select pg_temp.profile_assert(2, (select role = 'cook' from private.user_roles
  where user_id = '26000000-0000-4000-8000-000000000002'), 'cook signup');
select pg_temp.profile_assert(3, (select role = 'buyer' from private.user_roles
  where user_id = '26000000-0000-4000-8000-000000000003'), 'missing signup role defaults to buyer');
select pg_temp.profile_assert(4, (select role = 'buyer' from private.user_roles
  where user_id = '26000000-0000-4000-8000-000000000004'), 'moderator claim defaults to buyer');
select pg_temp.profile_assert(5, (select role = 'buyer' from private.user_roles
  where user_id = '26000000-0000-4000-8000-000000000005'), 'invalid signup role defaults to buyer');
select pg_temp.profile_assert(6, (select count(*) = 5
  from auth.users as account
  join public.profiles as profile on profile.id = account.id
  join public.profile_private as details on details.user_id = account.id
  join private.user_roles as roles on roles.user_id = account.id
  where account.email like 'profiles-%@example.test'
    and details.bio = '' and details.address is null
    and profile.created_at is not null and profile.updated_at is not null
    and details.created_at is not null and details.updated_at is not null
    and roles.created_at is not null and roles.updated_at is not null), 'signup provisions three linked records');

-- The same SQL operation that Auth performs when a user updates metadata.
update auth.users set raw_user_meta_data = '{"name":"Different Auth Name","role":"moderator"}'
where id = '26000000-0000-4000-8000-000000000001';

set local role authenticated;
set local "request.jwt.claim.sub" = '';
set local "request.jwt.claims" = '{"sub":"26000000-0000-4000-8000-000000000001","role":"authenticated","user_metadata":{"role":"moderator"}}';

select pg_temp.profile_assert(7, public.get_my_role() = 'buyer', 'metadata changes do not change the stored role');
select pg_temp.profile_assert(8, (select count(*) = 1 and min(first_name) = 'Ada'
  and min(last_name) = 'Buyer' and min(display_name) = 'Ada Buyer' from public.profiles),
  'owner reads their own public profile row');
select pg_temp.profile_assert(9, (select count(*) = 1 and bool_and(user_id = auth.uid()) from public.profile_private),
  'owner reads only their own private details');
select pg_temp.profile_assert(10, not exists (select 1 from public.profiles
  where id = '26000000-0000-4000-8000-000000000002'), 'foreign public profile row is hidden');
select pg_temp.profile_assert(11, (select pg_catalog.to_jsonb(summary)
  = '{"display_name":"Iryna Cook","avatar_url":null}'::jsonb
  from public.get_profile_summary('26000000-0000-4000-8000-000000000002') as summary),
  'profile summary exposes only display name and avatar');

with changed as (
  update public.profiles set display_name = 'Altered by stranger'
  where id = '26000000-0000-4000-8000-000000000002' returning id
)
select pg_temp.profile_assert(12, not exists (select 1 from changed), 'foreign profile cannot be edited');
with changed as (
  update public.profile_private set bio = 'Altered by stranger'
  where user_id = '26000000-0000-4000-8000-000000000002' returning user_id
)
select pg_temp.profile_assert(13, not exists (select 1 from changed), 'foreign private details cannot be edited');

select pg_temp.profile_assert(14,
  pg_temp.profile_sqlstate('update public.profiles set id = gen_random_uuid()') = '42501',
  'owner cannot change profile id');
select pg_temp.profile_assert(15,
  pg_temp.profile_sqlstate('update public.profile_private set user_id = gen_random_uuid()') = '42501',
  'owner cannot change private profile user_id');
select pg_temp.profile_assert(16,
  pg_temp.profile_sqlstate('select * from private.user_roles') = '42501',
  'authenticated callers cannot read the role table directly');
select pg_temp.profile_assert(17,
  pg_temp.profile_sqlstate('update private.user_roles set role = ''moderator''') = '42501',
  'authenticated callers cannot update the role table');

with changed as (
  update public.profiles set display_name = 'Updated Buyer'
  where id = auth.uid() returning display_name, updated_at, created_at
)
select pg_temp.profile_assert(18, (select display_name = 'Updated Buyer' and updated_at > created_at from changed),
  'owner can change a public field and updated_at advances');

with changed as (
  update public.profile_private set bio = repeat('a', 1024),
    address = '{"street":"Sumskaya","houseNumber":"45","locality":"Kharkiv"}',
    latitude = 50, longitude = 36, location_source = 'gps', location_accuracy = 12
  where user_id = auth.uid() returning bio, location_source, updated_at, created_at
)
select pg_temp.profile_assert(19, (select char_length(bio) = 1024 and location_source = 'gps'
  and updated_at > created_at from changed), 'owner can store a valid address and 1024 character bio');
select pg_temp.profile_assert(20,
  pg_temp.profile_sqlstate('update public.profile_private set bio = repeat(''a'', 1025)') = '23514',
  'bio longer than 1024 characters is rejected');
select pg_temp.profile_assert(21,
  pg_temp.profile_sqlstate('update public.profile_private set latitude = null') = '23514'
  and pg_temp.profile_sqlstate('update public.profile_private set latitude = 91') = '23514'
  and pg_temp.profile_sqlstate('update public.profile_private set location_accuracy = ''NaN''') = '23514'
  and pg_temp.profile_sqlstate($statement$update public.profile_private set address = '{"street":123}'$statement$) = '23514',
  'invalid coordinates, accuracy and address shape are rejected');
select pg_temp.profile_assert(22,
  pg_temp.profile_sqlstate('update public.profiles set created_at = now()') = '42501'
  and pg_temp.profile_sqlstate('insert into public.profiles (id, first_name, display_name) values (auth.uid(), ''A'', ''A'')') = '42501'
  and pg_temp.profile_sqlstate('delete from public.profile_private') = '42501',
  'users cannot set audit fields, provision profiles or delete private rows');

reset role;
set local role anon;
set local "request.jwt.claims" = '{}';

select pg_temp.profile_assert(23,
  pg_temp.profile_sqlstate('select * from public.profile_private') = '42501'
  and pg_temp.profile_sqlstate('update public.profile_private set bio = ''anonymous''') = '42501',
  'anonymous role cannot read or edit private profiles');
select pg_temp.profile_assert(24,
  pg_temp.profile_sqlstate('select * from private.user_roles') = '42501'
  and pg_temp.profile_sqlstate('select public.get_my_role()') = '42501'
  and pg_temp.profile_sqlstate($statement$select * from public.get_profile_summary('26000000-0000-4000-8000-000000000001')$statement$) = '42501',
  'anonymous role cannot read roles or use authenticated RPCs');

reset role;
update private.user_roles set role = 'moderator'
where user_id = '26000000-0000-4000-8000-000000000004';
select pg_temp.profile_assert(25, (select role = 'moderator' and updated_at > created_at from private.user_roles
  where user_id = '26000000-0000-4000-8000-000000000004'), 'database administrator can assign moderator');

set local role authenticated;
set local "request.jwt.claims" = '{"sub":"26000000-0000-4000-8000-000000000004","role":"authenticated"}';
select pg_temp.profile_assert(26, public.get_my_role() = 'moderator'
  and pg_temp.profile_sqlstate('select * from private.user_roles') = '42501'
  and not exists (select 1 from public.profile_private where user_id = '26000000-0000-4000-8000-000000000001'),
  'moderator receives their own role without access to another user private details');

set local "request.jwt.claims" = '{}';
select pg_temp.profile_assert(27, public.get_my_role() is null
  and not exists (select 1 from public.get_profile_summary('26000000-0000-4000-8000-000000000001')),
  'authenticated role without a user identity cannot read role or profile summaries');

rollback;
