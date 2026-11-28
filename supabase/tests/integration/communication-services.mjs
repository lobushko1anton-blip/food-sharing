import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createServer } from 'vite';
import { deleteMessagingFixtures } from './fixture-cleanup.mjs';

const origin = 'http://127.0.0.1:54321';
const key = process.env.FOOD_SHARING_LOCAL_PUBLISHABLE_KEY;
assert.ok(key?.startsWith('sb_publishable_'), 'Use the publishable key of the local stack');
const dockerHost = execFileSync('docker', [
  'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}',
], { encoding: 'utf8' }).trim();
assert.match(dockerHost, /^(npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/, 'Use a local Docker context');
const psql = [
  '--host', dockerHost, 'exec', '-i', 'supabase_db_food-sharing',
  'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres',
];

const runId = randomUUID();
const prefix = 'communication-service-' + runId;
const dishId = prefix + '-dish';
const historicalId = prefix + '-history';
const password = randomUUID();
const emails = ['buyer', 'cook', 'outsider'].map(role => prefix + '-' + role + '@example.test');
const fixtureUsers = 'select id from auth.users where email in (' + emails.map(email => "'" + email + "'").join(', ') + ')';
const fixtureDishes = "select id from public.dishes where id = '" + dishId + "' and owner_id in (" + fixtureUsers + ')';

function sql(statement) {
  return execFileSync('docker', psql, { input: statement, encoding: 'utf8', timeout: 20_000 }).trim();
}

function localClient() {
  let discardNextSend = false;
  const client = createClient(origin, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      const target = new URL(url instanceof Request ? url.url : url);
      assert.equal(target.origin, origin);
      const response = await fetch(url, { ...init, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(25_000) });
      if (discardNextSend && target.pathname === '/rest/v1/rpc/send_message' && response.ok) {
        discardNextSend = false;
        await response.body.cancel();
        throw new TypeError('Simulated lost HTTP response after PostgreSQL committed');
      }
      return response;
    } },
  });
  return { client, discardNextSend: () => { discardNextSend = true; } };
}

async function signUp(index, role) {
  const fixture = localClient();
  const { data, error } = await fixture.client.auth.signUp({
    email: emails[index], password, options: { data: { name: 'Temporary ' + role, role } },
  });
  assert.ok(data.session && !error, 'Local Auth needs a session (code ' + (error?.code ?? 'email confirmation') + ')');
  assert.match(data.user.id, /^[a-f0-9-]{36}$/);
  return { ...fixture, id: data.user.id };
}

const vite = await createServer({
  configFile: false, envFile: false, optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, watch: null },
});
const codeIs = code => error => error.name === 'SupabaseCommunicationError' && error.code === code;
let checks = 0;

async function check(label, run) {
  await run();
  console.log('ok ' + ++checks + ' - ' + label);
}

try {
  const { createSupabaseMessageService } = await vite.ssrLoadModule('/src/services/supabaseMessageService.ts');
  const { createSupabaseNotificationService } = await vite.ssrLoadModule('/src/services/supabaseNotificationService.ts');
  const { createSupabaseBookingService } = await vite.ssrLoadModule('/src/services/supabaseBookingService.ts');
  const { createSupabaseDishService } = await vite.ssrLoadModule('/src/services/supabaseDishService.ts');

  const buyerAuth = await signUp(0, 'buyer');
  const sellerAuth = await signUp(1, 'cook');
  const outsiderAuth = await signUp(2, 'buyer');
  const guest = localClient().client;
  const buyer = createSupabaseMessageService(() => buyerAuth.client);
  const seller = createSupabaseMessageService(() => sellerAuth.client);
  const outsider = createSupabaseMessageService(() => outsiderAuth.client);
  const buyerNotices = createSupabaseNotificationService(() => buyerAuth.client);
  const sellerNotices = createSupabaseNotificationService(() => sellerAuth.client);
  const outsiderNotices = createSupabaseNotificationService(() => outsiderAuth.client);
  const bookings = createSupabaseBookingService(() => buyerAuth.client);
  const listing = { dishId, peerId: sellerAuth.id };

  // Trusted local fixture setup; all tested service operations use ordinary Auth sessions.
  sql("with code as (select nextval('private.dish_public_code_seq')::text as n) "
    + 'insert into public.dishes (id, public_code, owner_id, title, description, category, ingredients, '
    + 'location, pickup_address, latitude, longitude, price, portions_available, status, expires_at) '
    + "select '" + dishId + "', 'FS-D-' || lpad(n, greatest(6, length(n)), '0'), '" + sellerAuth.id
    + "', 'Soup', 'Fresh', 'Soup', array['potato'], 'Pickup', '{\"locality\":\"Kharkiv\"}', "
    + "50, 36, 12.50, 5, 'published', now() + interval '5 hours' from code;");

  let general;
  await check('The buyer opens a general thread; parallel opens and the seller reuse it', async () => {
    const [first, second] = await Promise.all([buyer.openConversation(listing), buyer.openConversation(listing)]);
    general = first;
    assert.equal(first.id, second.id);
    assert.equal(first.bookingId, null);
    assert.equal(first.href, '/messages?dish=' + dishId + '&peer=' + sellerAuth.id);
    const reopened = await seller.openConversation({ dishId, peerId: buyerAuth.id });
    assert.equal(reopened.id, first.id);
    assert.equal(reopened.peerId, buyerAuth.id);
    await assert.rejects(buyer.openConversation({ dishId, peerId: outsiderAuth.id }), codeIs('forbidden'));
  });

  let booking;
  let reserved;
  await check('The actual booking RPC creates a separate thread shared by both participants', async () => {
    booking = await bookings.createBooking(await bookings.prepareBooking({ dishId, portions: 1 }));
    reserved = await buyer.openConversation({ bookingId: booking.id });
    assert.notEqual(reserved.id, general.id);
    assert.equal(reserved.href, '/messages?bookingId=' + booking.id);
    assert.equal((await seller.openConversation({ bookingId: booking.id })).id, reserved.id);
    await assert.rejects(outsider.openConversation({ bookingId: booking.id }), codeIs('forbidden'));
  });

  await check('Both participants see the exact two threads; an outsider sees no history or counts', async () => {
    const ids = [general.id, reserved.id].sort();
    assert.deepEqual((await buyer.listConversations()).map(row => row.id).sort(), ids);
    assert.deepEqual((await seller.listConversations()).map(row => row.id).sort(), ids);
    assert.equal((await buyer.getConversation(general.id)).sellerId, sellerAuth.id);
    assert.deepEqual(await outsider.listConversations(), []);
    assert.equal(await outsider.getConversation(general.id), null);
    assert.deepEqual(await outsider.listMessages(general.id), []);
    assert.equal(await outsider.unreadMessageCount(general.id), 0);
    await assert.rejects(outsider.markMessagesRead(general.id), codeIs('forbidden'));
  });

  const request = await buyer.prepareMessage(general.id, '  Is the soup available?  ');
  await check('Losing a successful HTTP send response is an uncertain network outcome', async () => {
    buyerAuth.discardNextSend();
    await assert.rejects(buyer.sendMessage(request), error => codeIs('network_error')(error) && error.outcomeUnknown);
    const persisted = await seller.listMessages(general.id);
    assert.equal(persisted.length, 1);
    assert.equal(persisted[0].requestId, request.requestId);
    assert.equal(persisted[0].text, 'Is the soup available?');
  });

  let sent;
  await check('Real parallel retries with the same UUID return the original message and create one notice', async () => {
    const [first, second] = await Promise.all([buyer.sendMessage(request), buyer.sendMessage(request)]);
    sent = first;
    assert.equal(second.id, first.id);
    assert.equal(first.fromUserId, buyerAuth.id);
    assert.equal(first.toUserId, sellerAuth.id);
    assert.equal(first.fromName, 'Temporary buyer');
    assert.equal(first.isRead, false);
    assert.equal((await seller.listMessages(general.id)).length, 1);
    assert.equal((await sellerNotices.listNotifications()).filter(row => row.messageId === first.id).length, 1);
  });

  await check('Changing the prepared text conflicts; a different account cannot replay it or read the message', async () => {
    await assert.rejects(buyer.sendMessage({ ...request, body: 'Another question' }), codeIs('idempotency_conflict'));
    await assert.rejects(seller.sendMessage(request), codeIs('account_changed'));
    await assert.rejects(outsider.sendMessage(await outsider.prepareMessage(general.id, 'Forbidden')), codeIs('forbidden'));
    assert.equal(await outsider.getMessage(sent.id), null);
  });

  await check('Historical NULL is preserved and excluded from the unread count until explicitly marked', async () => {
    assert.match(general.id, /^conv-[a-f0-9-]{36}$/);
    sql("insert into public.messages (id, conversation_id, sender_id, recipient_id, sender_name, recipient_name, body, is_read) values ('"
      + historicalId + "', '" + general.id + "', '" + buyerAuth.id + "', '" + sellerAuth.id + "', "
      + "'Old buyer', 'Old seller', 'Historical message', null);");
    assert.equal((await seller.getMessage(historicalId)).isRead, null);
    assert.equal((await seller.getMessage(historicalId)).readAt, null);
    assert.equal(await seller.unreadMessageCount(general.id), 1);
    assert.equal(await buyer.markMessagesRead(general.id), 0);
    assert.equal(await seller.markMessagesRead(general.id), 2);
    assert.equal(await seller.markMessagesRead(general.id), 0);
    assert.equal(await seller.unreadMessageCount(), 0);
    const marked = await buyer.getMessage(historicalId);
    assert.equal(marked.isRead, true);
    assert.ok(Number.isFinite(Date.parse(marked.readAt)));
    assert.ok(!(await sellerNotices.listNotifications()).some(row => row.messageId === historicalId));
  });

  await check('General, booking-thread and booking-event notices target the existing routes and correct parties', async () => {
    const reply = await seller.sendMessage(await seller.prepareMessage(reserved.id, 'Ready for pickup'));
    const buyerRows = await buyerNotices.listNotifications();
    const sellerRows = await sellerNotices.listNotifications();
    assert.equal(buyerRows.find(row => row.messageId === reply.id).href, reserved.href);
    assert.equal(sellerRows.find(row => row.messageId === sent.id).href, '/messages?dish=' + dishId + '&peer=' + buyerAuth.id);
    const buyerBooking = buyerRows.find(row => row.kind === 'booking_created');
    assert.equal(buyerBooking.href, '/my-bookings?bookingId=' + booking.id);
    assert.equal(buyerBooking.bookingReference, booking.reference);
    assert.equal(sellerRows.find(row => row.kind === 'booking_created').href, '/orders?bookingId=' + booking.id);
    assert.deepEqual(await outsiderNotices.listNotifications(), []);
  });

  await check('Only the recipient can mark one or all of their notices', async () => {
    const sellerNotice = (await sellerNotices.listNotifications()).find(row => row.messageId === sent.id);
    assert.equal(await buyerNotices.markRead(sellerNotice.id), 0);
    assert.equal(await outsiderNotices.markRead(sellerNotice.id), 0);
    assert.equal(await sellerNotices.unreadCount(), 2);
    assert.equal(await sellerNotices.markRead(sellerNotice.id), 1);
    assert.equal(await sellerNotices.markRead(sellerNotice.id), 0);
    assert.equal(await sellerNotices.markAllRead(), 1);
    assert.equal(await sellerNotices.unreadCount(), 0);
    assert.equal(await buyerNotices.unreadCount(), 2);
    const read = (await sellerNotices.listNotifications()).find(row => row.id === sellerNotice.id);
    assert.equal(read.isRead, true);
    assert.ok(Number.isFinite(Date.parse(read.readAt)));
  });

  await check('Server alone creates a single expiration warning for the cook', async () => {
    await assert.rejects(buyerNotices.refreshExpirationNotifications(), codeIs('forbidden'));
    assert.equal(await sellerNotices.refreshExpirationNotifications(), 1);
    assert.equal(await sellerNotices.refreshExpirationNotifications(), 0);
    const expiry = (await sellerNotices.listNotifications()).filter(row => row.kind === 'dish_expiring');
    assert.equal(expiry.length, 1);
    assert.equal(expiry[0].href, '/my-dishes/' + dishId + '/edit');
  });

  await check('Archiving preserves booking and message links to authorized history', async () => {
    await bookings.cancelBooking(booking.id);
    const dishes = createSupabaseDishService(() => sellerAuth.client);
    await dishes.archive(dishId);
    assert.equal((await seller.openConversation({ bookingId: booking.id })).id, reserved.id);
    assert.equal((await buyer.openConversation(listing)).id, general.id);
    await assert.rejects(outsider.openConversation(listing), codeIs('forbidden'));
    const cancelled = (await sellerNotices.listNotifications()).find(row => row.kind === 'booking_cancelled');
    assert.equal(cancelled.href, '/orders?bookingId=' + booking.id);
    assert.equal((await sellerNotices.listNotifications()).find(row => row.messageId === sent.id).href,
      '/messages?dish=' + dishId + '&peer=' + buyerAuth.id);
  });

  await check('Guest calls fail and signed-out service instances return no cached records', async () => {
    await assert.rejects(createSupabaseMessageService(() => guest).listConversations(), codeIs('unauthenticated'));
    await assert.rejects(createSupabaseNotificationService(() => guest).unreadCount(), codeIs('unauthenticated'));
    const { error } = await buyerAuth.client.auth.signOut();
    assert.ifError(error);
    await assert.rejects(buyer.listMessages(general.id), codeIs('unauthenticated'));
    await assert.rejects(buyerNotices.listNotifications(), codeIs('unauthenticated'));
  });
} finally {
  try {
    sql('begin; ' + deleteMessagingFixtures(fixtureDishes)
      + ' delete from public.bookings where dish_id in (' + fixtureDishes + ');'
      + ' delete from public.dishes where id in (' + fixtureDishes + ');'
      + ' delete from auth.users where id in (' + fixtureUsers + '); commit;');
    assert.equal(sql('select count(*) from auth.users where id in (' + fixtureUsers + ');'), '0');
    assert.equal(sql("select count(*) from public.dishes where id = '" + dishId + "';"), '0');
    assert.equal(sql("select count(*) from public.messages where id = '" + historicalId + "';"), '0');
  } finally {
    await vite.close();
  }
}

console.log(checks + ' communication service checks passed. Temporary users and records removed.');
