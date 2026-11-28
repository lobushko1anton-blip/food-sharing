begin;
select '1..51';

create function pg_temp.assert_comms(number integer, passed boolean, description text)
returns text language sql as $$
  select case when passed is true then 'ok ' else 'not ok ' end || number || ' - ' || description;
$$;

create function pg_temp.comms_sqlstate(statement text)
returns text language plpgsql security invoker as $$
begin
  execute statement;
  return '00000';
exception when others then
  return sqlstate;
end;
$$;

alter table public.notifications add constraint test_comms_notification_failure
  check (dish_id is distinct from 'comms-sql-rollback' and body not like '%blocked-for-test%');
insert into auth.users (id, email, raw_user_meta_data) values
  ('7bdab540-6b5d-4927-9703-6392739e1101', 'comms-sql-buyer@example.test', '{"role":"buyer","name":"Buyer"}'),
  ('7bdab540-6b5d-4927-9703-6392739e1102', 'comms-sql-other@example.test', '{"role":"buyer"}'),
  ('7bdab540-6b5d-4927-9703-6392739e1103', 'comms-sql-seller@example.test', '{"role":"cook","name":"Seller"}'),
  ('7bdab540-6b5d-4927-9703-6392739e1104', 'comms-sql-mod@example.test', '{"role":"buyer"}');
update private.user_roles set role = 'moderator' where user_id = '7bdab540-6b5d-4927-9703-6392739e1104';

insert into public.dishes (id, public_code, owner_id, title, description, category, ingredients, price, portions_available,
  location, latitude, longitude, status, expires_at)
select 'comms-sql-' || fixture.label, 'FS-D-88888' || fixture.code, '7bdab540-6b5d-4927-9703-6392739e1103',
  'Soup', 'Fresh', 'Soup', array['potato'], 10, 5, 'Pickup', 50, 36, fixture.status, now() + fixture.freshness
from (values
  ('main', 1, 'published', interval '2 days'), ('draft', 2, 'draft', interval '2 days'),
  ('other', 3, 'published', interval '2 days'), ('rollback', 4, 'published', interval '2 days'),
  ('expire', 5, 'published', interval '5 hours'), ('reject', 6, 'pending', interval '2 days'),
  ('approve', 7, 'pending', interval '2 days')
) as fixture(label, code, status, freshness);
insert into public.dish_photos (id, dish_id, position, storage_path, uploaded_at)
values ('7bdab540-6b5d-4927-9703-6392739e1190', 'comms-sql-approve', 0,
  '7bdab540-6b5d-4927-9703-6392739e1103/7bdab540-6b5d-4927-9703-6392739e1190', now());
select '7bdab540-6b5d-4927-9703-6392739e1103' as seller, '7bdab540-6b5d-4927-9703-6392739e1101' as buyer,
  '4841e564-faee-4d2c-a884-a636fafee101' as request_key,
  '4841e564-faee-4d2c-a884-a636fafee102' as booking_key \gset

set local role authenticated;
set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1101","role":"authenticated"}';
select (public.open_conversation(p_dish_id => 'comms-sql-main', p_peer_id => :'seller')).id as general_id \gset
select pg_temp.assert_comms(1, exists (select from public.conversations where id = :'general_id' and booking_id is null
  and buyer_id = auth.uid() and seller_id = :'seller'), 'Buyer opens a general conversation with the actual cook without a booking');
select pg_temp.assert_comms(2, (public.open_conversation(p_dish_id => 'comms-sql-main', p_peer_id => :'seller')).id = :'general_id',
  'Opening the same general conversation returns its stable ID');
select pg_temp.assert_comms(3, pg_temp.comms_sqlstate(
  'select public.open_conversation(p_dish_id => ''comms-sql-main'', p_peer_id => ''7bdab540-6b5d-4927-9703-6392739e1102'')'
) = '42501', 'A supplied peer cannot impersonate the owner');
select pg_temp.assert_comms(4, pg_temp.comms_sqlstate(format(
  'select public.open_conversation(p_dish_id => ''comms-sql-draft'', p_peer_id => %L)', :'seller'
)) = '42501', 'A known unpublished dish ID does not allow a new thread');
select pg_temp.assert_comms(5, pg_temp.comms_sqlstate(format(
  'update public.conversations set seller_id = auth.uid() where id = %L', :'general_id'
)) = '42501', 'Conversation participants cannot be assigned by client update');

select (public.send_message(:'general_id', '  Hello  ', :'request_key')).id as message_id \gset
select pg_temp.assert_comms(6, (select sender_id = auth.uid() and recipient_id = :'seller' and body = 'Hello'
  and sender_name = 'Buyer' and recipient_name = 'Seller' and not is_read from public.messages where id = :'message_id'),
  'Sender and recipient come from the session and conversation');
select pg_temp.assert_comms(7, (public.send_message(:'general_id', 'Hello', :'request_key')).id = :'message_id'
  and (select count(*) = 1 from public.messages where conversation_id = :'general_id'), 'Identical retries do not duplicate messages');
select pg_temp.assert_comms(8, pg_temp.comms_sqlstate(format(
  'select public.send_message(%L, ''Changed'', %L)', :'general_id', :'request_key'
)) = '22023', 'Reusing a send UUID with changed text fails');
select (public.open_conversation(p_dish_id => 'comms-sql-other', p_peer_id => :'seller')).id as other_general \gset
select pg_temp.assert_comms(9, pg_temp.comms_sqlstate(format(
  'select public.send_message(%L, ''Hello'', %L)', :'other_general', :'request_key'
)) = '22023', 'A sender cannot reuse a send UUID in a different thread');
select pg_temp.assert_comms(10, pg_temp.comms_sqlstate(format(
  'select public.send_message(%L, ''   '', gen_random_uuid())', :'general_id'
)) = '22023' and pg_temp.comms_sqlstate(format(
  'select public.send_message(%L, repeat(chr(128512),501), gen_random_uuid())', :'general_id'
)) = '23514', 'Blank messages and messages over 1000 UTF-16 units are rejected');
select pg_temp.assert_comms(11, pg_temp.comms_sqlstate(format(
  'insert into public.messages(conversation_id, sender_id) values (%L, %L)', :'general_id', :'seller'
)) = '42501', 'Direct insert cannot spoof a sender');
select updated_at as activity_before_failure from public.conversations where id = :'general_id' \gset
select pg_temp.assert_comms(12, pg_temp.comms_sqlstate(format(
  'select public.send_message(%L, ''blocked-for-test'', gen_random_uuid())', :'general_id'
)) = '23514', 'A notification insertion failure aborts sending');
select pg_temp.assert_comms(13, not exists (select from public.messages where body = 'blocked-for-test')
  and (select updated_at = :'activity_before_failure'::timestamptz from public.conversations where id = :'general_id'),
  'Failed notification rolls back the message and conversation activity');
select pg_temp.assert_comms(14, public.unread_message_count() = 0 and public.unread_notification_count() = 0
  and public.mark_messages_read(:'general_id') = 0, 'Sender cannot count or mark their outbound message as received');

set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1102","role":"authenticated"}';
select pg_temp.assert_comms(15, not exists (select from public.conversations where id = :'general_id')
  and not exists (select from public.messages where id = :'message_id'), 'Another buyer cannot read a thread or message by exact ID');
select pg_temp.assert_comms(16, pg_temp.comms_sqlstate(format('select public.mark_messages_read(%L)', :'general_id')) = '42501'
  and public.unread_message_count(:'general_id') = 0, 'Foreign read-state mutation fails and count reveals nothing');
select pg_temp.assert_comms(17, pg_temp.comms_sqlstate(format(
  'select public.send_message(%L, ''Spoof'', gen_random_uuid())', :'general_id'
)) = '42501', 'Another buyer cannot send to a known foreign conversation');
set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1104","role":"authenticated","user_metadata":{"role":"buyer"}}';
select pg_temp.assert_comms(18, not exists (select from public.messages where id = :'message_id')
  and pg_temp.comms_sqlstate(format('select public.open_conversation(p_dish_id => ''comms-sql-main'', p_peer_id => %L)', :'seller')) = '42501',
  'Moderator has no automatic chat access and cannot change roles through metadata');

set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1103","role":"authenticated"}';
select pg_temp.assert_comms(19, (public.open_conversation(p_dish_id => 'comms-sql-main', p_peer_id => :'buyer')).id = :'general_id'
  and public.unread_message_count(:'general_id') = 1, 'Seller reopens a real buyer conversation and counts its unread message');
select pg_temp.assert_comms(20, pg_temp.comms_sqlstate(
  'select public.open_conversation(p_dish_id => ''comms-sql-main'', p_peer_id => ''7bdab540-6b5d-4927-9703-6392739e1102'')'
) = '42501', 'Seller cannot open an unestablished conversation for an arbitrary buyer');
select id as notice_id from public.notifications where message_id = :'message_id' \gset
select pg_temp.assert_comms(21, public.unread_notification_count() = 1 and (select kind = 'message_received'
  and conversation_id = :'general_id' and booking_id is null from public.notifications where id = :'notice_id'),
  'Exactly one private message notification points to the general thread');
select public.mark_messages_read(:'general_id') as marked_message \gset
select pg_temp.assert_comms(22, :'marked_message' = '1' and public.unread_message_count() = 0
  and (select is_read and read_at is not null from public.messages where id = :'message_id'), 'Recipient marks their incoming message read');
select pg_temp.assert_comms(23, public.mark_messages_read(:'general_id') = 0 and public.unread_notification_count() = 1,
  'Message and notification read state are separate and message marking is repeatable');
select public.mark_notifications_read(:'notice_id') as marked_notice \gset
select pg_temp.assert_comms(24, :'marked_notice' = '1' and public.unread_notification_count() = 0
  and public.mark_notifications_read(:'notice_id') = 0, 'Recipient can mark a notice once');

set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1101","role":"authenticated"}';
select pg_temp.assert_comms(25, not exists (select from public.notifications where id = :'notice_id')
  and public.mark_notifications_read(:'notice_id') = 0, 'Other user sees no notice and cannot change its state');
select pg_temp.assert_comms(26, pg_temp.comms_sqlstate(
  'insert into public.notifications(recipient_id,kind,event_key,title,body) values (auth.uid(),''legacy'',''x'',''x'',''x'')'
) = '42501', 'Client cannot create a system notification');
select pg_temp.assert_comms(27, pg_temp.comms_sqlstate(
  'select public.create_booking(''comms-sql-rollback'',1,gen_random_uuid())'
) = '23514' and (select portions_available = 5 from public.catalog_dishes where id = 'comms-sql-rollback')
  and not exists (select from public.bookings where dish_id = 'comms-sql-rollback'),
  'Failed booking notification rolls back booking and stock reservation');
select (public.create_booking('comms-sql-main', 1, :'booking_key', null, 'Booking comment')).id as booking_one \gset
select (public.create_booking('comms-sql-main', 1, gen_random_uuid())).id as booking_two \gset
select (public.open_conversation(p_booking_id => :'booking_one')).id as booking_thread \gset
select pg_temp.assert_comms(28, :'booking_thread' <> :'general_id' and exists (
  select from public.conversations where booking_id = :'booking_two' and id <> :'booking_thread'
), 'Bookings automatically get separate conversations from one another and from general messages');
select pg_temp.assert_comms(29, (public.create_booking('comms-sql-main', 1, :'booking_key', null, 'Booking comment')).id = :'booking_one'
  and (select count(*) = 1 from public.messages where conversation_id = :'booking_thread' and body = 'Booking comment')
  and (select count(*) = 1 from public.notifications where booking_id = :'booking_one' and kind = 'booking_created'),
  'Booking retry does not duplicate notification or initial comment');
select pg_temp.assert_comms(30, (select count(*) = 2 from public.notifications where kind = 'booking_created'), 'Buyer receives one creation notice for each booking');
select (public.cancel_booking(:'booking_one')).status as cancelled_status \gset
select (public.cancel_booking(:'booking_one')).status as repeated_cancel \gset

set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1102","role":"authenticated"}';
select pg_temp.assert_comms(31, pg_temp.comms_sqlstate(format('select public.open_conversation(p_booking_id => %L)', :'booking_one')) = '42501',
  'A known foreign booking ID cannot be used to open its conversation');
set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1103","role":"authenticated"}';
select pg_temp.assert_comms(32, (select count(*) = 2 from public.notifications where kind = 'booking_created')
  and (select count(*) = 1 from public.notifications where booking_id = :'booking_one' and kind = 'booking_cancelled')
  and (select count(*) = 1 from public.notifications where conversation_id = :'booking_thread' and kind = 'message_received'),
  'Seller receives creation, exactly one cancellation and the booking comment notification');
select (public.mark_booking_received(:'booking_two')).status as received_status \gset
select (public.mark_booking_received(:'booking_two')).status as repeated_received \gset
select (public.write_dish('delete', 'comms-sql-main')).id as archived_id \gset
select pg_temp.assert_comms(33, exists (select from public.messages where id = :'message_id')
  and (public.open_conversation(p_dish_id => 'comms-sql-main', p_peer_id => :'buyer')).id = :'general_id',
  'Archive preserves general conversation access and message history');
select public.refresh_expiration_notifications() as expiring_count \gset
select pg_temp.assert_comms(34, :'expiring_count' = '1' and public.refresh_expiration_notifications() = 0
  and exists (select from public.notifications where dish_id = 'comms-sql-expire' and kind = 'dish_expiring'),
  'Expiration warnings are owner scoped and emitted only once per deadline');

set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1101","role":"authenticated"}';
select pg_temp.assert_comms(35, (select count(*) = 1 from public.notifications where booking_id = :'booking_two' and kind = 'booking_received'),
  'Buyer gets exactly one handoff notification despite repeating the RPC');
select pg_temp.assert_comms(36, (public.open_conversation(p_booking_id => :'booking_one')).id = :'booking_thread'
  and exists (select from public.messages where conversation_id = :'booking_thread'),
  'Cancelled booking chat remains accessible after its dish is archived');
select pg_temp.assert_comms(37, pg_temp.comms_sqlstate('select public.refresh_expiration_notifications()') = '42501',
  'Buyer cannot generate owner expiration warnings');
set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1104","role":"authenticated"}';
select (public.write_dish('reject', 'comms-sql-reject', jsonb_build_object(
  'submission_id', moderation_submission_id, 'request_id', gen_random_uuid()
), 'Needs changes')).id as rejected_dish from public.dishes where id = 'comms-sql-reject' \gset
select (public.write_dish('approve', 'comms-sql-approve', jsonb_build_object(
  'submission_id', moderation_submission_id, 'request_id', gen_random_uuid()
))).id as approved_dish from public.dishes where id = 'comms-sql-approve' \gset
set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1103","role":"authenticated"}';
select pg_temp.assert_comms(38, (select count(*) = 2 from public.notifications where kind in ('dish_approved','dish_rejected')),
  'Actual moderation decisions notify the listing owner');
select public.mark_notifications_read() as bulk_mark \gset
select pg_temp.assert_comms(39, :'bulk_mark'::integer > 0 and public.unread_notification_count() = 0, 'Bulk mark affects only the authenticated recipient');

reset role;
set local request.jwt.claims = '{}';
set local role anon;
select pg_temp.assert_comms(40, pg_temp.comms_sqlstate('select * from public.conversations') = '42501'
  and pg_temp.comms_sqlstate('select * from public.messages') = '42501'
  and pg_temp.comms_sqlstate('select * from public.notifications') = '42501', 'Anonymous clients cannot read private tables');
select pg_temp.assert_comms(41, pg_temp.comms_sqlstate('select public.unread_message_count()') = '42501'
  and pg_temp.comms_sqlstate('select public.open_conversation()') = '42501', 'Anonymous clients cannot call private counters or open threads');
reset role;
select pg_temp.assert_comms(42, not has_function_privilege('authenticated','private.on_booking_event()','EXECUTE')
  and not has_table_privilege('authenticated','public.notifications','INSERT, UPDATE, DELETE'), 'Notification writers are not exposed to clients');
select pg_temp.assert_comms(43, count(*) = 5 and bool_and(prosecdef and proconfig @> array['search_path=""']
  and not has_function_privilege('anon', oid, 'EXECUTE')), 'Privileged RPCs pin search_path and deny anonymous execution')
from pg_proc where pronamespace = 'private'::regnamespace and proname in (
  'open_conversation','send_message','mark_messages_read','mark_notifications_read','refresh_expiration_notifications'
);

insert into public.messages (id, conversation_id, sender_id, recipient_id, sender_name, recipient_name, body, is_read)
values ('comms-sql-historical-message', :'general_id', :'buyer', :'seller', 'Buyer', 'Seller', 'Historical message', null);
select pg_temp.assert_comms(44, pg_temp.comms_sqlstate(
  'update public.messages set read_at = now() where id = ''comms-sql-historical-message'''
) = '23514', 'Unknown historical read state cannot have a fabricated read timestamp');
select pg_temp.assert_comms(45, pg_temp.comms_sqlstate(
  'update public.messages set request_id = gen_random_uuid() where id = ''comms-sql-historical-message'''
) = '23514', 'A new send cannot use the unknown historical read state');

set local role authenticated;
set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1103","role":"authenticated"}';
select pg_temp.assert_comms(46, public.unread_message_count(:'general_id') = 0 and (
  select is_read is null and read_at is null from public.messages where id = 'comms-sql-historical-message'
), 'Historical unknown is visible and separate from confirmed unread or read');
select public.mark_messages_read(:'general_id') as marked_history \gset
select pg_temp.assert_comms(47, :'marked_history' = '1' and (
  select is_read is true and read_at is not null from public.messages where id = 'comms-sql-historical-message'
), 'Explicit marking by the recipient records a new read event');
select pg_temp.assert_comms(48, pg_temp.comms_sqlstate(format(
  'update public.notifications set recipient_id = %L, kind = ''legacy'', dish_id = null where id = %L', :'buyer', :'notice_id'
)) = '42501', 'Client cannot change the system type, recipient or target on a notification');
select pg_temp.assert_comms(49, pg_temp.comms_sqlstate(format(
  'select public.refresh_expiration_notifications(p_recipient_id => %L, p_dish_id => ''comms-sql-expire'')', :'buyer'
)) = '42883', 'Expiration RPC accepts neither a recipient nor event input');

set local request.jwt.claims = '{"sub":"7bdab540-6b5d-4927-9703-6392739e1101","role":"authenticated"}';
select pg_temp.assert_comms(50, pg_temp.comms_sqlstate(format(
  'select public.send_message(%L, chr(160) || chr(65279), gen_random_uuid())', :'general_id'
)) = '22023', 'A message containing only JavaScript whitespace is rejected');
select (public.create_booking('comms-sql-other', 1, gen_random_uuid(), null, chr(160) || chr(65279))).id as blank_booking \gset
select pg_temp.assert_comms(51, exists (select from public.bookings where id = :'blank_booking')
  and not exists (select from public.messages as message join public.conversations as thread on thread.id = message.conversation_id
      where thread.booking_id = :'blank_booking'), 'A blank booking comment neither emits a message nor prevents reservation');
rollback;
