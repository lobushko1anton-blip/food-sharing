import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { deleteMessagingFixtures } from './fixture-cleanup.mjs';

const origin = 'http://127.0.0.1:54321';
const key = process.env.FOOD_SHARING_LOCAL_PUBLISHABLE_KEY;
assert.ok(key?.startsWith('sb_publishable_'), 'Use the local publishable key');
const dockerHost = execFileSync('docker', ['context', 'inspect', '--format', '{{.Endpoints.docker.Host}}'], { encoding: 'utf8' }).trim();
assert.match(dockerHost, /^(npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/, 'Use a local Docker context');
const psql = [
  '--host', dockerHost, 'exec', '-i', 'supabase_db_food-sharing',
  'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres',
];
const runId = randomUUID();
const password = randomUUID();
const emails = ['seller', 'buyer', 'other', 'moderator'].map(role => `fs-comms-${role}-${runId}@example.test`);
const fixtureUsers = `select id from auth.users where email in (${emails.map(email => `'${email}'`).join(', ')})`;
const prefix = `comms-it-${runId}-`;
const fixtureDishes = `select id from public.dishes where starts_with(id, '${prefix}') and owner_id in (${fixtureUsers})`;
let checks = 0;

function sql(statement) {
  return execFileSync('docker', psql, { input: statement, encoding: 'utf8', timeout: 20_000 }).trim();
}

function check(passed, label) {
  assert.ok(passed, label);
  console.log(`ok ${++checks} - ${label}`);
}

async function request(path, token, { method = 'GET', body } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(25_000),
  });
  return { ok: response.ok, status: response.status, data: await response.json() };
}

async function signUp(index, role) {
  const result = await request('/auth/v1/signup', undefined, {
    method: 'POST', body: { email: emails[index], password, data: { name: `Test ${role}`, role } },
  });
  assert.ok(result.ok && result.data.access_token, `Local Auth needs an active session (HTTP ${result.status})`);
  assert.match(result.data.user.id, /^[a-f0-9-]{36}$/);
  return { id: result.data.user.id, token: result.data.access_token };
}

const rpc = (name, actor, body = {}) => request(`/rest/v1/rpc/${name}`, actor?.token, { method: 'POST', body });
const rows = (table, actor, field, value) => request(
  `/rest/v1/${table}${field ? `?${field}=eq.${encodeURIComponent(value)}` : ''}`, actor?.token,
);
const openDish = (actor, dishId, peer) => rpc('open_conversation', actor, { p_dish_id: dishId, p_peer_id: peer });
const openBooking = (actor, bookingId) => rpc('open_conversation', actor, { p_booking_id: bookingId });
const send = (actor, id, body, key = randomUUID()) => rpc('send_message', actor, {
  p_conversation_id: id, p_body: body, p_request_id: key,
});
const errorsWith = (response, code) => !response.ok && response.data.code === code;

function seedDish(name, seller, status, interval) {
  const id = prefix + name;
  sql(`with code as (select nextval('private.dish_public_code_seq')::text as n)
    insert into public.dishes (id, public_code, owner_id, title, price, portions_available, status, expires_at)
    select '${id}', 'FS-D-' || lpad(n, greatest(6, length(n)), '0'), '${seller}', 'Soup', 10, 5,
      '${status}', now() + interval '${interval}' from code;`);
  return id;
}

async function contendForRow(table, id, functionName, start) {
  // Two independent HTTP requests must enter PostgreSQL while a third session holds the row.
  const holder = spawn('docker', psql, { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(holder, 'close').then(([code]) => code);
  const ready = new Promise(resolve => {
    let output = '';
    holder.stdout.on('data', chunk => {
      output += chunk.toString();
      if (output.includes('comms-lock-ready')) resolve();
    });
  });
  let requests;
  let waiting = 0;
  holder.stdin.write(`begin; select id from public.${table} where id = '${id}' for update; select 'comms-lock-ready';\n`);
  try {
    await Promise.race([
      ready, closed.then(code => { throw new Error(`Lock holder exited early (${code})`); }),
      delay(10_000, undefined, { ref: false }).then(() => { throw new Error('Timed out obtaining the test lock'); }),
    ]);
    requests = Promise.all(start());
    requests.catch(() => {});
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline && waiting < 2) {
      await delay(150);
      waiting = Number(sql(`select count(*) from pg_stat_activity where datname = current_database()
        and wait_event_type = 'Lock' and strpos(query, '${functionName}') > 0;`));
    }
  } finally {
    if (holder.exitCode === null) holder.stdin.end('rollback;\n');
    assert.equal(await closed, 0, 'Lock holder rolled back');
  }
  const replies = await requests;
  assert.ok(waiting >= 2, 'Both REST calls must be waiting in PostgreSQL before releasing the row lock');
  return replies;
}

try {
  const seller = await signUp(0, 'cook');
  const buyer = await signUp(1, 'buyer');
  const other = await signUp(2, 'buyer');
  const moderator = await signUp(3, 'buyer');
  sql(`update private.user_roles set role = 'moderator' where user_id = '${moderator.id}' and user_id in (${fixtureUsers});`);
  const dish = seedDish('main', seller.id, 'published', '2 days');
  const draft = seedDish('draft', seller.id, 'draft', '2 days');
  const pending = seedDish('pending', seller.id, 'pending', '2 days');
  const expiring = seedDish('expiring', seller.id, 'published', '1 hour');

  check(errorsWith(await openDish(seller, dish, buyer.id), '42501'), 'Seller cannot start an unsolicited general conversation');
  check(errorsWith(await openDish(buyer, dish, other.id), '42501')
    && errorsWith(await openDish(buyer, draft, seller.id), '42501'), 'Wrong peers and unpublished listings cannot open a new conversation');
  const [opened, reopened] = await contendForRow('dishes', dish, 'open_conversation', () => [
    openDish(buyer, dish, seller.id), openDish(buyer, dish, seller.id),
  ]);
  check(opened.ok && reopened.ok && opened.data.id === reopened.data.id && opened.data.booking_id === null,
    'Concurrent openings of a general conversation return the same ID');
  const thread = opened.data.id;
  check((await openDish(seller, dish, buyer.id)).data.id === thread, 'Seller can reopen the verified general conversation with peer');

  const requestId = randomUUID();
  const [sent, repeated] = await contendForRow('conversations', thread, 'send_message', () => [
    send(buyer, thread, '\u00a0Question\ufeff', requestId), send(buyer, thread, 'Question', requestId),
  ]);
  check(sent.ok && repeated.ok && sent.data.id === repeated.data.id && sent.data.sender_id === buyer.id
    && sent.data.recipient_id === seller.id, 'Overlapping identical REST sends return one message from the authenticated sender');
  check(errorsWith(await send(buyer, thread, 'Changed', requestId), '22023'), 'Reusing a send key with a changed body fails');
  check(errorsWith(await send(buyer, thread, '\u00a0\u2003\ufeff'), '22023')
    && errorsWith(await send(buyer, thread, '😀'.repeat(501)), '23514'), 'Unicode whitespace-only and oversized messages are rejected');
  check(errorsWith(await rpc('send_message', buyer, {
    p_conversation_id: thread, p_body: 'Impersonated', p_request_id: randomUUID(), p_sender_id: seller.id,
  }), 'PGRST202'), 'The RPC has no client-supplied sender argument');
  check(errorsWith(await request('/rest/v1/messages', buyer.token, {
    method: 'POST', body: { conversation_id: thread, sender_id: seller.id, recipient_id: buyer.id, body: 'Impersonated' },
  }), '42501'), 'Direct REST writes cannot impersonate a participant');
  check((await rows('messages', other, 'id', sent.data.id)).data.length === 0
    && (await rows('conversations', other, 'id', thread)).data.length === 0
    && (await rows('messages', moderator, 'id', sent.data.id)).data.length === 0
    && errorsWith(await send(other, thread, 'Foreign send'), '42501'), 'Outsiders and moderators cannot read or send in a known private thread');
  const embedded = await request(
    `/rest/v1/conversations?id=eq.${encodeURIComponent(thread)}&select=id,messages(id,body)`, other.token,
  );
  check(embedded.ok && embedded.data.length === 0, 'Embedding related messages does not bypass conversation RLS');
  check(errorsWith(await rpc('mark_messages_read', other, { p_conversation_id: thread }), '42501')
    && (await rpc('unread_message_count', other, { p_conversation_id: thread })).data === 0,
  'Foreign read marking is denied without leaking unread counts');
  const messageNotices = (await rows('notifications', seller, 'message_id', sent.data.id)).data;
  check(messageNotices.length === 1 && messageNotices[0].conversation_id === thread
    && messageNotices[0].recipient_id === seller.id && (await rows('notifications', buyer, 'id', messageNotices[0].id)).data.length === 0,
  'Sender retries emit one notification visible only to the recipient');
  check((await rpc('mark_messages_read', buyer, { p_conversation_id: thread })).data === 0
    && (await rpc('unread_message_count', seller)).data === 1
    && (await rpc('mark_messages_read', seller, { p_conversation_id: thread })).data === 1
    && (await rpc('unread_message_count', seller)).data === 0, 'Only the recipient can clear unread messages');
  const replied = await send(seller, thread, 'Answer');
  check(replied.ok && replied.data.recipient_id === buyer.id
    && (await rpc('unread_message_count', buyer)).data === 1, 'A seller reply is an unread incoming message for the buyer');
  check((await rpc('mark_notifications_read', buyer, { p_notification_id: messageNotices[0].id })).data === 0
    && (await rpc('unread_notification_count', seller)).data === 1
    && (await rpc('mark_notifications_read', seller, { p_notification_id: messageNotices[0].id })).data === 1
    && (await rpc('unread_notification_count', seller)).data === 0, 'Notification read state is private and independent of chat state');
  check(errorsWith(await request(`/rest/v1/notifications?id=eq.${encodeURIComponent(messageNotices[0].id)}`, seller.token, {
    method: 'PATCH', body: { recipient_id: buyer.id, kind: 'legacy', dish_id: null },
  }), '42501'), 'Even the recipient cannot rewrite the system type, recipient or target');

  const bookingInput = { p_dish_id: dish, p_portions: 1, p_request_id: randomUUID(), p_comment: 'Pickup question' };
  const booking = await rpc('create_booking', buyer, bookingInput);
  const second = await rpc('create_booking', buyer, { p_dish_id: dish, p_portions: 1, p_request_id: randomUUID() });
  check(booking.ok && second.ok, 'Two bookings are created for the same dish and participants');
  const bookingThread = (await openBooking(seller, booking.data.id)).data;
  check(bookingThread.id !== thread && (await openBooking(buyer, second.data.id)).data.id !== bookingThread.id
    && errorsWith(await openBooking(other, booking.data.id), '42501'), 'Bookings get separate participant-only conversations');
  const bookingRetry = await rpc('create_booking', buyer, bookingInput);
  check(bookingRetry.data.id === booking.data.id
    && (await rows('messages', seller, 'conversation_id', bookingThread.id)).data.length === 1,
  'Booking retry does not duplicate its initial chat message');
  const sellerBookingNotices = (await rows('notifications', seller, 'booking_id', booking.data.id)).data;
  check(sellerBookingNotices.length === 2 && sellerBookingNotices.some(item => item.kind === 'booking_created')
    && sellerBookingNotices.some(item => item.kind === 'message_received') && sellerBookingNotices.every(item => item.booking_reference === booking.data.reference)
    && (await rows('notifications', buyer, 'booking_id', booking.data.id)).data.length === 1,
  'Booking and comment notifications are emitted for their intended recipients only');
  for (let replay = 0; replay < 2; replay++) {
    assert.ok((await rpc('cancel_booking', buyer, { p_booking_id: booking.data.id })).ok);
    assert.ok((await rpc('mark_booking_received', seller, { p_booking_id: second.data.id })).ok);
  }
  check((await rows('notifications', seller, 'booking_id', booking.data.id)).data.filter(item => item.kind === 'booking_cancelled').length === 1
    && (await rows('notifications', buyer, 'booking_id', second.data.id)).data.filter(item => item.kind === 'booking_received').length === 1,
  'Repeated cancellation and handoff create one server event each');
  assert.ok((await rpc('write_dish', seller, { action: 'delete', dish_id: dish })).ok);
  check((await openBooking(buyer, booking.data.id)).data.id === bookingThread.id
    && (await openDish(seller, dish, buyer.id)).data.id === thread
    && (await rows('messages', seller, 'conversation_id', thread)).data.length === 2
    && errorsWith(await openDish(other, dish, seller.id), '42501'), 'Archive preserves existing conversations while denying new general threads');
  check(errorsWith(await rpc('write_dish', seller, { action: 'reject', dish_id: pending, rejection_reason: 'Forged decision' }), '42501')
    && (await rows('notifications', seller, 'dish_id', pending)).data.length === 0, 'Seller cannot trigger a forged moderation notification');
  const pendingRows = await rows('dishes', moderator, 'id', pending);
  assert.ok(pendingRows.ok);
  assert.ok((await rpc('write_dish', moderator, {
    action: 'reject', dish_id: pending, rejection_reason: 'Update title',
    details: { submission_id: pendingRows.data[0].moderation_submission_id, request_id: randomUUID() },
  })).ok);
  check((await rows('notifications', seller, 'dish_id', pending)).data[0]?.kind === 'dish_rejected',
    'An actual moderation decision notifies the listing owner');
  check((await rpc('refresh_expiration_notifications', seller)).data === 1
    && (await rpc('refresh_expiration_notifications', seller)).data === 0
    && (await rows('notifications', seller, 'dish_id', expiring)).data.length === 1,
  'Expiration refresh is scoped to the owner and stays idempotent');
  check(errorsWith(await rpc('refresh_expiration_notifications', seller, {
    p_recipient_id: buyer.id, p_dish_id: draft, p_expires_at: new Date().toISOString(),
  }), 'PGRST202') && errorsWith(await rpc('refresh_expiration_notifications', buyer), '42501'),
  'Expiration RPC accepts no recipient, dish or deadline inputs and rejects other roles');
  check(!(await rows('messages')).ok && !(await rows('conversations')).ok && !(await rows('notifications')).ok
    && !(await rpc('unread_notification_count')).ok, 'Unauthenticated users cannot read private data or counters');
} finally {
  sql(`begin;
    ${deleteMessagingFixtures(fixtureDishes)}
    delete from public.bookings where dish_id in (${fixtureDishes});
    delete from public.dishes where id in (${fixtureDishes});
    delete from auth.users where id in (${fixtureUsers});
    commit;`);
  for (const table of ['notifications', 'conversations', 'bookings']) {
    assert.equal(sql(`select count(*) from public.${table} where starts_with(dish_id, '${prefix}');`), '0');
  }
  assert.equal(sql(`select count(*) from auth.users where id in (${fixtureUsers});`), '0');
}

console.log(`${checks} communications checks passed. Temporary data removed.`);
