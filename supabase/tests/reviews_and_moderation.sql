begin;
select '1..49';

create function pg_temp.assert_reviews(number integer, passed boolean, description text)
returns text language sql as $$
  select case when passed is true then 'ok ' else 'not ok ' end || number || ' - ' || description;
$$;

create function pg_temp.review_sqlstate(statement text)
returns text language plpgsql security invoker as $$
begin
  execute statement;
  return '00000';
exception when others then
  return sqlstate;
end;
$$;

select 'eb3f50ba-b2dc-4452-a819-9073fadca101'::uuid as buyer,
  'eb3f50ba-b2dc-4452-a819-9073fadca102'::uuid as outsider,
  'eb3f50ba-b2dc-4452-a819-9073fadca103'::uuid as cook,
  'eb3f50ba-b2dc-4452-a819-9073fadca104'::uuid as moderator,
  'eb3f50ba-b2dc-4452-a819-9073fadca105'::uuid as unrated_cook,
  'eb3f50ba-b2dc-4452-a819-9073fadca110'::uuid as decision_key \gset

insert into auth.users (id, email, raw_user_meta_data) values
  (:'buyer', 'reviews-sql-buyer@example.test', '{"name":"Reviewer","role":"buyer"}'),
  (:'outsider', 'reviews-sql-other@example.test', '{"name":"Outsider","role":"buyer"}'),
  (:'cook', 'reviews-sql-cook@example.test', '{"name":"Rated Cook","role":"cook"}'),
  (:'moderator', 'reviews-sql-mod@example.test', '{"name":"Moderator","role":"buyer"}'),
  (:'unrated_cook', 'reviews-sql-unrated@example.test', '{"name":"Private Cook","role":"cook"}');
update private.user_roles set role = 'moderator' where user_id = :'moderator';
update public.profile_private set bio = 'Not public' where user_id = :'cook';

insert into public.dishes (id, public_code, owner_id, title, description, category, ingredients, price, portions_available,
  location, latitude, longitude, status, expires_at)
select 'reviews-sql-' || fixture.label, 'FS-D-77903' || fixture.code,
  case when fixture.label = 'draft' then :'unrated_cook'::uuid else :'cook'::uuid end,
  'Soup', 'Fresh', 'Soup', array['potato'], 10, 8, 'Pickup', 50, 36, fixture.status, now() + interval '2 days'
from (values ('main', 1, 'published'), ('past', 2, 'published'), ('empty', 3, 'published'), ('review-failure', 4, 'published'),
  ('pending', 5, 'pending'), ('draft', 6, 'draft'), ('moderation-failure', 7, 'pending'),
  ('own-pending', 8, 'pending')) as fixture(label, code, status);

insert into public.dish_photos (id, dish_id, position, storage_path, uploaded_at)
values ('eb3f50ba-b2dc-4452-a819-9073fadca190', 'reviews-sql-pending', 0,
  :'cook' || '/eb3f50ba-b2dc-4452-a819-9073fadca190', now()),
  ('eb3f50ba-b2dc-4452-a819-9073fadca191', 'reviews-sql-own-pending', 0,
    :'cook' || '/eb3f50ba-b2dc-4452-a819-9073fadca191', now());

insert into public.bookings (id, reference, dish_id, buyer_id, seller_id, dish_title, buyer_name, seller_name,
  location, portions, unit_price, is_free, status)
select 'reviews-sql-booking-' || fixture.label, 'FS-A77903' || fixture.code, 'reviews-sql-' || fixture.dish,
  :'buyer', :'cook', 'Soup', 'Reviewer', 'Rated Cook', 'Pickup', 1, 10, false, fixture.status
from (values ('main', 1, 'main', 'received'), ('past', 2, 'past', 'received'), ('active', 3, 'main', 'active'),
  ('cancelled', 4, 'main', 'cancelled'), ('failure', 5, 'review-failure', 'received')) as fixture(label, code, dish, status);

alter table public.notifications add constraint test_reviews_notification_failure
  check (not ((kind = 'review' and dish_id = 'reviews-sql-review-failure')
    or (kind = 'dish_rejected' and dish_id = 'reviews-sql-moderation-failure')));

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'buyer', 'role', 'authenticated')::text, true) as claims \gset

select (public.create_review('reviews-sql-booking-main', 5, 4, '  Good soup  ')).id as review_id \gset
select pg_temp.assert_reviews(1, (select buyer_id = auth.uid() and seller_id = :'cook' and dish_id = 'reviews-sql-main'
  and body = 'Good soup' and rating = 4.5 and created_at = updated_at from public.reviews where id = :'review_id'),
  'Received booking produces a review with server-derived parties and both scores');
select pg_temp.assert_reviews(2, (public.create_review('reviews-sql-booking-main', 5, 4, 'Good soup')).id = :'review_id',
  'Retrying identical review input returns the original ID');
select pg_temp.assert_reviews(3, pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-main', 4, 4, 'Different')$$
) = '23505', 'A different review for the same booking conflicts');
select pg_temp.assert_reviews(4, pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-active', 5, 4, 'Active')$$
) = '23514' and pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-cancelled', 5, 4, 'Cancelled')$$
) = '23514', 'Active and cancelled bookings cannot be reviewed');
select pg_temp.assert_reviews(5, pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-past', 0, 5, 'Low')$$
) = '23514' and pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-past', 5, 6, 'High')$$
) = '23514' and pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-past', null, 4, 'Missing')$$
) = '23514', 'Both scores must be integers from one to five');
select pg_temp.assert_reviews(6, pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-past', 3, 3, chr(160) || chr(65279))$$
) = '23514' and pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-past', 3, 3, repeat(chr(128512), 501))$$
) = '23514', 'Blank and oversized UTF-16 review text is rejected');
select pg_temp.assert_reviews(7, pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-failure', 5, 4, 'Cannot notify')$$
) = '23514' and not exists (select from public.reviews where booking_id = 'reviews-sql-booking-failure'),
  'A failed notification rolls back the review');
select pg_temp.assert_reviews(8, pg_temp.review_sqlstate(format(
  'insert into public.reviews(booking_id,buyer_id,seller_id) values (%L,%L,%L)', 'reviews-sql-booking-past', :'buyer', :'outsider'
)) = '42501' and pg_temp.review_sqlstate(
  $$update public.reviews set seller_id = auth.uid()$$
) = '42501' and pg_temp.review_sqlstate(
  $$delete from public.reviews$$
) = '42501', 'Clients cannot insert, spoof, edit or delete reviews');
select pg_temp.assert_reviews(9, pg_temp.review_sqlstate(
  $$select public.write_dish('approve', 'reviews-sql-pending')$$
) = '42501', 'A buyer cannot moderate a dish');

select set_config('request.jwt.claims', json_build_object('sub', :'outsider', 'role', 'authenticated',
  'user_metadata', json_build_object('role','moderator'))::text, true) as claims \gset
select pg_temp.assert_reviews(10, pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-main', 5, 4, 'Foreign booking')$$
) = '42501' and not exists (select from public.reviews where id = :'review_id'), 'A foreign buyer cannot create or read the raw review');
select pg_temp.assert_reviews(11, exists (select from public.dish_reviews where id = :'review_id')
  and pg_temp.review_sqlstate($$select booking_id, buyer_id from public.dish_reviews$$) = '42703',
  'The public review exposes neither the booking ID nor the author UUID');
select pg_temp.assert_reviews(12, pg_temp.review_sqlstate(
  $$select public.write_dish('reject', 'reviews-sql-pending', rejection_reason => 'Spoofed role')$$
) = '42501' and not exists (select from public.moderation_decisions), 'Client metadata cannot confer moderator privileges');

select set_config('request.jwt.claims', json_build_object('sub', :'buyer', 'role', 'authenticated')::text, true) as claims \gset
select (public.create_review('reviews-sql-booking-past', 2, 4, repeat(chr(128512), 500))).id as past_review \gset
select pg_temp.assert_reviews(13, (select rating = 3 and length(body) = 500 from public.reviews where id = :'past_review'),
  'A review at the exact UTF-16 boundary is accepted');

select set_config('request.jwt.claims', json_build_object('sub', :'cook', 'role', 'authenticated')::text, true) as claims \gset
select pg_temp.assert_reviews(14, (select count(*) = 1 and bool_and(recipient_id = auth.uid() and kind = 'review'
  and booking_id = 'reviews-sql-booking-main' and booking_reference = 'FS-A779031')
  from public.notifications where event_key = 'review:' || :'review_id'),
  'Exactly one private review notification retains the original booking reference');
select pg_temp.assert_reviews(15, (select rating = 3.75 and review_count = 2 and seller_display_name = 'Rated Cook'
  from public.get_seller_ratings(array[:'cook'::uuid])), 'Seller average combines both dishes and returns a public name');
select pg_temp.assert_reviews(16, (select rating = 4.5 and review_count = 1 from public.dish_ratings where dish_id = 'reviews-sql-main')
  and (select rating is null and review_count = 0 from public.dish_ratings where dish_id = 'reviews-sql-empty'),
  'Dish ratings are isolated and unrated dishes are null with count zero');
select pg_temp.assert_reviews(17, pg_temp.review_sqlstate(
  $$select public.create_review('reviews-sql-booking-main', 5, 4, 'Seller impersonation')$$
) = '42501' and pg_temp.review_sqlstate(
  $$select public.write_dish('reject', 'reviews-sql-pending', rejection_reason => 'Not a moderator')$$
) = '42501', 'A cook cannot review a booking or moderate a listing');
select (public.write_dish('delete', 'reviews-sql-past')).id as archived_dish \gset
select pg_temp.assert_reviews(18, exists (select from public.reviews where id = :'past_review')
  and not exists (select from public.dish_reviews where id = :'past_review')
  and not exists (select from public.dish_ratings where dish_id = :'archived_dish')
  and (select review_count = 2 from public.get_seller_ratings(array[:'cook'::uuid])),
  'Archiving retains participant history and seller reputation while hiding reviews for the archived listing');

reset role;
update public.reviews set hidden_at = clock_timestamp() where id = :'review_id';
set local role anon;
set local request.jwt.claims = '{"role":"anon"}';
select pg_temp.assert_reviews(19, not exists (select from public.dish_reviews where id = :'review_id')
  and (select rating is null and review_count = 0 from public.dish_ratings where dish_id = 'reviews-sql-main')
  and (select rating = 3 and review_count = 1 from public.get_seller_ratings(array[:'cook'::uuid])),
  'Hidden reviews are excluded from public lists, dish ratings and seller averages');
select pg_temp.assert_reviews(20, (select rating is null and review_count = 0 and seller_display_name is null
  from public.get_seller_ratings(array[:'unrated_cook'::uuid])) and
  (select count(*) = 1 from public.get_seller_ratings(array[:'cook'::uuid, :'cook'::uuid])),
  'Unrated private sellers do not reveal profile data and repeated batch IDs are deduplicated');
select pg_temp.assert_reviews(21, pg_temp.review_sqlstate($$select * from public.reviews$$) = '42501'
  and pg_temp.review_sqlstate($$select * from public.moderation_decisions$$) = '42501'
  and pg_temp.review_sqlstate($$select * from public.profile_private$$) = '42501'
  and pg_temp.review_sqlstate($$select public.create_review('reviews-sql-booking-main', 5, 4, 'Guest')$$) = '42501',
  'Guests get only the explicit public projections and cannot write reviews');
select pg_temp.assert_reviews(22, pg_temp.review_sqlstate(
  $$select public.get_seller_ratings(array_fill(gen_random_uuid(), array[101]))$$
) = '22023', 'Rating batches are limited');

reset role;
set local request.jwt.claims = '';
select pg_temp.assert_reviews(23, pg_temp.review_sqlstate(
  $$update public.dishes set status = 'rejected', moderation_reason = 'Bypass' where id = 'reviews-sql-pending'$$
) = '42501' and (select status = 'pending' from public.dishes where id = 'reviews-sql-pending'),
  'The existing decision trigger refuses a status change without its corresponding journal record');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'moderator', 'role', 'authenticated')::text, true) as claims \gset
select moderation_submission_id as first_submission from public.dishes where id = 'reviews-sql-pending' \gset
select jsonb_build_object('submission_id', :'first_submission', 'request_id', :'decision_key') as first_attempt \gset
select pg_temp.assert_reviews(24, pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L, chr(160))', 'reject', 'reviews-sql-pending', :'first_attempt'
)) = '23514', 'A nonblank rejection reason is required');
select (public.write_dish('reject', 'reviews-sql-pending', :'first_attempt', '  Clarify ingredients  ')).status as rejected_status \gset
select id as decision_id from public.moderation_decisions where dish_id = 'reviews-sql-pending' \gset
select pg_temp.assert_reviews(25, :'rejected_status' = 'rejected' and (select moderator_id = auth.uid()
  and moderator_name = 'Moderator' and decision = 'rejected' and previous_status = 'pending' and new_status = 'rejected'
  and reason = 'Clarify ingredients' from public.moderation_decisions where id = :'decision_id'),
  'The original moderation RPC records the verified moderator, transition and reason');
select pg_temp.assert_reviews(26, (public.write_dish('reject', 'reviews-sql-pending', :'first_attempt', 'Clarify ingredients')).status = 'rejected'
  and (select count(*) = 1 from public.moderation_decisions where dish_id = 'reviews-sql-pending'),
  'Identical requests replay the original decision without creating another row');
select pg_temp.assert_reviews(27, pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L, %L)', 'reject', 'reviews-sql-pending', :'first_attempt', 'Different reason'
)) = '22023' and pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L, %L)', 'reject', 'reviews-sql-moderation-failure', :'first_attempt', 'Clarify ingredients'
)) = '22023', 'A moderation UUID cannot be reused for a changed payload or listing');
select pg_temp.assert_reviews(28, pg_temp.review_sqlstate(
  $$update public.moderation_decisions set moderator_id = auth.uid()$$
) = '42501' and pg_temp.review_sqlstate(
  $$insert into public.moderation_decisions (dish_id) values ('reviews-sql-pending')$$
) = '42501' and pg_temp.review_sqlstate(
  $$delete from public.moderation_decisions$$
) = '42501', 'Even moderators cannot directly mutate the journal');
select pg_temp.assert_reviews(29, pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L, %L)', 'reject', 'reviews-sql-moderation-failure', (
    select jsonb_build_object('submission_id', moderation_submission_id, 'request_id', gen_random_uuid())
    from public.dishes where id = 'reviews-sql-moderation-failure'
  ), 'Failure'
)) = '23514' and (select status = 'pending' from public.dishes where id = 'reviews-sql-moderation-failure')
  and not exists (select from public.moderation_decisions where dish_id = 'reviews-sql-moderation-failure'),
  'Notification failure rolls back both the decision and status update');
select pg_temp.assert_reviews(30, not exists (select from public.profile_private where user_id = :'cook')
  and not exists (select from public.reviews where id = :'review_id')
  and not exists (select from public.conversations where dish_id = 'reviews-sql-main'),
  'Moderation rights do not expose private reviews, profiles or correspondence');

select set_config('request.jwt.claims', json_build_object('sub', :'cook', 'role', 'authenticated')::text, true) as claims \gset
select pg_temp.assert_reviews(31, (select moderation_reason = 'Clarify ingredients' from public.dishes where id = 'reviews-sql-pending')
  and not exists (select from public.moderation_decisions where dish_id = 'reviews-sql-pending')
  and (select count(*) = 1 and bool_and(kind = 'dish_rejected' and body like '%Clarify ingredients')
    from public.notifications where event_key = 'moderation:' || :'decision_id'),
  'The owner sees the exact reason and one notification without the internal journal');
select (public.write_dish('save', 'reviews-sql-pending')).id as saved \gset
select (public.write_dish('submit', 'reviews-sql-pending')).moderation_submission_id as second_submission \gset
select pg_temp.assert_reviews(32, :'second_submission' <> :'first_submission', 'Resubmission gets a fresh version');

select set_config('request.jwt.claims', json_build_object('sub', :'moderator', 'role', 'authenticated')::text, true) as claims \gset
select pg_temp.assert_reviews(33, pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L, %L)', 'reject', 'reviews-sql-pending', :'first_attempt', 'Clarify ingredients'
)) = '23514' and pg_temp.review_sqlstate(
  $$select public.write_dish('reject', 'reviews-sql-pending', rejection_reason => 'Clarify ingredients')$$
) = '22023' and pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L)', 'approve', 'reviews-sql-pending',
    jsonb_build_object('submission_id', :'first_submission', 'request_id', gen_random_uuid())
)) = '23514' and (select status = 'pending' from public.dishes where id = 'reviews-sql-pending'),
  'Late retries and stale first attempts cannot affect newly submitted content');
select (public.write_dish('approve', 'reviews-sql-pending', jsonb_build_object(
  'submission_id', :'second_submission', 'request_id', gen_random_uuid()))).status as approved_status \gset
select pg_temp.assert_reviews(34, :'approved_status' = 'published'
  and (select count(*) = 2 and count(*) filter (where decision = 'approved' and reason is null) = 1
    from public.moderation_decisions where dish_id = 'reviews-sql-pending'),
  'A valid resubmission has its own moderation decision and retains the earlier decision');

reset role;
select pg_temp.assert_reviews(35, (select count(*) = 2 from public.notifications
  where dish_id = 'reviews-sql-pending' and event_key like 'moderation:mod-%'),
  'Only committed, distinct decisions produce moderation notices');
select pg_temp.assert_reviews(36, pg_temp.review_sqlstate(format(
  'insert into public.reviews(booking_id,dish_id,buyer_id,seller_id,buyer_name,quality,freshness,body) values (%L,%L,%L,%L,%L,5,5,%L)',
  'reviews-sql-booking-active', 'reviews-sql-main', :'buyer', :'outsider', 'Spoofed', 'Bad context'
)) = '23503', 'The composite booking FK rejects mismatched parties even outside the RPC');
select pg_temp.assert_reviews(37, has_function_privilege('authenticated', 'public.create_review(text,integer,integer,text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.create_review(text,integer,integer,text)', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.on_dish_moderated()', 'EXECUTE')
  and not has_function_privilege('authenticated', 'private.version_dish_submission()', 'EXECUTE'),
  'RPC execution and trigger privileges are explicitly scoped');
select pg_temp.assert_reviews(38, (select relrowsecurity from pg_class where oid = 'public.reviews'::regclass)
  and (select relrowsecurity from pg_class where oid = 'public.moderation_decisions'::regclass)
  and not has_table_privilege('service_role', 'public.reviews', 'INSERT, UPDATE, DELETE')
  and not has_table_privilege('service_role', 'public.moderation_decisions', 'INSERT, UPDATE, DELETE'),
  'New tables enable RLS and Data API roles lack direct write privileges');
select pg_temp.assert_reviews(39, not has_column_privilege('anon', 'public.dishes', 'moderation_submission_id', 'UPDATE')
  and not exists (select from pg_attribute where attrelid = 'public.catalog_dishes'::regclass and attname = 'moderation_submission_id')
  and pg_temp.review_sqlstate(
    $$select seller_display_name, bio from public.get_seller_ratings(array[]::uuid[])$$
  ) = '42703', 'Catalog and rating projections add no protected moderation or profile data');

set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'moderator', 'role', 'authenticated')::text, true) as claims \gset
select pg_temp.assert_reviews(40, pg_temp.review_sqlstate(
  $$select public.write_dish('approve', 'reviews-sql-moderation-failure')$$
) = '22023' and pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L, %L)', 'reject', 'reviews-sql-moderation-failure',
  jsonb_build_object('request_id', gen_random_uuid()), 'Valid reason'
)) = '22023' and pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L)', 'approve', 'reviews-sql-moderation-failure',
  jsonb_build_object('submission_id', gen_random_uuid())
)) = '22023', 'Both UUIDs are required for every moderation call');
select pg_temp.assert_reviews(41, pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L)', 'approve', 'reviews-sql-moderation-failure',
  :'first_attempt'::jsonb || jsonb_build_object('moderator_id', auth.uid(), 'status', 'published')
)) = '22023' and pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L, %L)', 'approve', 'reviews-sql-moderation-failure', :'first_attempt', 'Not an approval field'
)) = '22023' and not exists (select from public.moderation_decisions where dish_id = 'reviews-sql-moderation-failure'),
  'Caller-supplied actor, status or approval reason is disallowed');

select set_config('request.jwt.claims', json_build_object('sub', :'cook', 'role', 'authenticated')::text, true) as claims \gset
select pg_temp.assert_reviews(42, pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L)', 'save', 'reviews-sql-pending',
  jsonb_build_object('moderation_submission_id', gen_random_uuid())
)) = '22023' and pg_temp.review_sqlstate(
  $$update public.dishes set moderation_submission_id = gen_random_uuid() where id = 'reviews-sql-pending'$$
) = '42501', 'Dish owner cannot assign the version through save or REST privileges');
select (public.write_dish('delete', 'reviews-sql-pending')).id as archived_moderated_dish \gset
select set_config('request.jwt.claims', json_build_object('sub', :'moderator', 'role', 'authenticated')::text, true) as claims \gset
select pg_temp.assert_reviews(43, (select count(*) = 2 from public.moderation_decisions where dish_id = :'archived_moderated_dish')
  and not exists (select from public.catalog_dishes where id = :'archived_moderated_dish'),
  'Archiving a listing preserves its approval and rejection journal');

reset role;
select pg_temp.assert_reviews(44, (
  select reloptions @> array['security_barrier=true'] from pg_class where oid = 'public.dish_reviews'::regclass
) and (
  select reloptions @> array['security_invoker=true'] from pg_class where oid = 'public.dish_ratings'::regclass
) and not has_table_privilege('anon', 'public.reviews', 'SELECT')
  and not has_table_privilege('authenticated', 'public.dish_reviews', 'INSERT, UPDATE, DELETE')
  and not has_table_privilege('authenticated', 'public.dish_ratings', 'INSERT, UPDATE, DELETE'),
  'Public projections use explicit privilege boundaries and do not grant raw review reads');
select pg_temp.assert_reviews(45, (
  select count(*) = 3 and bool_and(prosecdef and proconfig = array['search_path=""'])
  from pg_proc where oid in ('private.write_dish(text,text,jsonb,text)'::regprocedure,
    'private.create_review(text,integer,integer,text)'::regprocedure, 'public.get_seller_ratings(uuid[])'::regprocedure)
) and not has_function_privilege('anon', 'private.write_dish(text,text,jsonb,text)', 'EXECUTE')
  and not has_function_privilege('anon', 'public.write_dish(text,text,jsonb,text)', 'EXECUTE')
  and not has_function_privilege('service_role', 'public.get_seller_ratings(uuid[])', 'EXECUTE'),
  'Definer functions pin search_path and RPC grants are restricted to their intended roles');

-- Emulate a trusted promotion while the cook still owns a pending listing.
update private.user_roles set role = 'moderator' where user_id = :'cook';
set local role authenticated;
select set_config('request.jwt.claims', json_build_object('sub', :'cook', 'role', 'authenticated')::text, true) as claims \gset
select jsonb_build_object('submission_id', moderation_submission_id, 'request_id', gen_random_uuid()) as own_decision
from public.dishes where id = 'reviews-sql-own-pending' \gset
select pg_temp.assert_reviews(46, public.get_my_role() = 'moderator' and pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L)', 'approve', 'reviews-sql-own-pending', :'own_decision'
)) = '42501', 'A promoted owner cannot approve their pending listing');
select pg_temp.assert_reviews(47, pg_temp.review_sqlstate(format(
  'select public.write_dish(%L, %L, %L, %L)', 'reject', 'reviews-sql-own-pending', :'own_decision', 'Self rejection'
)) = '42501'
  and (select status = 'pending' and moderation_reason is null from public.dishes where id = 'reviews-sql-own-pending')
  and not exists (select from public.moderation_decisions where dish_id = 'reviews-sql-own-pending')
  and not exists (select from public.notifications where dish_id = 'reviews-sql-own-pending'),
  'Self rejection also fails without changing status, journal or notifications');

select set_config('request.jwt.claims', json_build_object('sub', :'moderator', 'role', 'authenticated')::text, true) as claims \gset
select (public.write_dish('approve', 'reviews-sql-own-pending', :'own_decision')).status as independent_status \gset
select pg_temp.assert_reviews(48, :'independent_status' = 'published'
  and (public.write_dish('approve', 'reviews-sql-own-pending', :'own_decision')).status = 'published',
  'An independent moderator can approve the same submission and replay the decision');
reset role;
select pg_temp.assert_reviews(49,
  (select count(*) = 1 and bool_and(moderator_id = :'moderator' and decision = 'approved')
    from public.moderation_decisions where dish_id = 'reviews-sql-own-pending')
  and (select count(*) = 1 and bool_and(recipient_id = :'cook' and kind = 'dish_approved')
    from public.notifications where dish_id = 'reviews-sql-own-pending'),
  'Independent approval records one decision and one owner notification');

rollback;
