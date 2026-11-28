begin;
select '1..47';

create function pg_temp.assert_booking(number integer, passed boolean, description text)
returns text language sql as $$
  select case when passed is true then 'ok ' else 'not ok ' end || number || ' - ' || description;
$$;

create function pg_temp.booking_sqlstate(statement text)
returns text language plpgsql security invoker as $$
begin
  execute statement;
  return '00000';
exception when others then
  return sqlstate;
end;
$$;

insert into auth.users (id, email, raw_user_meta_data) values
  ('858f3fd9-306d-40e2-81e0-14c45ccc6101', 'booking-sql-buyer@example.test', '{"role":"buyer","name":"Test Buyer"}'),
  ('858f3fd9-306d-40e2-81e0-14c45ccc6102', 'booking-sql-other-buyer@example.test', '{"role":"buyer"}'),
  ('858f3fd9-306d-40e2-81e0-14c45ccc6103', 'booking-sql-seller@example.test', '{"role":"cook","name":"Test Seller"}'),
  ('858f3fd9-306d-40e2-81e0-14c45ccc6104', 'booking-sql-other-seller@example.test', '{"role":"cook"}'),
  ('858f3fd9-306d-40e2-81e0-14c45ccc6105', 'booking-sql-moderator@example.test', '{"role":"buyer"}');
update private.user_roles set role = 'moderator' where user_id = '858f3fd9-306d-40e2-81e0-14c45ccc6105';

insert into public.dishes (id, public_code, owner_id, title, price, portions_available, location, pickup_address, status, expires_at, deleted_at)
select 'booking-sql-' || fixture.label, 'FS-D-77777' || fixture.code, fixture.owner_id::uuid, 'Soup', 12.50, 2, 'Pickup',
  '{"locality":"Kharkiv"}', fixture.status, fixture.expires_at, fixture.deleted_at
from (values
  ('main',    1, '858f3fd9-306d-40e2-81e0-14c45ccc6103', 'published', now() + interval '1 day', null),
  ('hidden',  2, '858f3fd9-306d-40e2-81e0-14c45ccc6103', 'paused',    now() + interval '1 day', null),
  ('expired', 3, '858f3fd9-306d-40e2-81e0-14c45ccc6103', 'published', now() - interval '1 hour', null),
  ('archive', 4, '858f3fd9-306d-40e2-81e0-14c45ccc6103', 'published', now() + interval '1 day', now()),
  ('owned',   5, '858f3fd9-306d-40e2-81e0-14c45ccc6101', 'published', now() + interval '1 day', null),
  ('rollback',6, '858f3fd9-306d-40e2-81e0-14c45ccc6103', 'published', now() + interval '1 day', null)
) as fixture(label, code, owner_id, status, expires_at, deleted_at);
insert into public.dish_photos (id, dish_id, position, storage_path, uploaded_at)
values ('858f3fd9-306d-40e2-81e0-14c45ccc6190', 'booking-sql-main', 0,
  '858f3fd9-306d-40e2-81e0-14c45ccc6103/858f3fd9-306d-40e2-81e0-14c45ccc6190', now());

select (now() + interval '1 hour') as pickup_time \gset
select '36e3d429-f643-474d-9bc6-70914e0ce201' as retry_key,
       '36e3d429-f643-474d-9bc6-70914e0ce202' as another_key \gset
set local role authenticated;
set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6101","role":"authenticated"}';
select (public.create_booking('booking-sql-main', 2, :'retry_key', :'pickup_time', '  See you  ')).id as booking_id \gset
select pg_temp.assert_booking(1, (select id like 'bkg-%' and reference ~ '^FS-[A-F0-9]{8}$'
  and status = 'active' and created_at is not null and updated_at = created_at and buyer_id = auth.uid()
  from public.bookings where id = :'booking_id'), 'Buyer creates an active booking with server identity and timestamps');
select pg_temp.assert_booking(2, (select total_price = 25 and unit_price = 12.5 and portions = 2
  and seller_comment = 'See you' and pickup_at = :'pickup_time'::timestamptz
  and buyer_name = 'Test Buyer' and seller_name = 'Test Seller' and location = 'Pickup'
  and pickup_address->>'locality' = 'Kharkiv' and cover_photo_id = '858f3fd9-306d-40e2-81e0-14c45ccc6190'
  from public.bookings where id = :'booking_id'), 'Price, comment, pickup and display snapshot come from the intended sources');
select pg_temp.assert_booking(3, not exists (select from public.catalog_dishes where id = 'booking-sql-main'), 'Reservation takes the last available portions off the catalog');
select pg_temp.assert_booking(4, (public.create_booking('booking-sql-main', 2, :'retry_key', :'pickup_time', 'See you')).id = :'booking_id',
  'Identical request returns the same booking even after stock reaches zero');
select pg_temp.assert_booking(5, pg_temp.booking_sqlstate(format('select public.create_booking(%L, 1, %L, %L, %L)', 'booking-sql-main', :'retry_key', :'pickup_time', 'See you')) = '22023', 'Request UUID cannot be reused for a different quantity');
select pg_temp.assert_booking(6, pg_temp.booking_sqlstate(format('select public.create_booking(%L, 2, %L, %L, %L)', 'booking-sql-rollback', :'retry_key', :'pickup_time', 'See you')) = '22023', 'Request UUID cannot be reused for another dish');
select pg_temp.assert_booking(7, pg_temp.booking_sqlstate(format('select public.create_booking(%L, 2, %L, %L, %L)', 'booking-sql-main', :'retry_key', :'pickup_time', 'Changed')) = '22023', 'Request UUID cannot be reused for a changed comment');
select pg_temp.assert_booking(8, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-main'', 1, gen_random_uuid())') = '23514', 'A new booking is rejected after the last portion is reserved');
select pg_temp.assert_booking(9, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-owned'', 1, gen_random_uuid())') = '42501', 'Even a buyer who owns a listing cannot book it');
select pg_temp.assert_booking(10, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-rollback'', 0, gen_random_uuid())') = '22023', 'Nonpositive portions are rejected');
select pg_temp.assert_booking(11, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-rollback'', 1, null)') = '22023', 'Request UUID is required');
select pg_temp.assert_booking(12, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-rollback'', 1, gen_random_uuid(), now() - interval ''1 hour'')') = '23514', 'Past pickup is rejected');
select pg_temp.assert_booking(13, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-rollback'', 1, gen_random_uuid(), now() + interval ''1 day'')') = '23514', 'Pickup at expiration is rejected');
select pg_temp.assert_booking(14, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-expired'', 1, gen_random_uuid())') = '23514', 'Expired dishes cannot be booked');
select pg_temp.assert_booking(15, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-hidden'', 1, gen_random_uuid())') = '23514', 'Paused dishes cannot be booked');
select pg_temp.assert_booking(16, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-archive'', 1, gen_random_uuid())') = '23514', 'Archived dishes cannot be booked');
select pg_temp.assert_booking(17, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-absent'', 1, gen_random_uuid())') = '23514', 'Unavailable dish does not expose a booking');
select pg_temp.assert_booking(18, pg_temp.booking_sqlstate(format('select public.create_booking(%L, 1, %L, null, repeat(chr(128512),501))', 'booking-sql-rollback', :'another_key')) = '23514',
  'Server enforces the original 1000 UTF-16 code unit comment limit');
select pg_temp.assert_booking(19, (select portions_available = 2 from public.catalog_dishes where id = 'booking-sql-rollback')
  and not exists (select from public.bookings where request_id = :'another_key'), 'Failed insertion rolls back the stock change');
select pg_temp.assert_booking(20, pg_temp.booking_sqlstate(format('update public.bookings set portions = 9, buyer_id = auth.uid(), seller_id = auth.uid(), status = %L where id = %L', 'received', :'booking_id')) = '42501', 'Buyer cannot change protected fields by direct write');
select pg_temp.assert_booking(21, pg_temp.booking_sqlstate(format('select public.mark_booking_received(%L)', :'booking_id')) = '42501', 'Buyer cannot mark a handoff');

set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6102","role":"authenticated"}';
select pg_temp.assert_booking(22, not exists (select from public.bookings where id = :'booking_id'), 'Another buyer sees no foreign booking');
select pg_temp.assert_booking(23, pg_temp.booking_sqlstate(format('select public.cancel_booking(%L)', :'booking_id')) = '42501', 'Another buyer cannot cancel a foreign booking');
set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6104","role":"authenticated"}';
select pg_temp.assert_booking(24, not exists (select from public.bookings where id = :'booking_id')
  and pg_temp.booking_sqlstate(format('select public.mark_booking_received(%L)', :'booking_id')) = '42501', 'Another seller cannot see or complete a foreign booking');
set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6105","role":"authenticated","user_metadata":{"role":"buyer"}}';
select pg_temp.assert_booking(25, not exists (select from public.bookings where id = :'booking_id')
  and pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-rollback'', 1, gen_random_uuid())') = '42501', 'Moderator has no booking access despite mutable role metadata');
set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6103","role":"authenticated"}';
select pg_temp.assert_booking(26, exists (select from public.bookings where id = :'booking_id' and seller_id = auth.uid())
  and pg_temp.booking_sqlstate(format('select public.cancel_booking(%L)', :'booking_id')) = '42501', 'Seller sees the order but cannot cancel on behalf of the buyer');
select pg_temp.assert_booking(27, pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-rollback'', 1, gen_random_uuid())') = '42501', 'Seller cannot create a booking');
select pg_temp.assert_booking(28, pg_temp.booking_sqlstate($cmd$select public.write_dish('save','booking-sql-main','{"portions_available":2147483647}')$cmd$) = '23514',
  'Stock edit cannot consume capacity for returning active reservations');
select pg_temp.assert_booking(29, (select portions_available = 0 from public.dishes where id = 'booking-sql-main'),
  'Unauthorized or failed mutations leave stock unchanged');

set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6101","role":"authenticated"}';
select (public.cancel_booking(:'booking_id')).cancelled_at as cancelled_time \gset
select pg_temp.assert_booking(30, :'cancelled_time'::timestamptz is not null
  and (select portions_available = 2 from public.catalog_dishes where id = 'booking-sql-main'), 'Cancellation restores all reserved portions');
select pg_temp.assert_booking(31, (public.cancel_booking(:'booking_id')).cancelled_at = :'cancelled_time'::timestamptz,
  'Repeated cancellation returns the original cancellation');
select pg_temp.assert_booking(32, (select portions_available = 2 from public.catalog_dishes where id = 'booking-sql-main'), 'Repeated cancellation cannot restore stock twice');
select pg_temp.assert_booking(33, (public.create_booking('booking-sql-main', 2, :'retry_key', :'pickup_time', 'See you')).status = 'cancelled',
  'An original request retried after cancellation does not reopen the booking');
select (public.create_booking('booking-sql-main', 1, :'another_key')).id as received_id \gset
set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6103","role":"authenticated"}';
select pg_temp.assert_booking(34, pg_temp.booking_sqlstate(format('select public.mark_booking_received(%L)', :'booking_id')) = '23514', 'An already cancelled booking cannot be completed');
select (public.write_dish('delete', 'booking-sql-main')).id as archived_id \gset
select (public.mark_booking_received(:'received_id')).received_at as received_time \gset
select pg_temp.assert_booking(35, :'received_time'::timestamptz is not null
  and (public.mark_booking_received(:'received_id')).received_at = :'received_time'::timestamptz,
  'Seller can record a handoff on an archived dish, with an idempotent timestamp');
set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6101","role":"authenticated"}';
select pg_temp.assert_booking(36, pg_temp.booking_sqlstate(format('select public.cancel_booking(%L)', :'received_id')) = '23514'
  and exists (select from public.bookings where id = :'received_id' and status = 'received'),
  'Completed booking is final and remains visible in buyer history');
reset role;
set local request.jwt.claims = '{}';
set local role anon;
select pg_temp.assert_booking(37, pg_temp.booking_sqlstate('select * from public.bookings') = '42501'
  and pg_temp.booking_sqlstate('select public.create_booking(''booking-sql-rollback'', 1, gen_random_uuid())') = '42501',
  'Anonymous access to history and mutation RPC is denied');
reset role;
select pg_temp.assert_booking(38, (select portions_available = 1 and deleted_at is not null from public.dishes where id = 'booking-sql-main')
  and pg_temp.booking_sqlstate('delete from public.dishes where id = ''booking-sql-main''') = '23503', 'Handoff consumes stock and keeps the archived listing linked');
select pg_temp.assert_booking(39, not has_table_privilege('authenticated', 'public.bookings', 'INSERT, UPDATE, DELETE')
  and not has_function_privilege('authenticated', 'private.check_dish_reservation_capacity()', 'EXECUTE'), 'Client roles have no direct writes or trigger-function execution');
select pg_temp.assert_booking(40, count(*) = 2 and bool_and(prosecdef and proconfig @> array['search_path=""']
    and not has_function_privilege('anon', oid, 'EXECUTE')), 'Definer functions use a fixed search path and deny anonymous execution')
  from pg_proc where pronamespace = 'private'::regnamespace and proname in ('create_booking','finish_booking');

select pg_temp.assert_booking(41, (
  select handed_off_at is null and received_at is not null and dish_expires_at = now() + interval '1 day'
  from public.bookings where id = :'received_id'
), 'Confirmation time and expiration are recorded without inventing physical handoff time');
update public.dishes set expires_at = clock_timestamp() - interval '1 minute' where id = 'booking-sql-main';
set local role authenticated;
set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6103","role":"authenticated"}';
select pg_temp.assert_booking(42, (public.mark_booking_received(:'received_id')).received_at = :'received_time'::timestamptz,
  'Retry after expiry returns the confirmation originally recorded before expiry');
select pg_temp.assert_booking(43, pg_temp.booking_sqlstate(format(
  'select public.mark_booking_received(p_booking_id => %L, p_handed_off_at => now() - interval %L)', :'received_id', '1 hour'
)) = '42883', 'Client cannot supply a physical handoff timestamp');

set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6101","role":"authenticated"}';
select (public.create_booking('booking-sql-rollback', 1, gen_random_uuid())).id as late_id \gset
reset role;
update public.dishes set expires_at = clock_timestamp() - interval '1 minute' where id = 'booking-sql-rollback';
set local role authenticated;
set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6103","role":"authenticated"}';
select pg_temp.assert_booking(44, pg_temp.booking_sqlstate(format('select public.mark_booking_received(%L)', :'late_id')) = '23514'
  and (select status = 'active' and received_at is null and handed_off_at is null from public.bookings where id = :'late_id'),
  'An earlier current expiry blocks first confirmation and preserves the active booking');

reset role;
update public.bookings set dish_expires_at = clock_timestamp() - interval '1 minute' where id = :'late_id';
update public.dishes set expires_at = clock_timestamp() + interval '1 day' where id = 'booking-sql-rollback';
set local role authenticated;
select pg_temp.assert_booking(45, pg_temp.booking_sqlstate(format('select public.mark_booking_received(%L)', :'late_id')) = '23514',
  'Extending the listing does not override the snapshotted deadline');
set local request.jwt.claims = '{"sub":"858f3fd9-306d-40e2-81e0-14c45ccc6101","role":"authenticated"}';
select pg_temp.assert_booking(46, (public.cancel_booking(:'late_id')).status = 'cancelled', 'Buyer can still cancel an unconfirmed booking when its original deadline has passed');
reset role;
select pg_temp.assert_booking(47, pg_temp.booking_sqlstate(format(
  'update public.bookings set handed_off_at = received_at + interval %L where id = %L', '1 hour', :'received_id'
)) = '23514', 'A historical handoff cannot be stored after its recording time');
rollback;
