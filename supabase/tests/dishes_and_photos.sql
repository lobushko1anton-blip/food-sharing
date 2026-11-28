begin;
select '1..44';

create function pg_temp.assert_dish(number integer, passed boolean, description text)
returns text language sql as $$
  select case when passed is true then 'ok ' else 'not ok ' end || number || ' - ' || description;
$$;

create function pg_temp.dish_sqlstate(statement text)
returns text language plpgsql security invoker as $$
begin
  execute statement;
  return '00000';
exception when others then
  return sqlstate;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data)
values
  ('ad0ac241-1142-42c5-9703-756c3de0c101', 'dish-sql-cook@example.test', '{"role":"cook"}'),
  ('ad0ac241-1142-42c5-9703-756c3de0c102', 'dish-sql-other@example.test', '{"role":"cook"}'),
  ('ad0ac241-1142-42c5-9703-756c3de0c103', 'dish-sql-buyer@example.test', '{"role":"buyer"}'),
  ('ad0ac241-1142-42c5-9703-756c3de0c104', 'dish-sql-mod@example.test', '{"role":"buyer"}');
update private.user_roles set role = 'moderator' where user_id = 'ad0ac241-1142-42c5-9703-756c3de0c104';

set local role authenticated;
set local request.jwt.claims = '{"sub":"ad0ac241-1142-42c5-9703-756c3de0c101","role":"authenticated"}';
select (public.write_dish('create', details => jsonb_build_object(
  'title', 'Soup', 'description', 'Homemade soup', 'category', 'Soup', 'ingredients', array['potato'],
  'portions_available', 3, 'price', 20, 'location', 'Pickup', 'latitude', 50, 'longitude', 36,
  'pickup_address', jsonb_build_object('locality', 'Kharkiv'), 'expires_at', now() + interval '1 day'
))).id as dish_id \gset
select pg_temp.assert_dish(1, not exists (select from public.catalog_dishes where id = :'dish_id') and (
  select owner_id = auth.uid() and status = 'draft' and public_code ~ '^FS-D-[0-9]{6,}$'
  from public.dishes where id = :'dish_id'
), 'Cook creates an owned draft with a generated code');
select pg_temp.assert_dish(2, (public.write_dish('save', :'dish_id', '{"title":"Soup updated"}')).title = 'Soup updated', 'Cook can save their draft');
select pg_temp.assert_dish(3, (public.write_dish('create')).public_code <> (select public_code from public.dishes where id = :'dish_id'), 'Generated codes belong to distinct dishes');
select pg_temp.assert_dish(4, pg_temp.dish_sqlstate(format($fmt$select public.write_dish('save', %L, '{"status":"published","owner_id":null}')$fmt$, :'dish_id')) = '22023', 'Protected fields are rejected in RPC input');
select pg_temp.assert_dish(5, pg_temp.dish_sqlstate(format('update public.dishes set title = %L where id = %L', 'Raw', :'dish_id')) = '42501', 'Direct writes are denied even for the owner');
select pg_temp.assert_dish(6, pg_temp.dish_sqlstate(format('select public.write_dish(%L, %L)', 'approve', :'dish_id')) = '42501', 'Cook cannot approve an owned draft');
select pg_temp.assert_dish(7, pg_temp.dish_sqlstate(format('select public.write_dish(%L, %L)', 'resume', :'dish_id')) = '23514', 'Cook cannot publish a draft by resuming');
select pg_temp.assert_dish(8, pg_temp.dish_sqlstate(format('select public.write_dish(%L, %L)', 'submit', :'dish_id')) = '23514', 'Submission requires a photo');
select photo.id as photo_id, photo.storage_path as upload_path
from public.write_dish_photo('add', :'dish_id', photo_position => 0) as photo \gset
select (public.write_dish_photo('add', :'dish_id', photo_position => 1)).id as reserved_id \gset
select pg_temp.assert_dish(9, (select storage_path like auth.uid()::text || '/%' and uploaded_at is null from public.dish_photos where id = :'reserved_id'), 'Storage reservation is scoped to the owner');
select pg_temp.assert_dish(10, pg_temp.dish_sqlstate(format('select public.write_dish_photo(%L, %L, %L)', 'confirm', :'dish_id', :'reserved_id')) = '23514', 'Confirm requires a matching Storage upload');
select pg_temp.assert_dish(11, pg_temp.dish_sqlstate(format('select public.write_dish(%L, %L)', 'submit', :'dish_id')) = '23514', 'An outstanding reservation blocks submission');
select pg_temp.assert_dish(12, pg_temp.dish_sqlstate(format('select public.write_dish_photo(%L, %L, photo_position => 0)', 'add', :'dish_id')) = '23505', 'An active photo position is unique');
select pg_temp.assert_dish(13, pg_temp.dish_sqlstate(format('select public.write_dish_photo(%L, %L, photo_position => 5)', 'add', :'dish_id')) = '23514', 'A sixth position is forbidden');
select pg_temp.assert_dish(14, pg_temp.dish_sqlstate(format('select public.write_dish_photo(%L, %L, photo_position => 2, photo_url => %L)', 'add', :'dish_id', 'https://example.test/photo.png')) = '42883', 'There is no RPC accepting an external photo URL');
select pg_temp.assert_dish(15, pg_temp.dish_sqlstate(format('update public.dish_photos set uploaded_at = now() where id = %L', :'reserved_id')) = '42501', 'Owners cannot forge upload confirmation');
select pg_temp.assert_dish(16, pg_temp.dish_sqlstate(format($fmt$select public.write_dish('save', %L, '{"longitude":null}')$fmt$, :'dish_id')) = '23514', 'Unpaired coordinates fail the constraint');

set local request.jwt.claims = '{"sub":"ad0ac241-1142-42c5-9703-756c3de0c102","role":"authenticated"}';
select pg_temp.assert_dish(17, not exists (select from public.dishes where id = :'dish_id'), 'Other cook cannot read a known draft ID');
select pg_temp.assert_dish(18, not exists (select from public.dish_photos where id = :'photo_id'), 'Other cook cannot read draft photo metadata');
select pg_temp.assert_dish(19, pg_temp.dish_sqlstate(format('select public.write_dish(%L, %L)', 'save', :'dish_id')) = '42501', 'Other cook cannot edit the draft');
select pg_temp.assert_dish(20, pg_temp.dish_sqlstate(format('select public.write_dish_photo(%L, %L, %L)', 'remove', :'dish_id', :'photo_id')) = '42501', 'Other cook cannot remove draft photos');

set local request.jwt.claims = '{"sub":"ad0ac241-1142-42c5-9703-756c3de0c103","role":"authenticated","user_metadata":{"role":"cook"}}';
select pg_temp.assert_dish(21, pg_temp.dish_sqlstate('select public.write_dish(''create'')') = '42501', 'A buyer cannot create a dish with mutable metadata');

set local request.jwt.claims = '{"sub":"ad0ac241-1142-42c5-9703-756c3de0c104","role":"authenticated"}';
select pg_temp.assert_dish(22, not exists (select from public.dishes where id = :'dish_id'), 'Moderator cannot read an unsubmitted draft');

reset role;
-- Exercise the database confirmation with metadata only. The API suite uploads actual bytes.
insert into storage.objects (bucket_id, name, owner_id, metadata)
values ('dish-photos', :'upload_path', 'ad0ac241-1142-42c5-9703-756c3de0c101', '{"mimetype":"image/png","size":68}');
set local role authenticated;
set local request.jwt.claims = '{"sub":"ad0ac241-1142-42c5-9703-756c3de0c101","role":"authenticated"}';
select (public.write_dish_photo('confirm', :'dish_id', :'photo_id')).id as confirmed_id \gset
select pg_temp.assert_dish(23, (public.write_dish_photo('remove', :'dish_id', :'reserved_id')).removed_at is not null, 'Owner can detach an unconfirmed reservation');
select pg_temp.assert_dish(24, (public.write_dish('submit', :'dish_id')).status = 'pending', 'Complete draft is submitted for moderation');
select pg_temp.assert_dish(25, pg_temp.dish_sqlstate(format('select public.write_dish_photo(%L, %L, %L)', 'remove', :'dish_id', :'photo_id')) = '42501', 'Submitted photos cannot be edited');
set local request.jwt.claims = '{"sub":"ad0ac241-1142-42c5-9703-756c3de0c104","role":"authenticated"}';
select pg_temp.assert_dish(26, exists (select from public.dishes where id = :'dish_id' and status = 'pending') and exists (select from public.dish_photos where id = :'photo_id'), 'Moderator can inspect submission and its photos');
select jsonb_build_object('submission_id', moderation_submission_id, 'request_id', gen_random_uuid()) as rejection
  from public.dishes where id = :'dish_id' \gset
select pg_temp.assert_dish(27, pg_temp.dish_sqlstate(format('select public.write_dish(%L, %L, %L)', 'reject', :'dish_id', :'rejection')) = '23514', 'Moderator must supply a rejection reason');
select pg_temp.assert_dish(28, (public.write_dish('reject', :'dish_id', :'rejection', 'Needs changes')).moderation_reason = 'Needs changes', 'Moderator can reject and record a reason');
set local request.jwt.claims = '{"sub":"ad0ac241-1142-42c5-9703-756c3de0c101","role":"authenticated"}';
select pg_temp.assert_dish(29, (public.write_dish('save', :'dish_id')).status = 'draft', 'Rejected content can be reopened and reviewed again');
select (public.write_dish('submit', :'dish_id')).id as submitted \gset
set local request.jwt.claims = '{"sub":"ad0ac241-1142-42c5-9703-756c3de0c104","role":"authenticated"}';
select pg_temp.assert_dish(30, (public.write_dish('approve', :'dish_id', (
  select jsonb_build_object('submission_id', moderation_submission_id, 'request_id', gen_random_uuid())
  from public.dishes where id = :'dish_id'
))).status = 'published', 'Moderator approves a pending submission');

reset role;
set local request.jwt.claims = '{}';
set local role anon;
select pg_temp.assert_dish(31, exists (select from public.catalog_dishes where id = :'dish_id') and exists (select from public.dish_photos where id = :'photo_id'), 'Anon reads public dish and its attached photo metadata');
select pg_temp.assert_dish(32, pg_temp.dish_sqlstate('select public.write_dish(''create'')') = '42501', 'Anon cannot execute the write RPC');

reset role;
update public.dishes set portions_available = 0 where id = :'dish_id';
set local role anon;
select pg_temp.assert_dish(33, not exists (select from public.dishes where id = :'dish_id'), 'Sold-out dishes are absent from the public catalog');
reset role;
update public.dishes set portions_available = 3, expires_at = now() - interval '1 minute' where id = :'dish_id';
set local role anon;
select pg_temp.assert_dish(34, not exists (select from public.dishes where id = :'dish_id') and not exists (select from public.dish_photos where id = :'photo_id'), 'Expired dishes and their photos are private');
reset role;
update public.dishes set expires_at = now() + interval '1 day' where id = :'dish_id';
create table private.dishes_audit_booking_fixture (dish_id text references public.dishes(id) on delete restrict);
insert into private.dishes_audit_booking_fixture values (:'dish_id');
set local role authenticated;
set local request.jwt.claims = '{"sub":"ad0ac241-1142-42c5-9703-756c3de0c101","role":"authenticated"}';
select (public.write_dish('pause', :'dish_id')).status as paused_status \gset
select pg_temp.assert_dish(35, :'paused_status' = 'paused' and (public.write_dish('resume', :'dish_id')).status = 'published', 'Owner can pause and resume a reviewed dish');
select (public.write_dish('delete', :'dish_id')).deleted_at as deletion_time \gset
select pg_temp.assert_dish(36, :'deletion_time'::timestamptz is not null and not exists (select from public.dishes where id = :'dish_id'), 'Delete archives the dish and hides it');

reset role;
select pg_temp.assert_dish(37, pg_temp.dish_sqlstate(format('delete from public.dishes where id = %L', :'dish_id')) = '23503', 'Archived dish still anchors photo relations');
select pg_temp.assert_dish(38, pg_temp.dish_sqlstate(format('delete from auth.users where id = %L', 'ad0ac241-1142-42c5-9703-756c3de0c101')) = '23503', 'Owner FK protects the dish history');
select pg_temp.assert_dish(39, exists (
  select from private.dishes_audit_booking_fixture as booking
  join public.dishes on dishes.id = booking.dish_id where dishes.deleted_at is not null
), 'Archiving preserves references from future booking tables');
select pg_temp.assert_dish(40, (
  select reloptions @> array['security_invoker=true'] from pg_class where oid = 'public.catalog_dishes'::regclass
) and has_table_privilege('authenticated', 'public.catalog_dishes', 'SELECT')
  and has_table_privilege('authenticated', 'public.dishes', 'SELECT'), 'Catalog uses caller privileges on the view and the base table');
select pg_temp.assert_dish(41, not has_any_column_privilege('authenticated', 'public.dishes', 'INSERT, UPDATE')
  and not has_any_column_privilege('authenticated', 'public.catalog_dishes', 'INSERT, UPDATE')
  and not has_table_privilege('authenticated', 'public.dishes', 'DELETE'), 'Direct table and view writes have no grants');
select pg_temp.assert_dish(42, not has_table_privilege('authenticated', 'private.user_roles', 'SELECT, INSERT, UPDATE, DELETE')
  and not has_schema_privilege('anon', 'private', 'USAGE'), 'Untrusted roles cannot read or write the role table');
select pg_temp.assert_dish(43, count(*) = 5 and bool_and(
    prosecdef and proconfig @> array['search_path=""']
    and not has_function_privilege('anon', oid, 'EXECUTE')
    and not has_function_privilege('service_role', oid, 'EXECUTE')
  ) and not has_function_privilege('authenticated', 'private.validate_dish_submission(public.dishes)', 'EXECUTE'),
  'Privileged functions pin search_path and keep restricted EXECUTE grants')
  from pg_proc
  where pronamespace = 'private'::regnamespace
    and proname in ('read_my_role', 'write_dish', 'write_dish_photo', 'can_upload_dish_photo', 'can_clean_up_dish_photo');
select pg_temp.assert_dish(44, (
  select not public and file_size_limit = 1000000
    and allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp']
  from storage.buckets where id = 'dish-photos'
), 'Storage requires a private bucket with a one-million-byte limit');
rollback;
