// Run with Node 22+ and Chrome. Every Auth and PostgREST response comes from loopback fixtures.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { createServer } from 'vite';
import react from '@vitejs/plugin-react';

const chrome = process.env.FOOD_SHARING_CHROME ?? (process.platform === 'win32'
  ? 'C:/Program Files/Google/Chrome/Application/chrome.exe' : 'google-chrome');
const password = 'synthetic-passphrase';
const timestamp = Math.floor(Date.now() / 1000);
const identities = new Map(['buyer', 'cook', 'moderator', 'buyer-alt', 'cook-alt'].map((role, index) => {
  const id = `00000000-0000-4000-8000-00000000000${index + 1}`;
  const user = { id, email: `${role}@example.test`, role: 'authenticated', aud: 'authenticated', user_metadata: { role: 'moderator' } };
  const payload = { sub: id, iat: timestamp, exp: timestamp + 3600, role: 'authenticated' };
  const jwtPart = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const session = { user, access_token: `${jwtPart({ alg: 'HS256' })}.${jwtPart(payload)}.fixture`,
    refresh_token: `synthetic-refresh-${role}`, expires_in: 3600, expires_at: payload.exp, token_type: 'bearer' };
  return [role, { role: role.replace(/-alt$/, ''), user, session }];
}));

let failLogout = false;
let requireConfirmation = true;
let loginRequests = 0;
const heldProfiles = new Map();
const profileWrites = [];
let failPrivateProfile = false;
let heldProfileWrite;
const publicProfiles = new Map([...identities].map(([role]) => [role, {
  first_name: role, last_name: null, display_name: `Profile ${role}`, avatar_url: null,
}]));
const privateProfiles = new Map([...identities].map(([role]) => [role, {
  bio: `Private profile ${role}`, address: null, latitude: null, longitude: null, location_source: null, location_accuracy: null,
}]));
let expectedRedirect;
let catalogRows = [];
let heldCatalog;
let heldDishPhoto;
const mapPhotoReads = [];
const catalogOffsets = [];
const photoPng = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkS0AAAAASUVORK5CYII=', 'base64');
const cookId = identities.get('cook').user.id;
const cookRows = new Map();
const cookObjects = new Set();
const cookWrites = [];
let failCookPhotoConfirmation = false;
let loseCookCreateResponse = false;
let sequenceCook = 0;
let profileActivityFixture;
let heldProfileActivity;
let heldReviewPage;
let failReviewOffset;
const profileReviewReads = [];
let reviewFeed;
let loseReviewReply = false;
let heldReviewLookup;
const reviewWrites = [];
const publicReviewOffsets = [];
const bookingRows = new Map();
const bookingWrites = [];
const bookingOffsets = [];
let loseBookingReply = false;
let heldBookingRead;
let heldBookingWrite;
const chatRows = new Map();
const chatMessages = [];
const chatSends = [];
const openedChats = [];
let loseChatReply = false;
let heldChatHistory;
const noticeRows = [];
const noticeMarks = [];
const expirationRefreshes = [];
let failNoticeRead = false;
let loseNoticeMarkReply = false;
let heldNoticeRead;
const moderationRows = new Map();
const moderationJournal = [];
const moderationWrites = [];
const moderationOffsets = [];
let loseModerationReply = false;
let heldModerationRead;

function makeBookingRow(id, dish, buyer, properties = {}) {
  const now = new Date().toISOString();
  return { id, reference: `FS-${id}`, request_id: null, dish_id: dish.id, buyer_id: buyer.user.id, seller_id: dish.owner_id,
    dish_title: dish.title, buyer_name: buyer.user.email.split('@')[0], seller_name: 'Публічний Кухар',
    cover_photo_id: dish.dish_photos[0]?.id ?? null, pickup_address: dish.pickup_address, location: dish.location,
    portions: 1, unit_price: dish.price, total_price: dish.price, is_free: dish.is_free, status: 'active',
    pickup_at: null, dish_expires_at: dish.expires_at, seller_comment: null, created_at: now, updated_at: now,
    received_at: null, handed_off_at: null, cancelled_at: null, ...properties };
}

function profileCount(request, response, count) {
  assert.match(request.headers.prefer ?? '', /count=exact/);
  response.writeHead(count === undefined ? 403 : 200, count === undefined ? {} : { 'Content-Range': `*/${count}` });
  response.end();
}
function dishRow(id, title, properties = {}) {
  return {
    id, title, public_code: 'FS-D-000101', owner_id: cookId, description: 'Синтетичне оголошення',
    category: 'Супи', ingredients: ['Картопля'], allergens: [], portions_available: 3, price: 42, is_free: false,
    location: 'Харків, Сумська', pickup_address: { street: 'Сумська', locality: 'Харків' }, latitude: null, longitude: null,
    expires_at: new Date(Date.now() + 48 * 3600 * 1000).toISOString(),
    created_at: '2026-11-28T12:00:00Z', updated_at: '2026-11-28T12:00:00Z',
    status: 'published', deleted_at: null, moderation_reason: null, dish_photos: [], ...properties,
  };
}
const isCatalogDish = row => row.status === 'published' && !row.deleted_at
  && row.portions_available > 0 && Date.parse(row.expires_at) > Date.now();
const moderationVisible = row => !row.deleted_at && row.status !== 'draft';
const app = await createServer({
  configFile: false,
  envFile: false,
  plugins: [react(), {
    name: 'auth-loopback-fixtures',
    configureServer(server) { server.middlewares.use(simulateAuth); },
    transformIndexHtml() {
      return [{ tag: 'script', injectTo: 'head-prepend', children: `(() => {
        const get = Storage.prototype.getItem;
        window.localModerationReads = [];
        Storage.prototype.getItem = function(key) {
          if (['food_sharing_moderation_v1', 'food_sharing_dishes_v1', 'food_sharing_current_user',
            'food_sharing_registered_users_v1', 'food_sharing_messages_v1', 'food_sharing_bookings_v1',
            'food_sharing_notifications_v1', 'food_sharing_reviews_v1'].includes(key)) {
            window.localModerationReads.push(key);
          }
          return get.call(this, key);
        };
      })()` }];
    },
  }],
  define: {
    'import.meta.env.VITE_DATA_MODE': JSON.stringify('supabase'),
    'import.meta.env.VITE_SUPABASE_URL': 'window.location.origin',
    'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify('sb_publishable_loopback_fixture'),
  },
  server: { host: '127.0.0.1', port: 0, hmr: false },
});

function json(response, data, status = 200) {
  response.writeHead(status, { 'Content-Type': 'application/json' });
  response.end(status === 204 ? undefined : JSON.stringify(data));
}

async function readJson(request) {
  let raw = '';
  for await (const chunk of request) raw += chunk;
  return JSON.parse(raw);
}

async function simulateAuth(request, response, next) {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (!/^\/(?:auth|rest|storage)\/v1\//.test(url.pathname)) return next();
  try {
    if (url.pathname === '/rest/v1/catalog_dishes') {
      assert.equal(request.method, 'GET');
      const id = url.searchParams.get('id');
      const rows = catalogRows.filter(isCatalogDish);
      if (id) return json(response, rows.filter(row => id === `eq.${row.id}`));
      const offset = Number(url.searchParams.get('offset') ?? '0');
      const limit = Number(url.searchParams.get('limit') ?? '100');
      catalogOffsets.push(offset);
      const hold = heldCatalog;
      if (hold) {
        heldCatalog = undefined;
        hold.requested = true;
        await hold.promise;
      }
      if (!response.destroyed) return json(response, rows.slice(offset, offset + limit));
      return;
    }
    if (url.pathname === '/rest/v1/rpc/get_seller_ratings') {
      const { p_seller_ids: ids } = await readJson(request);
      assert.deepEqual(ids, [cookId]);
      if (reviewFeed) {
        const visible = reviewFeed.filter(row => !row.hidden_at && row.seller_id === cookId);
        return json(response, [{ seller_id: cookId, seller_display_name: 'Публічний Кухар',
          rating: visible.length ? visible.reduce((sum, row) => sum + row.rating, 0) / visible.length : null, review_count: visible.length }]);
      }
      return json(response, [{ seller_id: cookId, seller_display_name: 'Публічний Кухар',
        ...(profileActivityFixture?.rating ?? { rating: 4.5, review_count: 2 }) }]);
    }
    if (url.pathname === '/rest/v1/dish_reviews' || url.pathname === '/rest/v1/dish_ratings') {
      const dish = catalogRows.find(row => isCatalogDish(row) && 'eq.' + row.id === url.searchParams.get('dish_id'));
      if (!dish) return json(response, []);
      const rows = (reviewFeed ?? []).filter(row => row.dish_id === dish.id && !row.hidden_at)
        .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '') || a.id.localeCompare(b.id));
      if (url.pathname.endsWith('dish_ratings')) return json(response, [{
        dish_id: dish.id, review_count: rows.length,
        rating: rows.length ? rows.reduce((sum, row) => sum + row.rating, 0) / rows.length : null,
      }]);
      assert.equal(url.searchParams.get('order'), 'created_at.desc.nullslast,id.asc');
      const offset = Number(url.searchParams.get('offset'));
      publicReviewOffsets.push([dish.id, offset]);
      return json(response, rows.slice(offset, offset + Number(url.searchParams.get('limit')))
        .map(({ buyer_id, seller_id, booking_id, hidden_at, ...publicRow }) => publicRow));
    }
    const mapPhoto = /^\/storage\/v1\/object\/dish-photos\/fixture\/(map-cover|map-replacement|map-denied)\.png$/.exec(url.pathname)?.[1];
    if (mapPhoto) {
      assert.equal(request.method, 'GET');
      const role = [...identities.values()].find(entry => request.headers.authorization === `Bearer ${entry.session.access_token}`)?.role;
      mapPhotoReads.push({ photo: mapPhoto, role: role ?? 'guest' });
      if (mapPhoto === 'map-denied') return json(response, { message: 'Fixture photo unavailable' }, 403);
      response.writeHead(200, { 'Content-Type': 'image/png' });
      return response.end(photoPng);
    }
    if (url.pathname === '/storage/v1/object/dish-photos/fixture/first.png') {
      assert.equal(request.method, 'GET');
      const hold = heldDishPhoto;
      if (hold) {
        heldDishPhoto = undefined;
        hold.requested = true;
        await hold.promise;
      }
      if (response.destroyed) return;
      response.writeHead(200, { 'Content-Type': 'image/png' });
      return response.end(photoPng);
    }
    if (url.pathname === '/storage/v1/object/dish-photos/fixture/denied.png') {
      return json(response, { message: 'Fixture photo unavailable' }, 403);
    }
    if (url.pathname === '/auth/v1/token' || url.pathname === '/auth/v1/signup') {
      const data = await readJson(request);
      const identity = [...identities.values()].find(entry => entry.user.email === data.email || entry.session.refresh_token === data.refresh_token);
      if (url.pathname.endsWith('/signup')) {
        assert.equal(url.searchParams.get('redirect_to'), expectedRedirect);
        assert.equal(data.data.role, 'buyer');
        assert.equal(data.password, password);
        return json(response, requireConfirmation ? identity.user : identity.session);
      }
      if (url.searchParams.get('grant_type') === 'password') loginRequests += 1;
      return identity && (data.password === password || data.refresh_token)
        ? json(response, identity.session) : json(response, { code: 'invalid_credentials', msg: 'Fixture rejection' }, 400);
    }

    const identity = [...identities.values()].find(entry => request.headers.authorization === `Bearer ${entry.session.access_token}`);
    if (!identity) return json(response, { code: 'session_not_found', msg: 'Fixture session missing' }, 401);
    const { user, role } = identity;
    const isParty = thread => thread && [thread.buyer_id, thread.seller_id].includes(user.id);
    const chatHistory = id => chatMessages.filter(row => row.conversation_id === id)
      .sort((a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id));
    switch (url.pathname) {
      case '/rest/v1/notifications': {
        assert.equal(request.method, 'GET');
        assert.equal(url.searchParams.get('recipient_id'), 'eq.' + user.id);
        const kind = url.searchParams.get('kind')?.slice(4, -1).split(',');
        const unread = url.searchParams.get('is_read') === 'eq.false';
        let rows = noticeRows.filter(row => row.recipient_id === user.id
          && (!kind || kind.includes(row.kind)) && (!unread || !row.is_read));
        if (url.searchParams.get('select') === 'id') return json(response, rows.slice(0, 1).map(({ id }) => ({ id })));
        assert.equal(url.searchParams.get('order'), 'created_at.desc,id.asc');
        const created = url.searchParams.get('created_at');
        const after = url.searchParams.get('id');
        if (created?.startsWith('eq.')) rows = rows.filter(row => row.created_at === created.slice(3));
        if (created?.startsWith('lt.')) rows = rows.filter(row => row.created_at < created.slice(3));
        if (after?.startsWith('gt.')) rows = rows.filter(row => row.id > after.slice(3));
        rows.sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
        if (failNoticeRead) { failNoticeRead = false; return json(response, { message: 'Fixture read failure' }, 502); }
        if (heldNoticeRead && !heldNoticeRead.requested) {
          heldNoticeRead.requested = true;
          await heldNoticeRead.promise;
        }
        if (!response.destroyed) return json(response, rows.slice(0, Number(url.searchParams.get('limit'))));
        return;
      }
      case '/rest/v1/rpc/unread_notification_count':
        return json(response, noticeRows.filter(row => row.recipient_id === user.id && !row.is_read).length);
      case '/rest/v1/rpc/mark_notifications_read': {
        const input = await readJson(request);
        noticeMarks.push([user.id, input]);
        const rows = noticeRows.filter(row => row.recipient_id === user.id && !row.is_read
          && (input.p_notification_id === undefined || input.p_notification_id === row.id));
        for (const row of rows) { row.is_read = true; row.read_at = new Date().toISOString(); }
        if (loseNoticeMarkReply) {
          loseNoticeMarkReply = false;
          return json(response, { message: 'Response lost after marking' }, 502);
        }
        return json(response, rows.length);
      }
      case '/rest/v1/rpc/refresh_expiration_notifications':
        assert.equal(role, 'cook');
        expirationRefreshes.push(user.id);
        return json(response, 0);
      case '/rest/v1/conversations': {
        assert.equal(request.method, 'GET');
        assert.equal(url.searchParams.get('last.limit'), '1');
        const id = url.searchParams.get('id');
        const bookingId = url.searchParams.get('booking_id');
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number(url.searchParams.get('limit') ?? 100);
        const rows = [...chatRows.values()].filter(thread => isParty(thread) && (!id || id === `eq.${thread.id}`)
          && (!bookingId || bookingId === `eq.${thread.booking_id}`))
          .sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id)).slice(offset, offset + limit);
        return json(response, rows.map(row => ({ ...row, booking: bookingRows.get(row.booking_id) ?? null,
          dish: catalogRows.find(dish => dish.id === row.dish_id && (isCatalogDish(dish) || dish.owner_id === user.id)) ?? null,
          last: chatHistory(row.id).slice(0, 1) })));
      }
      case '/rest/v1/messages': {
        assert.equal(request.method, 'GET');
        const id = url.searchParams.get('conversation_id')?.slice(3);
        if (!isParty(chatRows.get(id))) return json(response, []);
        const created = url.searchParams.get('created_at');
        const beforeId = url.searchParams.get('id');
        let rows = chatHistory(id);
        if (created?.startsWith('eq.')) rows = rows.filter(row => row.created_at === created.slice(3));
        if (created?.startsWith('lt.')) rows = rows.filter(row => row.created_at < created.slice(3));
        if (beforeId?.startsWith('lt.')) rows = rows.filter(row => row.id < beforeId.slice(3));
        const offset = Number(url.searchParams.get('offset') ?? 0);
        const limit = Number(url.searchParams.get('limit'));
        assert.equal(url.searchParams.get('order'), 'created_at.desc,id.desc');
        const hold = heldChatHistory;
        if (hold && !hold.requested) { hold.requested = true; await hold.promise; }
        if (!response.destroyed) return json(response, rows.slice(offset, offset + limit));
        return;
      }
      case '/rest/v1/rpc/open_conversation': {
        const input = await readJson(request);
        openedChats.push(input);
        const { p_dish_id: dishId, p_peer_id: peerId } = input;
        const existing = [...chatRows.values()].find(row => row.dish_id === dishId && row.booking_id === null
          && isParty(row) && [row.buyer_id, row.seller_id].includes(peerId));
        if (existing) return json(response, existing);
        const dish = catalogRows.find(row => row.id === dishId && isCatalogDish(row));
        if (role !== 'buyer' || dish?.owner_id !== peerId) return json(response, { code: '42501', message: 'Conversation is unavailable' }, 403);
        const now = new Date().toISOString();
        const row = { id: 'synthetic-general-chat', dish_id: dishId, booking_id: null, buyer_id: user.id,
          seller_id: peerId, created_at: now, updated_at: now };
        chatRows.set(row.id, row);
        return json(response, row);
      }
      case '/rest/v1/rpc/send_message': {
        const input = await readJson(request);
        const { p_conversation_id: id, p_body: body, p_request_id: requestId } = input;
        const thread = chatRows.get(id);
        if (!isParty(thread)) return json(response, { code: '42501', message: 'Conversation is unavailable' }, 403);
        assert.deepEqual(Object.keys(input).sort(), ['p_body', 'p_conversation_id', 'p_request_id']);
        assert.match(requestId, /^[a-f0-9-]{36}$/);
        chatSends.push(input);
        const existing = chatMessages.find(row => row.sender_id === user.id && row.request_id === requestId);
        if (existing) {
          assert.equal(existing.body, body);
          assert.equal(existing.conversation_id, id);
          return json(response, existing);
        }
        const date = new Date().toISOString();
        const row = { id: `synthetic-${requestId}`, conversation_id: id, sender_id: user.id,
          recipient_id: user.id === thread.buyer_id ? thread.seller_id : thread.buyer_id,
          sender_name: 'Учасник діалогу', recipient_name: 'Співрозмовник', body, request_id: requestId,
          created_at: date, updated_at: date, is_read: false, read_at: null };
        chatMessages.push(row);
        thread.updated_at = date;
        if (loseChatReply) { loseChatReply = false; return json(response, { message: 'Response lost after send' }, 502); }
        return json(response, row);
      }
      case '/rest/v1/rpc/unread_message_count': {
        const { p_conversation_id: id } = await readJson(request);
        return json(response, chatMessages.filter(row => row.conversation_id === id && row.recipient_id === user.id && row.is_read === false).length);
      }
      case '/rest/v1/rpc/mark_messages_read': {
        const { p_conversation_id: id } = await readJson(request);
        if (!isParty(chatRows.get(id))) return json(response, { code: '42501', message: 'Conversation is unavailable' }, 403);
        const unread = chatMessages.filter(row => row.conversation_id === id && row.recipient_id === user.id && row.is_read !== true);
        for (const row of unread) { row.is_read = true; row.read_at = new Date().toISOString(); }
        return json(response, unread.length);
      }
      case '/rest/v1/bookings': {
        const party = role === 'cook' ? 'seller_id' : 'buyer_id';
        assert.notEqual(role, 'moderator');
        if (request.method === 'GET') {
          const id = url.searchParams.get('id');
          const rows = [...bookingRows.values()].filter(row => row[party] === user.id);
          if (id) return json(response, rows.filter(row => `eq.${row.id}` === id));
          assert.equal(url.searchParams.get(party), `eq.${user.id}`);
          assert.equal(url.searchParams.get('order'), 'created_at.desc.nullslast,id.asc');
          const offset = Number(url.searchParams.get('offset'));
          const limit = Number(url.searchParams.get('limit'));
          assert.equal(limit, 100);
          bookingOffsets.push({ account: user.id, offset });
          const hold = heldBookingRead;
          if (hold && hold.account === user.id && !hold.requested) {
            hold.requested = true;
            await hold.promise;
          }
          if (!response.destroyed) return json(response, rows.slice(offset, offset + limit));
          return;
        }
        assert.equal(request.method, 'HEAD');
        assert.equal(url.searchParams.get(party), `eq.${user.id}`);
        const filter = url.searchParams.get('status') ?? 'all';
        const hold = heldProfileActivity;
        if (role === 'buyer' && filter === 'all' && hold && !hold.requested) {
          hold.requested = true;
          await hold.promise;
        }
        if (!response.destroyed) profileCount(request, response,
          profileActivityFixture ? profileActivityFixture[role][filter] : 0);
        return;
      }
      case '/rest/v1/rpc/create_booking': {
        assert.equal(role, 'buyer');
        const input = await readJson(request);
        assert.deepEqual(Object.keys(input).sort(), ['p_comment', 'p_dish_id', 'p_pickup_at', 'p_portions', 'p_request_id']);
        assert.match(input.p_request_id, /^[a-f0-9-]{36}$/);
        assert.ok(Date.parse(input.p_pickup_at) > Date.now());
        const hold = heldBookingWrite;
        if (hold && hold.account === user.id && !hold.requested) {
          hold.requested = true;
          await hold.promise;
        }
        bookingWrites.push({ user: user.id, input });
        const id = `booking-${user.id}-${input.p_request_id}`;
        const existing = bookingRows.get(id);
        if (existing) return json(response, existing);
        const dish = catalogRows.find(row => row.id === input.p_dish_id && !row.deleted_at && row.status === 'published');
        if (!dish) return json(response, { code: '23514', message: 'Dish is unavailable for booking' }, 400);
        if (dish.portions_available < input.p_portions) return json(response, { code: '23514', message: 'Not enough portions are available' }, 400);
        dish.portions_available -= input.p_portions;
        const row = makeBookingRow(id, dish, identity, {
          request_id: input.p_request_id, portions: input.p_portions, total_price: Number((dish.price * input.p_portions).toFixed(2)),
          pickup_at: input.p_pickup_at, seller_comment: input.p_comment,
        });
        bookingRows.set(row.id, row);
        if (loseBookingReply) {
          loseBookingReply = false;
          // A gateway loses the RPC response after commit. A TCP reset can be replayed by Chrome itself.
          return json(response, { message: 'Synthetic upstream response loss after commit' }, 502);
        }
        return json(response, row);
      }
      case '/rest/v1/rpc/cancel_booking':
      case '/rest/v1/rpc/mark_booking_received': {
        const cancel = url.pathname.endsWith('cancel_booking');
        assert.equal(role, cancel ? 'buyer' : 'cook');
        const input = await readJson(request);
        assert.deepEqual(Object.keys(input), ['p_booking_id']);
        const row = bookingRows.get(input.p_booking_id);
        assert.equal(row?.[cancel ? 'buyer_id' : 'seller_id'], user.id);
        const status = cancel ? 'cancelled' : 'received';
        if (row.status === status) return json(response, row);
        if (row.status !== 'active') return json(response, { code: '23514', message: 'A completed or cancelled booking cannot change status' }, 400);
        const dish = catalogRows.find(dish => dish.id === row.dish_id);
        if (!cancel && Date.now() >= Math.min(Date.parse(dish.expires_at), Date.parse(row.dish_expires_at))) {
          return json(response, { code: '23514', message: 'Receipt cannot be first recorded after the verified expiration deadline or without one' }, 400);
        }
        if (cancel) dish.portions_available += row.portions;
        row.status = status;
        row[cancel ? 'cancelled_at' : 'received_at'] = new Date().toISOString();
        return json(response, row);
      }
      case '/rest/v1/dish_photos': {
        assert.equal(request.method, 'GET');
        const dish = catalogRows.find(row => `eq.${row.id}` === url.searchParams.get('dish_id') && !row.deleted_at
          && (isCatalogDish(row) || (role === 'cook' && row.owner_id === user.id)));
        return json(response, dish?.dish_photos.filter(photo => `eq.${photo.id}` === url.searchParams.get('id')) ?? []);
      }
      case '/rest/v1/reviews': {
        assert.notEqual(role, 'moderator');
        const party = role === 'cook' ? 'seller_id' : 'buyer_id';
        assert.equal(url.searchParams.get(party), `eq.${user.id}`);
        if (request.method === 'HEAD') {
          assert.equal(role, 'buyer');
          return profileCount(request, response, reviewFeed ? reviewFeed.filter(row => row.buyer_id === user.id).length : profileActivityFixture?.written ?? 0);
        }
        assert.equal(request.method, 'GET');
        const booking = url.searchParams.get('booking_id');
        if (booking) {
          const row = reviewFeed?.find(row => row.buyer_id === user.id && 'eq.' + row.booking_id === booking);
          if (heldReviewLookup && !heldReviewLookup.requested) {
            heldReviewLookup.requested = true;
            await heldReviewLookup.promise;
          }
          if (!response.destroyed) return json(response, row ? [row] : []);
          return;
        }
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        assert.ok(limit === 100 || limit === (offset === 0 ? 7 : 51));
        assert.equal(url.searchParams.get('order'), 'created_at.desc.nullslast,id.asc');
        if (role === 'cook') assert.equal(url.searchParams.get('hidden_at'), 'is.null');
        if (profileActivityFixture) profileReviewReads.push({ role, offset });
        let rows = reviewFeed ? reviewFeed.filter(row => row[party] === user.id)
          .sort((a, b) => (b.created_at ?? '').localeCompare(a.created_at ?? '') || a.id.localeCompare(b.id))
          : profileActivityFixture?.reviews[role] ?? [];
        if (role === 'cook') rows = rows.filter(review => !review.hidden_at);
        const page = rows.slice(offset, offset + limit);
        if (role === 'buyer' && offset === failReviewOffset) {
          failReviewOffset = undefined;
          return json(response, { message: 'Synthetic review page failure' }, 403);
        }
        const hold = heldReviewPage;
        if (role === 'buyer' && offset > 0 && hold && !hold.requested) {
          hold.requested = true;
          await hold.promise;
        }
        if (!response.destroyed) return json(response, page);
        return;
      }
      case '/rest/v1/rpc/create_review': {
        const input = await readJson(request);
        const booking = bookingRows.get(input.p_booking_id);
        if (role !== 'buyer' || booking?.buyer_id !== user.id) return json(response, { code: '42501', message: 'Booking is unavailable for review' }, 403);
        if (booking.status !== 'received') return json(response, { code: '23514', message: 'Only received bookings can be reviewed' }, 400);
        assert.deepEqual(Object.keys(input).sort(), ['p_body', 'p_booking_id', 'p_freshness', 'p_quality']);
        reviewWrites.push(input);
        const existing = reviewFeed.find(row => row.booking_id === booking.id);
        if (existing) return existing.quality === input.p_quality && existing.freshness === input.p_freshness && existing.body === input.p_body
          ? json(response, existing) : json(response, { code: '23505', message: 'This booking already has a different review' }, 409);
        const row = { id: 'synthetic-new-review', booking_id: booking.id, dish_id: booking.dish_id, buyer_id: booking.buyer_id,
          seller_id: booking.seller_id, buyer_name: 'Публічний покупець', body: input.p_body, quality: input.p_quality,
          freshness: input.p_freshness, rating: (input.p_quality + input.p_freshness) / 2,
          created_at: new Date().toISOString(), updated_at: new Date().toISOString(), hidden_at: null };
        reviewFeed.push(row);
        noticeRows.push({ id: 'notice-synthetic-new-review', recipient_id: row.seller_id, kind: 'review',
          title: 'Новий відгук', body: 'Публічний покупець оцінив страву.', event_key: 'review:' + row.id,
          dish_id: row.dish_id, booking_id: booking.id, dish_title: booking.dish_title, booking_reference: booking.reference,
          conversation_id: null, message_id: null, conversation: null, created_at: row.created_at, updated_at: row.updated_at,
          is_read: false, read_at: null, booking, dish: catalogRows.find(dish => dish.id === row.dish_id) ?? null });
        if (loseReviewReply) { loseReviewReply = false; return json(response, { message: 'Fixture response lost after saving' }, 502); }
        return json(response, row);
      }
      case '/rest/v1/moderation_decisions': {
        assert.equal(role, 'moderator');
        if (request.method === 'GET') {
          const dishId = url.searchParams.get('dish_id');
          const offset = Number(url.searchParams.get('offset'));
          const limit = Number(url.searchParams.get('limit'));
          assert.equal(limit, 100);
          assert.equal(url.searchParams.get('order'), 'decided_at.desc,id.asc');
          return json(response, moderationJournal.filter(row => !dishId || `eq.${row.dish_id}` === dishId).slice(offset, offset + limit));
        }
        assert.equal(request.method, 'HEAD');
        assert.equal(url.searchParams.get('moderator_id'), `eq.${user.id}`);
        const decision = url.searchParams.get('decision') ?? 'all';
        return profileCount(request, response, profileActivityFixture?.decisions[decision] ?? 0);
      }
      case '/rest/v1/dishes': {
        if (request.method === 'HEAD') {
          assert.equal(url.searchParams.get('deleted_at'), 'is.null');
          if (role === 'moderator') {
            assert.equal(url.searchParams.get('status'), 'eq.pending');
            return profileCount(request, response, profileActivityFixture?.pending ?? 0);
          }
          assert.equal(role, 'cook');
          assert.equal(url.searchParams.get('owner_id'), `eq.${user.id}`);
          return profileCount(request, response, profileActivityFixture?.dishes ?? 0);
        }
        if (role === 'moderator') {
          assert.equal(request.method, 'GET');
          const id = url.searchParams.get('id');
          const rows = [...moderationRows.values()].filter(moderationVisible).sort((a, b) => a.id.localeCompare(b.id));
          if (id) return json(response, rows.filter(row => `eq.${row.id}` === id));
          assert.equal(url.searchParams.get('status'), 'neq.draft');
          assert.equal(url.searchParams.get('deleted_at'), 'is.null');
          assert.equal(url.searchParams.get('order'), 'created_at.desc,id.asc');
          const offset = Number(url.searchParams.get('offset'));
          const limit = Number(url.searchParams.get('limit'));
          assert.equal(limit, 100);
          moderationOffsets.push(offset);
          const hold = heldModerationRead;
          if (hold && !hold.requested) {
            hold.requested = true;
            await hold.promise;
          }
          if (!response.destroyed) return json(response, rows.slice(offset, offset + limit));
          return;
        }
        assert.equal(role, 'cook');
        assert.equal(url.searchParams.get('owner_id'), `eq.${user.id}`);
        const id = url.searchParams.get('id');
        const rows = [...cookRows.values()].filter(row => row.owner_id === user.id && !row.deleted_at
          && (!id || id === `eq.${row.id}`));
        return json(response, rows.map(row => ({ ...row, dish_photos: row.dish_photos.filter(photo => !photo.removed_at) })));
      }
      case '/rest/v1/rpc/write_dish': {
        const { action, dish_id: id, details, rejection_reason: reason } = await readJson(request);
        if (action === 'approve' || action === 'reject') {
          if (role !== 'moderator') return json(response, { code: '42501', message: 'Dish operation is forbidden' }, 403);
          assert.deepEqual(Object.keys(details).sort(), ['request_id', 'submission_id']);
          assert.match(details.request_id, /^[a-f0-9-]{36}$/);
          moderationWrites.push({ action, id, details, reason });
          const row = moderationRows.get(id);
          const recorded = moderationJournal.find(entry => entry.request_id === details.request_id);
          if (recorded) {
            assert.equal(recorded.dish_id, id);
            assert.equal(recorded.submission_id, details.submission_id);
            assert.equal(recorded.decision, action === 'approve' ? 'approved' : 'rejected');
            assert.equal(recorded.reason, reason ?? null);
            return json(response, row);
          }
          if (!row || row.deleted_at || row.status !== 'pending') return json(response, { code: '42501', message: 'Dish is unavailable for this operation' }, 403);
          if (row.moderation_submission_id !== details.submission_id) return json(response, { code: '23514', message: 'Dish submission has changed' }, 400);
          if (action === 'approve' && (!row.dish_photos.some(photo => photo.uploaded_at && !photo.removed_at)
            || !row.portions_available || row.latitude === null || row.longitude === null || Date.parse(row.expires_at) <= Date.now())) {
            return json(response, { code: '23514', message: 'Dish is incomplete, expired or has unconfirmed photos' }, 400);
          }
          if (action === 'reject') assert.ok(reason.trim());
          row.status = action === 'approve' ? 'published' : 'rejected';
          row.moderation_reason = reason ?? null;
          moderationJournal.unshift({ id: `moderation-${details.request_id}`, dish_id: id, moderator_id: user.id,
            moderator_name: 'Синтетичний модератор', decision: action === 'approve' ? 'approved' : 'rejected',
            previous_status: 'pending', new_status: row.status, decided_at: new Date().toISOString(),
            reason: row.moderation_reason, ...details });
          if (loseModerationReply) {
            loseModerationReply = false;
            return json(response, { message: 'Synthetic upstream response loss after commit' }, 502);
          }
          return json(response, row);
        }
        assert.equal(role, 'cook');
        cookWrites.push({ action, details });
        if (action === 'create') {
          const row = dishRow(`cook-fixture-${++sequenceCook}`, '', { status: 'draft', ...details });
          cookRows.set(row.id, row);
          if (loseCookCreateResponse) return json(response, { message: 'Simulated lost response' }, 502);
          return json(response, row);
        }
        const row = cookRows.get(id);
        assert.equal(row?.owner_id, user.id);
        assert.equal(row.deleted_at, null);
        if (action === 'save') Object.assign(row, details, { status: 'draft', moderation_reason: null });
        else if (action === 'submit') {
          assert.equal(row.status, 'draft');
          assert.ok(row.location && row.latitude !== null && row.longitude !== null);
          assert.ok(row.dish_photos.some(photo => photo.uploaded_at && !photo.removed_at));
          row.status = 'pending';
        } else if (action === 'delete') row.deleted_at = new Date().toISOString();
        else assert.fail('Unsupported cook action');
        return json(response, row);
      }
      case '/rest/v1/rpc/write_dish_photo': {
        assert.equal(role, 'cook');
        const { action, dish_id: id, photo_id: photoId, photo_position: position } = await readJson(request);
        const row = cookRows.get(id);
        assert.equal(row?.owner_id, user.id);
        assert.equal(row.status, 'draft');
        if (action === 'add') {
          const id = `cook-photo-${++sequenceCook}`;
          assert.ok(!row.dish_photos.some(photo => !photo.removed_at && photo.position === position));
          const photo = { id, dish_id: row.id, storage_path: `${user.id}/${id}`, position,
            uploaded_at: null, created_at: row.created_at, removed_at: null };
          row.dish_photos.push(photo);
          return json(response, photo);
        }
        const photo = row.dish_photos.find(photo => photo.id === photoId && !photo.removed_at);
        assert.ok(photo);
        if (action === 'remove') photo.removed_at = new Date().toISOString();
        else {
          assert.equal(action, 'confirm');
          assert.ok(cookObjects.has(photo.storage_path));
          if (failCookPhotoConfirmation) return json(response, { message: 'Simulated failure after upload' }, 502);
          photo.uploaded_at = new Date().toISOString();
        }
        return json(response, photo);
      }
      case '/storage/v1/object/dish-photos': {
        assert.equal(role, 'cook');
        assert.equal(request.method, 'DELETE');
        const { prefixes } = await readJson(request);
        for (const path of prefixes) {
          assert.ok(path.startsWith(`${user.id}/`));
          cookObjects.delete(path);
        }
        return json(response, []);
      }
      case '/auth/v1/user': return json(response, user);
      case '/auth/v1/logout': return failLogout ? json(response, { msg: 'Fixture logout failure' }, 400) : json(response, null, 204);
      case '/rest/v1/rpc/get_my_role': return json(response, role);
      case '/rest/v1/rpc/get_profile_summary': {
        const { profile_id: sellerId } = await readJson(request);
        assert.equal(url.searchParams.get('select'), 'display_name');
        const name = sellerId === cookId ? 'Синтетичний кухар без публікацій' : 'Інший синтетичний кухар';
        return json(response, [{ display_name: name }]);
      }
      case '/storage/v1/object/dish-photos/fixture/moderation-private.png': {
        if (role !== 'moderator') return json(response, { message: 'Fixture photo unavailable' }, 403);
        response.writeHead(200, { 'Content-Type': 'image/png' });
        return response.end(photoPng);
      }
      case '/rest/v1/profiles': {
        assert.equal(url.searchParams.get('id'), `eq.${user.id}`);
        if (request.method === 'PATCH') {
          const patch = await readJson(request);
          assert.deepEqual(Object.keys(patch).sort(), ['display_name', 'first_name', 'last_name']);
          profileWrites.push({ table: 'profiles', role });
          Object.assign(publicProfiles.get(role), patch);
          return json(response, [{ id: user.id }]);
        }
        const hold = heldProfiles.get(role);
        if (hold) {
          hold.requested = true;
          await hold.promise;
        }
        return json(response, [publicProfiles.get(role)]);
      }
      case '/rest/v1/profile_private': {
        assert.equal(url.searchParams.get('user_id'), `eq.${user.id}`);
        if (request.method === 'PATCH') {
          const patch = await readJson(request);
          assert.deepEqual(Object.keys(patch).sort(), ['address', 'bio', 'latitude', 'location_accuracy', 'location_source', 'longitude']);
          profileWrites.push({ table: 'profile_private', role, latitude: patch.latitude, longitude: patch.longitude });
          if (heldProfileWrite) {
            heldProfileWrite.requested = true;
            await heldProfileWrite.promise;
          }
          if (response.destroyed) return;
          if (failPrivateProfile) return json(response, { code: 'fixture_failure', message: 'Synthetic write failure' }, 400);
          Object.assign(privateProfiles.get(role), patch);
          return json(response, [{ user_id: user.id }]);
        }
        const stored = privateProfiles.get(role);
        const encodeFloat = value => value === null ? null : Number(value.toPrecision(15));
        // Reflect the local PostgreSQL float8 JSON output without changing the stored point.
        return json(response, [{ ...stored, latitude: encodeFloat(stored.latitude), longitude: encodeFloat(stored.longitude) }]);
      }
      default: {
        const prefix = `/storage/v1/object/dish-photos/${user.id}/`;
        if (role === 'cook' && url.pathname.startsWith(prefix)) {
          const path = url.pathname.slice('/storage/v1/object/dish-photos/'.length);
          if (request.method === 'POST') {
            for await (const _chunk of request) { /* Synthetic file body is discarded. */ }
            cookObjects.add(path);
            return json(response, { Key: `dish-photos/${path}` });
          }
          if (request.method === 'GET' && cookObjects.has(path)) {
            response.writeHead(200, { 'Content-Type': 'image/png' });
            return response.end(photoPng);
          }
        }
        return json(response, { msg: 'Unexpected fixture request' }, 404);
      }
    }
  } catch {
    return json(response, { msg: 'Unexpected fixture input' }, 400);
  }
}

function holdProfile(role) {
  const deferred = Promise.withResolvers();
  const hold = { requested: false, promise: deferred.promise, release: deferred.resolve };
  heldProfiles.set(role, hold);
  return hold;
}

async function waitFor(check, label) {
  for (let attempt = 0; attempt < 150; attempt += 1) {
    if (await check()) return;
    await delay(100);
  }
  assert.fail(`Timed out: ${label}`);
}

const temp = await realpath(tmpdir());
const profile = await mkdtemp(join(temp, 'food-sharing-auth-test-'));
let browser;
let socket;
try {
  await app.listen();
  const origin = `http://127.0.0.1:${app.httpServer.address().port}`;
  expectedRedirect = `${origin}/auth/callback`;
  const ready = await fetch(origin + '/').catch(error => { throw new Error('Could not reach the fixture Vite server', { cause: error }); });
  assert.equal(ready.status, 200);
  await ready.text();
  browser = spawn(chrome, ['--headless', '--remote-debugging-port=0', `--user-data-dir=${profile}`,
    '--no-first-run', '--disable-background-networking', '--no-proxy-server',
    '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1', 'about:blank'],
  { windowsHide: true, stdio: 'ignore' });
  let launchError;
  browser.on('error', error => { launchError = error; });
  let page;
  await waitFor(async () => {
    if (launchError) throw launchError;
    try {
      const [port] = (await readFile(join(profile, 'DevToolsActivePort'), 'utf8')).split(/\r?\n/);
      const pages = await fetch(`http://127.0.0.1:${port}/json/list`).then(response => response.json());
      page = pages.find(entry => entry.type === 'page');
      return Boolean(page);
    } catch { return false; }
  }, 'isolated Chrome');
  socket = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.addEventListener('open', resolve, { once: true });
    socket.addEventListener('error', reject, { once: true });
  });
  const replies = new Map();
  let sequence = 0;
  socket.addEventListener('message', ({ data }) => {
    const event = JSON.parse(data);
    const callback = replies.get(event.id);
    if (callback) callback(event);
  });
  function cdp(method, params = {}) {
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { replies.delete(id); reject(new Error(`Chrome did not respond to ${method}`)); }, 25000);
      replies.set(id, event => {
        clearTimeout(timer);
        replies.delete(id);
        if (event.error) reject(new Error(`Chrome rejected ${method}`));
        else resolve(event.result);
      });
      socket.send(JSON.stringify({ id, method, params }));
    });
  }
  async function evaluate(expression) {
    const result = await cdp('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
    if (result.exceptionDetails) throw new Error('Browser fixture evaluation failed');
    return result.result.value;
  }
  async function navigate(path) {
    const result = await cdp('Page.navigate', { url: origin + path }).catch(error => {
      throw new Error(`${error.message} for ${path.split(/[?#]/)[0]}`);
    });
    assert.equal(result.errorText, undefined);
  }
  const visible = (value, path) => waitFor(async () => {
    try {
      return await evaluate(`Boolean(document.body?.innerText.includes(${JSON.stringify(value)})) && ${JSON.stringify(path)} === location.pathname`);
    } catch { return false; }
  }, `${path} shows ${value}`);
  const type = async (fields, count = 1) => {
    await evaluate(`(() => {
    for (const [id, value] of Object.entries(${JSON.stringify(fields)})) {
      const input = document.getElementById(id);
      const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(input), 'value').set;
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
    if (count) await waitFor(() => evaluate(`Boolean(document.querySelector('button[type=submit]:enabled'))`), 'form ready to submit');
    await evaluate(`for (let index = 0; index < ${count}; index++) document.querySelector('button[type=submit]').click()`);
  };
  const registration = { 'register-name': 'Fixture', 'register-email': 'buyer@example.test',
    'register-password': password, 'register-confirm': password };
  const signOut = () => evaluate(`document.querySelector('button[aria-label="Вийти"]').click()`);
  const click = label => evaluate(`[...document.querySelectorAll('button')].find(button => button.innerText.trim() === ${JSON.stringify(label)}).click()`);
  const localData = () => evaluate(`Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('food_sharing_') && key !== 'food_sharing_supabase_theme'))`);

  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await navigate('/orders?bookingId=existing');
  await visible('Вхід до облікового запису', '/login');
  const original = { food_sharing_bookings_v1: '[{"id":"old-booking","userId":"local-id"}]',
    food_sharing_current_user: '{"id":"local-id","name":"Local fixture"}', food_sharing_theme: '"dark"',
    food_sharing_dishes_v1: '[{"id":"local-dish","title":"Стара локальна страва"}]',
    food_sharing_messages_v1: '[{"id":"local-message"}]',
    food_sharing_notifications_v1: '[{"id":"local-notice","title":"Старе локальне сповіщення"}]',
    food_sharing_reviews_v1: '[{"id":"local-review","text":"Старий локальний відгук"}]',
    food_sharing_registered_users_v1: JSON.stringify([{ id: 'local-id', password }]) };
  await evaluate(`Object.entries(${JSON.stringify(original)}).forEach(([key,value]) => localStorage.setItem(key,value))`);
  await type({ 'login-email': 'cook@example.test', 'login-password': password }, 2);
  await visible('Заявку не знайдено', '/orders');
  assert.equal(loginRequests, 1);

  const restoring = holdProfile('cook');
  await navigate('/profile');
  await visible('Перевіряємо сесію', '/profile');
  await waitFor(() => restoring.requested, 'profile restore request');
  restoring.release();
  await visible('Private profile cook', '/profile');
  await navigate('/moderation');
  await visible('Доступ обмежено', '/moderation');

  failLogout = true;
  await signOut();
  await visible('Сервер не підтвердив відкликання сесії', '/login');
  assert.equal(await evaluate(`document.body.innerText.includes('Private profile cook')`), false);
  failLogout = false;
  await type({ 'login-email': 'cook@example.test', 'login-password': password });
  await visible('Доступ обмежено', '/moderation');
  await signOut();
  await visible('Вхід до облікового запису', '/login');

  await navigate('/register');
  await visible('Створення облікового запису', '/register');
  await type(registration);
  await visible('Перевірте електронну пошту', '/register');
  const buyer = identities.get('buyer').session;
  const fragment = new URLSearchParams({ access_token: buyer.access_token, refresh_token: buyer.refresh_token,
    expires_in: String(buyer.expires_in), token_type: buyer.token_type, type: 'signup' });
  await navigate('/auth/callback#' + fragment);
  await visible('Після підтвердження електронної пошти', '/login');
  assert.equal(await evaluate('location.hash'), '');
  assert.equal(await evaluate(`document.body.innerText.includes('Private profile buyer')`), false);
  await type({ 'login-email': 'buyer@example.test', 'login-password': password });
  await visible('Private profile buyer', '/profile');

  await click('Редагувати профіль');
  await type({ 'profile-first-name': '' });
  await visible('Вкажіть ім’я.', '/profile');
  assert.equal(profileWrites.length, 0);
  await evaluate(`(() => {
    const fetchFixture = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).startsWith('https://photon.komoot.io/reverse')) return fetchFixture(url, options);
      const query = new URL(url).searchParams;
      return Promise.resolve(new Response(JSON.stringify({ features: [{ geometry: {
        coordinates: [Number(query.get('lon')), Number(query.get('lat'))] },
        properties: { street: 'вул. Тестова', housenumber: '7', city: 'Харків' } }] })));
    };
  })()`);
  const updatedBio = 'Оновлений опис профілю';
  await type({ 'profile-first-name': ' Олена ', 'profile-last-name': ' Коваль ', 'profile-bio': updatedBio }, 0);
  await cdp('Browser.setPermission', { origin, setting: 'denied', permission: { name: 'geolocation' } });
  await click('Підтвердити адресу на мапі');
  await click('Знайти мене');
  await visible('Доступ до геолокації заборонено.', '/profile');
  await click('Вказати місце вручну');
  const point = await evaluate(`(() => {
    const map = document.querySelector('[aria-label="Мапа вибору адреси"]');
    map.scrollIntoView({ block: 'center', behavior: 'instant' });
    const bounds = map.getBoundingClientRect();
    return { x: bounds.left + bounds.width * 0.54, y: bounds.top + bounds.height * 0.43 };
  })()`);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...point });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...point });
  await waitFor(() => evaluate(`Boolean(document.querySelector('#profile-location')?.value.includes('Тестова'))`), 'reverse address for the manual point');
  await click('Підтвердити точку');
  failPrivateProfile = true;
  await click('Зберегти зміни');
  await visible('Збереження приватних даних не підтверджено', '/profile');
  assert.equal(await evaluate(`document.getElementById('profile-bio').value`), updatedBio);
  assert.equal(await evaluate(`document.body.innerText.includes('Профіль збережено.')`), false);
  assert.equal(publicProfiles.get('buyer').display_name, 'Олена Коваль');
  assert.equal(privateProfiles.get('buyer').bio, 'Private profile buyer');
  failPrivateProfile = false;
  await click('Зберегти зміни');
  await visible('Профіль збережено.', '/profile');
  assert.deepEqual(profileWrites.map(write => write.table), ['profiles', 'profile_private', 'profile_private']);
  const savedPoint = privateProfiles.get('buyer');
  assert.equal(savedPoint.latitude, profileWrites[2].latitude);
  assert.equal(savedPoint.longitude, profileWrites[2].longitude);
  assert.equal(savedPoint.location_source, 'manual');
  assert.ok([savedPoint.latitude, savedPoint.longitude].some(value => Number(value.toPrecision(15)) !== value),
    'a manually picked coordinate must exercise the shortened round trip');
  const beforeReload = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await waitFor(async () => {
    try { return await evaluate('performance.timeOrigin') !== beforeReload; } catch { return false; }
  }, 'new document after reload');
  await visible(updatedBio, '/profile');
  await visible('Олена Коваль', '/profile');
  await visible('вул. Тестова, 7, Харків', '/profile');

  await click('Редагувати профіль');
  await click('Змінити точку на мапі');
  await click('Знайти мене');
  await visible('Доступ до геолокації заборонено.', '/profile');
  assert.equal(await evaluate(`document.querySelector('#profile-location').value`), 'вул. Тестова, 7, Харків');
  await click('Зберегти зміни');
  await visible('Профіль збережено.', '/profile');
  assert.equal(profileWrites.length, 3);

  const delayedWrite = Promise.withResolvers();
  heldProfileWrite = { requested: false, promise: delayedWrite.promise, release: delayedWrite.resolve };
  await click('Редагувати профіль');
  await type({ 'profile-bio': 'Чернетка старого акаунта' }, 2);
  await visible('Зберігаємо профіль', '/profile');
  await waitFor(() => heldProfileWrite.requested, 'profile write in flight');
  assert.equal(profileWrites.length, 4);

  const oldProfile = holdProfile('buyer');
  const nextProfile = holdProfile('moderator');
  const changeAccount = role => evaluate(`import('/src/lib/supabase.ts').then(async ({ getSupabaseClient }) => {
    const { error } = await getSupabaseClient().auth.signInWithPassword({ email: '${role}@example.test', password: ${JSON.stringify(password)} });
    return Boolean(error);
  })`);
  assert.equal(await changeAccount('buyer'), false);
  await waitFor(() => oldProfile.requested, 'old account request in flight');
  assert.equal(await changeAccount('moderator'), false);
  await visible('Перевіряємо сесію', '/profile');
  assert.equal(await evaluate(`document.body.innerText.includes(${JSON.stringify(updatedBio)}) || Boolean(document.getElementById('profile-bio'))`), false);
  nextProfile.release();
  await visible('Private profile moderator', '/profile');
  oldProfile.release();
  heldProfileWrite.release();
  heldProfileWrite = undefined;
  await evaluate(`new Promise(resolve => setTimeout(resolve, 100))`);
  await visible('Private profile moderator', '/profile');
  assert.equal(await evaluate(`document.body.innerText.includes('Чернетка старого акаунта') || document.body.innerText.includes('Профіль збережено.')`), false);
  assert.equal(profileWrites.some(write => write.role !== 'buyer'), false);
  await navigate('/auth/callback#' + fragment);
  await visible('Private profile moderator', '/profile');
  assert.equal(await evaluate('location.hash'), '');
  await navigate('/moderation');
  await visible('Оголошень за обраним фільтром не знайдено.', '/moderation');
  await signOut();
  await visible('Вхід до облікового запису', '/login');

  await navigate('/auth/callback#error_code=otp_expired');
  await visible('Не вдалося підтвердити пошту за цим посиланням', '/login');
  requireConfirmation = false;
  await navigate('/register');
  await visible('Створення облікового запису', '/register');
  await type(registration);
  await visible('Олена Коваль', '/profile');
  assert.deepEqual(await localData(), original);
  console.log('PASS — profile edit, PostgreSQL float rounding, manual map selection with denied geolocation, reload, partial write, account switch, and untouched local records.');

  await signOut();
  await visible('Вхід до облікового запису', '/login');
  await navigate('/');
  await visible('За заданими фільтрами страв не знайдено', '/');
  await navigate('/map');
  await visible('Поблизу немає доступних страв', '/map');
  assert.equal(await evaluate('document.querySelectorAll("[aria-label*=\' на мапі\'][type=button]").length'), 0);

  const near = dishRow('fixture-near', 'Суп на другій сторінці', {
    latitude: 50.006, longitude: 36.229, ingredients: ['Гарбуз'],
  });
  const far = dishRow('fixture-far', 'Дальній суп', {
    latitude: 50.04, longitude: 36.235, ingredients: ['Гарбуз'], allergens: ['Молочні'],
  });
  near.dish_photos = ['first', 'denied'].map((name, position) => ({
    id: name, position, dish_id: near.id, storage_path: `fixture/${name}.png`,
    uploaded_at: near.updated_at, created_at: near.created_at, removed_at: null,
  }));
  catalogRows = [
    ...Array.from({ length: 100 }, (_, index) => dishRow(`fixture-row-${index}`, `Страва ${index + 1}`, { category: 'Гарніри' })),
    far, near, dishRow('fixture-draft', 'Чужа чернетка', { status: 'draft' }),
    dishRow('fixture-archived', 'Архівна страва', { deleted_at: near.updated_at }),
  ];
  catalogOffsets.length = 0;
  await navigate('/');
  await visible(near.title, '/');
  assert.deepEqual([...new Set(catalogOffsets)], [0, 100]);
  await visible('Публічний Кухар · ★ 4,5', '/');
  await evaluate(`(() => {
    const input = document.querySelector('input[placeholder^="Назва страви"]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, 'Гарбуз');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  await visible('2 пропозицій', '/');
  await click('Алергени: Усі');
  await evaluate(`[...document.querySelectorAll('label')].find(label => label.innerText.trim() === 'Молочні продукти').click()`);
  await visible('1 пропозицій', '/');
  await visible(near.title, '/');
  assert.equal(await evaluate(`document.body.innerText.includes(${JSON.stringify(far.title)})`), false);

  const originalMapRows = catalogRows;
  const originalMapPhotos = near.dish_photos;
  near.dish_photos = [{ ...originalMapPhotos[0], storage_path: 'fixture/map-cover.png' }];
  await navigate('/map');
  await visible('2 на мапі', '/map');
  const pinSelector = dish => JSON.stringify(`button[aria-label="Показати страву «${dish.title}» на мапі"]`);
  const nearPin = pinSelector(near);
  const imageInPin = selector => evaluate(`document.querySelector(${selector})?.querySelector('img')?.src ?? null`);
  const visiblePinImage = selector => evaluate(`Boolean(document.querySelector(${selector})?.querySelector('img[src^="blob:"]')?.naturalWidth)`);
  const popupPhoto = () => evaluate(`[...document.querySelectorAll('[role="dialog"]')].find(dialog => dialog.offsetWidth > 0)?.querySelector('img')?.src ?? null`);
  const scrollMap = () => evaluate(`document.querySelector('[aria-label^="Інтерактивна мапа"]').scrollIntoView({ block: 'center', behavior: 'instant' })`);
  await scrollMap();
  await waitFor(() => visiblePinImage(nearPin), 'guest map marker decodes its cover');
  assert.equal(await evaluate(`document.querySelector(${nearPin}).offsetWidth`), 50);
  assert.equal(await evaluate(`document.querySelector(${nearPin}).offsetHeight`), 60);
  assert.equal(await evaluate(`document.querySelector(${pinSelector(far)}).innerText.trim()`), '•');
  assert.deepEqual(mapPhotoReads.filter(read => read.photo === 'map-cover'), [{ photo: 'map-cover', role: 'guest' }]);
  await cdp('Browser.setPermission', { origin, setting: 'denied', permission: { name: 'geolocation' } });
  await evaluate(`(() => {
    const fetchFixture = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).startsWith('https://photon.komoot.io/reverse')) return fetchFixture(url, options);
      const query = new URL(url).searchParams;
      return Promise.resolve(new Response(JSON.stringify({ features: [{ geometry: {
        coordinates: [Number(query.get('lon')), Number(query.get('lat'))] },
        properties: { street: 'вул. Тестова', housenumber: '7', city: 'Харків' } }] })));
    };
  })()`);
  await click('Знайти мене');
  await visible('Доступ до геолокації заборонено.', '/map');
  await visible('Вказати точку на мапі', '/map');
  await click('Вказати точку на мапі');
  await visible('Натисніть потрібне місце на мапі.', '/map');
  const mapPoint = await evaluate(`(() => {
    const map = document.querySelector('[aria-label^="Інтерактивна мапа"]');
    map.scrollIntoView({ block: 'center', behavior: 'instant' });
    const bounds = map.getBoundingClientRect();
    return { x: bounds.left + bounds.width / 2 + 3, y: bounds.top + bounds.height / 2 + 3 };
  })()`);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...mapPoint });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...mapPoint });
  await visible('Тестова', '/map');
  await click('Підтвердити місцезнаходження');
  await visible('Найближчі першими · вибрана точка', '/map');
  const setSelect = (selector, value) => evaluate(`(() => {
    const select = document.querySelector(${JSON.stringify(selector)});
    select.value = ${JSON.stringify(value)};
    select.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  assert.equal(await evaluate('document.querySelector("aside article h3").innerText'), near.title);
  await setSelect('[aria-label="Відстань від мене"]', '1');
  await visible('1 страв · 1 на мапі', '/map');
  await evaluate(`document.querySelector('[aria-label^="Показати страву"]').click()`);
  await visible('Вибрано', '/map');
  assert.equal(await evaluate(`document.querySelector('[aria-label^="Показати страву"]').getAttribute('aria-pressed')`), 'true');
  await waitFor(async () => (await popupPhoto()) !== null, 'desktop map popup displays the cover');
  const guestCover = await imageInPin(nearPin);
  assert.equal(await popupPhoto(), guestCover);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await waitFor(() => evaluate(`[...document.querySelectorAll('[role="dialog"]')].some(dialog => dialog.offsetWidth > 0)`),
    'selected dish dock at a mobile width');
  await waitFor(async () => (await popupPhoto()) === guestCover, 'mobile dock shares the pin cover');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  assert.equal(mapPhotoReads.filter(read => read.photo === 'map-cover').length, 1);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  await evaluate(`(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    window.revokedMapCovers = [];
    URL.revokeObjectURL = url => { window.revokedMapCovers.push(url); revoke(url); };
  })()`);
  const wasMapCoverRevoked = url => evaluate(`window.revokedMapCovers.includes(${JSON.stringify(url)})`);
  await changeAccount('moderator');
  await waitFor(() => wasMapCoverRevoked(guestCover), 'guest map cover released at sign-in');
  await waitFor(() => mapPhotoReads.some(read => read.photo === 'map-cover' && read.role === 'moderator'), 'authorized map cover download');
  await waitFor(() => visiblePinImage(nearPin), 'authorized map marker decodes its cover');
  const signedInCover = await imageInPin(nearPin);
  assert.notEqual(signedInCover, guestCover);
  assert.equal(mapPhotoReads.filter(read => read.photo === 'map-cover' && read.role === 'moderator').length, 1);

  const deniedDish = dishRow('map-denied', 'Страва з недоступною обкладинкою', { latitude: 50.04, longitude: 36.235 });
  deniedDish.dish_photos = [{ ...originalMapPhotos[0], dish_id: deniedDish.id, storage_path: 'fixture/map-denied.png' }];
  near.dish_photos = [{ ...originalMapPhotos[0], id: 'replacement', storage_path: 'fixture/map-replacement.png' }];
  catalogRows = [near, deniedDish];
  await click('Оновити мапу');
  await waitFor(() => wasMapCoverRevoked(signedInCover), 'old map cover released on refresh');
  await waitFor(() => mapPhotoReads.some(read => read.photo === 'map-denied'), 'map tried unavailable Storage cover');
  await waitFor(() => visiblePinImage(nearPin), 'replacement cover is decoded on the same pin');
  assert.notEqual(await imageInPin(nearPin), signedInCover);
  assert.equal(await evaluate(`document.querySelector(${pinSelector(deniedDish)}).innerText.trim()`), '•');
  assert.equal(await evaluate(`Boolean(document.querySelector(${pinSelector(far)}))`), false);
  near.dish_photos = originalMapPhotos;
  catalogRows = originalMapRows;
  console.log('PASS — map cover renders in the original pin, shares one download with both popup layouts, handles absent and denied photos, refreshes the cover and list, and revokes guest and previous URLs.');

  await navigate('/dishes/fixture-draft');
  await visible('Страву не знайдено', '/dishes/fixture-draft');
  await navigate('/dishes/fixture-archived');
  await visible('Страву не знайдено', '/dishes/fixture-archived');
  await navigate('/dishes/fixture-near');
  await visible('Забронювати страву', '/dishes/fixture-near');
  await waitFor(() => evaluate(`Boolean(document.querySelector('img[alt$="фото 1"][src^="blob:"]')?.naturalWidth)`), 'authorized Blob photo');
  await evaluate(`(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    window.fixtureRevoked = [];
    URL.revokeObjectURL = url => { window.fixtureRevoked.push(url); revoke(url); };
  })()`);
  const firstUrl = await evaluate(`document.querySelector('img[alt$="фото 1"]').src`);
  await evaluate(`document.querySelector('button[aria-label="Показати фото 2"]').click()`);
  await waitFor(() => evaluate(`window.fixtureRevoked.includes(${JSON.stringify(firstUrl)})`), 'Blob release on photo change');
  await waitFor(() => evaluate(`Boolean(document.querySelector('main [aria-label="Фото недоступне"]'))`), 'denied-photo placeholder');
  await evaluate(`document.querySelector('button[aria-label="Показати фото 1"]').click()`);
  await waitFor(() => evaluate(`Boolean(document.querySelector('img[alt$="фото 1"][src^="blob:"]')?.naturalWidth)`), 'replacement Blob photo');
  const replacement = await evaluate(`document.querySelector('img[alt$="фото 1"]').src`);
  await changeAccount('cook');
  await waitFor(() => evaluate(`window.fixtureRevoked.includes(${JSON.stringify(replacement)})`), 'Blob release on account change');
  await waitFor(() => evaluate(`Boolean(document.querySelector('img[alt$="фото 1"][src^="blob:"]')?.naturalWidth)`), 'photo under the new session');
  const detailTime = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await waitFor(async () => {
    try { return (await evaluate('performance.timeOrigin')) !== detailTime; } catch { return false; }
  }, 'direct detail reload');
  await visible(near.title, '/dishes/fixture-near');

  let pending = Promise.withResolvers();
  const delayedPhoto = { promise: pending.promise, requested: false };
  heldDishPhoto = delayedPhoto;
  await navigate('/dishes/fixture-near');
  await waitFor(() => delayedPhoto.requested, 'delayed Storage request starts');
  await changeAccount('moderator');
  pending.resolve();
  await visible('Забронювати страву', '/dishes/fixture-near');
  await navigate('/dishes/fixture-draft');
  await visible('Страву не знайдено', '/dishes/fixture-draft');

  pending = Promise.withResolvers();
  const delayedCatalog = { promise: pending.promise, requested: false };
  heldCatalog = delayedCatalog;
  await navigate('/');
  await waitFor(() => delayedCatalog.requested, 'delayed catalog request starts');
  catalogRows = [];
  await changeAccount('buyer');
  await visible('За заданими фільтрами страв не знайдено', '/');
  pending.resolve();
  await evaluate('new Promise(resolve => setTimeout(resolve, 150))');
  assert.equal(await evaluate(`document.body.innerText.includes(${JSON.stringify(near.title)})`), false);
  assert.deepEqual(await localData(), original);
  assert.equal(await evaluate(`Object.keys(sessionStorage).some(key => key.startsWith('food_sharing_map_session_v1'))`), false);
  console.log('PASS — public pagination, catalog filters, denied GPS and manual map selection, pins and radius, direct details, draft isolation, private photo access and Blob cleanup, stale requests, and browser storage isolation.');

  await navigate('/my-dishes/new');
  await visible('Доступ обмежено', '/my-dishes/new');
  assert.equal(await evaluate(`Boolean(document.querySelector('nav a[href="/my-dishes"]'))`), false);
  await changeAccount('cook');
  await visible('Додати страву', '/my-dishes/new');
  assert.equal(await evaluate(`document.querySelector('nav a[href="/my-dishes"]').textContent`), 'Мої оголошення');
  assert.equal(await evaluate(`Boolean(document.querySelector('nav a[href="/map"]'))`), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await evaluate(`document.querySelector('[aria-label="Відкрити меню"]').click()`);
  await waitFor(() => evaluate(`[...document.querySelectorAll('header a[href="/my-dishes"]')].some(link => link.offsetWidth > 0)`), 'cook link in mobile menu');
  await evaluate(`document.querySelector('[aria-label="Закрити меню"]').click()`);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const foreign = dishRow('foreign-draft', 'Чужа приватна чернетка', { owner_id: 'another-cook', status: 'draft' });
  cookRows.set(foreign.id, foreign);
  await navigate('/my-dishes/foreign-draft/edit');
  await visible('Оголошення не знайдено або недоступне', '/my-dishes/foreign-draft/edit');
  await navigate('/my-dishes');
  await visible('У вас поки немає оголошень', '/my-dishes');
  await navigate('/my-dishes/new');
  await visible('Додати страву', '/my-dishes/new');
  await type({ title: 'Чернетка кухаря', portionsAvailable: '5' }, 0);
  const selectDishFile = (name, mime, bytes, copies = 1) => evaluate(`(() => {
    const input = document.querySelector('input[aria-label="Додати фотографії"]');
    const transfer = new DataTransfer();
    for (let index = 0; index < ${copies}; index++) {
      transfer.items.add(new File([new Uint8Array(${bytes})], ${JSON.stringify(name)}, { type: ${JSON.stringify(mime)} }));
    }
    input.files = transfer.files;
    input.dispatchEvent(new Event('change', { bubbles: true }));
  })()`);
  await selectDishFile('wrong.gif', 'image/gif', 100);
  await visible('розміром від 1 до 1 000 000 байтів', '/my-dishes/new');
  assert.deepEqual(await evaluate(`(() => {
    const field = document.getElementById('imageUrls');
    return [field.getAttribute('aria-invalid'), field.getAttribute('aria-describedby'),
      document.querySelector('label[for="imageUrls"]').getBoundingClientRect().height >= 126];
  })()`), ['true', 'imageUrls-error', true]);
  await selectDishFile('too-large.png', 'image/png', 1_000_001);
  await visible('розміром від 1 до 1 000 000 байтів', '/my-dishes/new');
  await selectDishFile('extra.png', 'image/png', 100, 6);
  await visible('Можна додати не більше 5 фотографій', '/my-dishes/new');
  await selectDishFile('dish.png', 'image/png', 100);
  await visible('Завантажиться під час збереження', '/my-dishes/new');
  await visible('1 / 5', '/my-dishes/new');
  const photoColumns = () => evaluate(`(() => {
    const tile = document.querySelector('main img[alt="dish.png"]').parentElement.parentElement;
    return getComputedStyle(tile.parentElement).gridTemplateColumns.split(' ').length;
  })()`);
  assert.equal(await photoColumns(), 3);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await waitFor(async () => (await photoColumns()) === 2, 'two photo columns on mobile');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  assert.equal(cookObjects.size, 0);
  failCookPhotoConfirmation = true;
  await click('Зберегти чернетку');
  await visible('Чернетку збережено. Завантаження фото перервалося.', '/my-dishes/new');
  await visible('Завантаження не підтверджено', '/my-dishes/new');
  const stored = [...cookRows.values()].find(row => row.owner_id === cookId);
  assert.equal(stored.title, 'Чернетка кухаря');
  assert.equal(stored.portions_available, 5);
  assert.equal(stored.dish_photos.length, 1);
  assert.equal(cookObjects.size, 1);
  const editPath = `/my-dishes/${stored.id}/edit`;
  await navigate(editPath);
  await visible('Завантаження не підтверджено', editPath);
  failCookPhotoConfirmation = false;
  await click('Підтвердити фото');
  await visible('Головне фото', editPath);
  await waitFor(() => evaluate(`Boolean(document.querySelector('img[alt="Головне фото страви"][src^="blob:"]')?.naturalWidth)`), 'cook draft photo preview');
  const privatePhotoUrl = await evaluate(`(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    window.cookRevoked = [];
    URL.revokeObjectURL = url => { window.cookRevoked.push(url); revoke(url); };
    return document.querySelector('img[alt="Головне фото страви"]').src;
  })()`);
  await changeAccount('buyer');
  await visible('Доступ обмежено', editPath);
  await waitFor(() => evaluate(`window.cookRevoked.includes(${JSON.stringify(privatePhotoUrl)})`), 'cook photo revoked when changing account');
  await changeAccount('cook');
  await visible('Редагувати страву', editPath);
  await selectDishFile('second.png', 'image/png', 100);
  await visible('Завантажиться під час збереження', editPath);
  await click('Зберегти чернетку');
  await visible('Чернетка кухаря', '/my-dishes');
  assert.equal(stored.dish_photos.filter(photo => photo.uploaded_at && !photo.removed_at).length, 2);
  await navigate(editPath);
  await waitFor(() => evaluate(`Boolean(document.querySelector('[aria-label="Видалити фото 2"]'))`), 'second photo');
  await evaluate(`document.querySelector('[aria-label="Видалити фото 2"]').click()`);
  await waitFor(() => evaluate(`!document.querySelector('[aria-label="Видалити фото 2"]')`), 'deleted photo is removed from form');
  assert.equal(cookObjects.size, 1);

  stored.portions_available = 2;
  await type({ title: 'Оновлена страва', description: 'Домашня страва', ingredients: 'Буряк',
    expiresAt: new Date(Date.now() + 48 * 3600 * 1000).toISOString().slice(0, 16), price: '35' }, 0);
  await setSelect('#category', 'Перші страви');
  await click('Надіслати на модерацію');
  await visible('Виберіть адресу з підказок або позначте точку на мапі', editPath);
  assert.equal(cookWrites.filter(write => write.action === 'submit').length, 0);
  await cdp('Browser.setPermission', { origin, setting: 'denied', permission: { name: 'geolocation' } });
  await evaluate(`(() => {
    const fetchFixture = window.fetch;
    window.fetch = (url, options) => {
      if (!String(url).startsWith('https://photon.komoot.io/reverse')) return fetchFixture(url, options);
      const query = new URL(url).searchParams;
      return Promise.resolve(new Response(JSON.stringify({ features: [{ geometry: {
        coordinates: [Number(query.get('lon')), Number(query.get('lat'))] },
        properties: { street: 'вул. Тестова', housenumber: '7', city: 'Харків' } }] })));
    };
  })()`);
  await click('Знайти мене');
  await visible('Доступ до геолокації заборонено.', editPath);
  await click('Вказати місце вручну');
  const cookMapPoint = await evaluate(`(() => {
    const map = document.querySelector('[aria-label="Мапа вибору адреси"]');
    map.scrollIntoView({ block: 'center', behavior: 'instant' });
    const bounds = map.getBoundingClientRect();
    return { x: bounds.left + bounds.width * 0.53, y: bounds.top + bounds.height * 0.47 };
  })()`);
  await cdp('Input.dispatchMouseEvent', { type: 'mousePressed', button: 'left', clickCount: 1, ...cookMapPoint });
  await cdp('Input.dispatchMouseEvent', { type: 'mouseReleased', button: 'left', clickCount: 1, ...cookMapPoint });
  await waitFor(() => evaluate(`document.querySelector('#location').value.includes('Тестова')`), 'pickup address from the selected point');
  await click('Підтвердити точку');
  await visible('Місцезнаходження підтверджено', editPath);
  await click('Надіслати на модерацію');
  await visible('Оновлена страва', '/my-dishes');
  assert.equal(cookWrites.find(write => write.action === 'save').details.portions_available, undefined);
  assert.equal(stored.portions_available, 2);
  assert.equal(stored.status, 'pending');

  Object.assign(stored, { status: 'rejected', moderation_reason: 'Уточніть склад страви.' });
  await navigate('/my-dishes');
  await visible('Уточніть склад страви.', '/my-dishes');
  await navigate(editPath);
  await visible('Уточніть склад страви.', editPath);
  await type({ portionsAvailable: '4' }, 0);
  await click('Надіслати на модерацію');
  await visible('На модерації', '/my-dishes');
  assert.deepEqual(cookWrites.slice(-2).map(write => write.action), ['save', 'submit']);
  assert.equal(stored.portions_available, 4);
  await waitFor(() => evaluate(`[...document.querySelectorAll('main button:enabled')].some(button => button.innerText.trim() === 'Архівувати')`),
    'archive action available after the cook list loads');
  await evaluate(`window.confirm = () => true`);
  await click('Архівувати');
  await visible('Оголошення архівовано.', '/my-dishes');
  await visible('У вас поки немає оголошень', '/my-dishes');
  assert.ok(stored.deleted_at);
  await navigate(editPath);
  await visible('Оголошення не знайдено або недоступне', editPath);

  await navigate('/my-dishes/new');
  await visible('Додати страву', '/my-dishes/new');
  await type({ title: 'Чернетка з втраченою відповіддю' }, 0);
  loseCookCreateResponse = true;
  await click('Зберегти чернетку');
  await visible('Результат створення чернетки невідомий', '/my-dishes/new');
  assert.equal(await evaluate(`[...document.querySelectorAll('button')].some(button => button.textContent === 'Зберегти чернетку')`), false);
  assert.equal(cookWrites.filter(write => write.action === 'create').length, 2);
  assert.deepEqual(await localData(), original);
  console.log('PASS — cook desktop/mobile navigation, role and ownership isolation, draft create/edit, portions, file limits, photo recovery/deletion/account cleanup, manual pickup, submission and resubmission, archive, and uncertain create.');

  const profileBuyerId = identities.get('buyer').user.id;
  const reviewRows = (first, size) => Array.from({ length: size }, (_, index) => ({
    ...first,
    id: `${first.id}-${index}`,
    body: index === 0 ? first.body : `${first.body} Запис ${index + 1}`,
    created_at: index === 0 ? first.created_at : new Date(Date.parse(first.created_at) - index * 1000).toISOString(),
  }));
  profileActivityFixture = {
    buyer: { all: 1205, 'eq.active': 7, 'eq.received': 26 },
    cook: { 'eq.active': 3, 'eq.received': 12 },
    written: 521,
    dishes: 1058,
    pending: 9,
    decisions: { all: 1401, 'eq.approved': 1301, 'eq.rejected': 100 },
    rating: { rating: 4.5, review_count: 814 },
    reviews: {
      buyer: reviewRows({ id: 'buyer-profile-review', dish_id: 'fixture-near', booking_id: 'fixture-booking',
        buyer_id: profileBuyerId, seller_id: cookId, buyer_name: 'Тестовий покупець',
        quality: 4, freshness: 5, rating: 4.5, body: 'Приватна історія відгуків покупця.',
        created_at: '2026-11-29T13:24:50.123456+00:00', updated_at: null, hidden_at: null }, 119),
      cook: reviewRows({ id: 'cook-profile-review', dish_id: 'fixture-seller-dish', booking_id: 'fixture-seller-booking',
        buyer_id: 'other-buyer', seller_id: cookId, buyer_name: 'Інший покупець',
        quality: 5, freshness: 4, rating: 4.5, body: 'Отриманий відгук кухаря.',
        created_at: new Date().toISOString(), updated_at: null, hidden_at: null }, 9),
    },
  };
  profileActivityFixture.reviews.cook.push({
    ...profileActivityFixture.reviews.cook[0], id: 'hidden-cook-review', body: 'Прихований відгук', hidden_at: new Date().toISOString(),
  });
  const reviewCount = () => evaluate(`[...document.querySelectorAll('main h2')].find(heading => heading.textContent === 'Останні відгуки')
    ?.closest('section').querySelectorAll('article').length`);
  const seeReviewCount = count => waitFor(async () => (await reviewCount()) === count, `profile shows ${count} reviews`);
  const metric = (label, value) => waitFor(() => evaluate(`[...document.querySelectorAll('dt')].some(term =>
    term.textContent === ${JSON.stringify(label)} && term.nextElementSibling?.textContent === ${JSON.stringify(String(value))})`),
  `profile metric ${label}: ${value}`);
  await changeAccount('buyer');
  await navigate('/profile');
  await visible('Приватна історія відгуків покупця.', '/profile');
  assert.equal(await evaluate(`document.querySelector('main time').dateTime`), '2026-11-29T13:24:50.123Z');
  await metric('Усі бронювання', 1205);
  await metric('Активні бронювання', 7);
  await metric('Отримані замовлення', 26);
  await metric('Залишені відгуки', 521);
  await visible('Налаштування', '/profile');
  await visible('Особиста інформація', '/profile');
  await visible('Останні відгуки', '/profile');
  assert.equal(await evaluate(`[...document.querySelectorAll('dt')].some(term => term.textContent === 'Рейтинг')`), false);
  await seeReviewCount(6);
  assert.ok(profileReviewReads.filter(read => read.role === 'buyer').every(read => read.offset === 0));
  const firstExpansion = profileReviewReads.length;
  failReviewOffset = 56;
  await click('Показати всі відгуки');
  await seeReviewCount(56);
  await visible('Не вдалося завантажити решту відгуків.', '/profile');
  await click('Повторити завантаження');
  await seeReviewCount(119);
  assert.deepEqual(profileReviewReads.slice(firstExpansion).map(read => read.offset), [6, 56, 56, 106]);
  await click('Згорнути');
  await seeReviewCount(6);
  const beforeReopen = profileReviewReads.length;
  await click('Показати всі відгуки');
  await seeReviewCount(119);
  assert.equal(profileReviewReads.length, beforeReopen);

  await navigate('/profile');
  await seeReviewCount(6);
  const heldPage = Promise.withResolvers();
  heldReviewPage = { promise: heldPage.promise, release: heldPage.resolve, requested: false };
  await click('Показати всі відгуки');
  await waitFor(() => heldReviewPage.requested, 'pending private review page');
  await changeAccount('cook');
  await seeReviewCount(6);
  heldReviewPage.release();
  await visible('Отриманий відгук кухаря.', '/profile');
  assert.equal(await evaluate(`document.body.innerText.includes('Приватна історія відгуків покупця.')`), false);
  await click('Показати всі відгуки');
  await seeReviewCount(9);
  assert.equal(await evaluate(`document.body.innerText.includes('Прихований відгук')`), false);
  await click('Згорнути');
  await seeReviewCount(6);

  await navigate('/');
  await visible('Каталог домашніх страв', '/');
  await changeAccount('buyer');
  const heldActivity = Promise.withResolvers();
  heldProfileActivity = { promise: heldActivity.promise, release: heldActivity.resolve, requested: false };
  await navigate('/profile');
  await waitFor(() => heldProfileActivity.requested, 'pending buyer statistics');
  await visible('Завантажуємо статистику…', '/profile');
  await changeAccount('cook');
  heldProfileActivity.release();
  await metric('Мої страви', 1058);
  await metric('Активні замовлення', 3);
  await metric('Завершені замовлення', 12);
  await visible('Отримано відгуків: 814', '/profile');
  await visible('Отриманий відгук кухаря.', '/profile');
  assert.equal(await evaluate(`document.body.innerText.includes('Приватна історія відгуків покупця.')`), false);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  profileActivityFixture.cook['eq.active'] = undefined;
  profileActivityFixture.rating = { rating: null, review_count: 0 };
  profileActivityFixture.reviews.cook = [];
  const profileTime = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await waitFor(async () => {
    try { return (await evaluate('performance.timeOrigin')) !== profileTime; } catch { return false; }
  }, 'profile activity reload');
  await metric('Активні замовлення', 'Недоступно');
  await metric('Рейтинг', 'Ще немає оцінок');
  await metric('Мої страви', 1058);
  await visible('Відгуків поки немає.', '/profile');
  await visible('Частина даних тимчасово недоступна.', '/profile');
  profileActivityFixture.cook['eq.active'] = 0;
  await click('Оновити дані профілю');
  await metric('Активні замовлення', 0);

  await changeAccount('moderator');
  await metric('Очікують модерації', 9);
  await metric('Усього перевірено', 1401);
  assert.equal(await evaluate(`document.body.innerText.includes('Останні відгуки')`), false);
  await click('Вийти з акаунта');
  await visible('Вхід до облікового запису', '/login');
  assert.deepEqual(await localData(), original);
  console.log('PASS — profile layout, exact counts, 119-review pagination with retry, collapse and retained history, buyer/cook privacy, reload and logout.');

  profileActivityFixture = undefined;
  const bookingDish = dishRow('bookable-fixture', 'Обід для бронювання', { portions_available: 4, price: 0.1 });
  bookingDish.dish_photos = [{ ...near.dish_photos[0], dish_id: bookingDish.id }];
  const finalPortion = dishRow('last-portion-fixture', 'Остання порція', { portions_available: 1 });
  const receivedDish = dishRow('received-fixture', 'Страва для видачі');
  const expiredDish = dishRow('past-fixture', 'Прострочена страва', { expires_at: new Date(0).toISOString() });
  catalogRows = [bookingDish, finalPortion, receivedDish, expiredDish];
  await navigate('/dishes/bookable-fixture/book');
  await visible('Вхід до облікового запису', '/login');
  await type({ 'login-email': 'buyer@example.test', 'login-password': password });
  await visible('Бронювання страви', '/dishes/bookable-fixture/book');
  await visible('Публічний Кухар', '/dishes/bookable-fixture/book');
  await navigate('/my-bookings');
  await visible('Бронювань поки немає', '/my-bookings');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 812, deviceScaleFactor: 1, mobile: true });
  await evaluate(`document.querySelector('button[aria-label="Відкрити меню"]').click()`);
  assert.equal(await evaluate(`Boolean([...document.querySelectorAll('header a[href="/my-bookings"]')].find(link => link.offsetWidth > 0))`), true);
  await navigate('/dishes/bookable-fixture');
  await visible('Забронювати страву', '/dishes/bookable-fixture');
  await evaluate(`document.querySelector('main a[href$="/book"]').click()`);
  await visible('Бронювання страви', '/dishes/bookable-fixture/book');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await evaluate(`document.querySelector('button[aria-label="Збільшити кількість порцій"]').click()`);
  await evaluate(`document.querySelector('button[aria-label="Збільшити кількість порцій"]').click()`);
  await visible('0.3 грн', '/dishes/bookable-fixture/book');
  await type({ 'seller-comment': 'Синтетичний коментар до заявки' }, 0);
  await evaluate(`document.querySelector('#confirm-ingredients').click()`);
  loseBookingReply = true;
  await evaluate(`for (let i = 0; i < 2; i++) document.querySelector('button[type="submit"]').click()`);
  await visible('Повторити бронювання', '/dishes/bookable-fixture/book');
  assert.equal(bookingWrites.length, 1);
  assert.equal(await evaluate(`document.querySelector('#seller-comment').matches(':disabled')`), true);
  await click('Повторити бронювання');
  await visible('успішно заброньовано!', '/my-bookings');
  assert.equal(bookingWrites.length, 2);
  assert.deepEqual(bookingWrites[1], bookingWrites[0]);
  assert.equal(bookingWrites[0].input.p_comment, 'Синтетичний коментар до заявки');
  assert.equal(bookingRows.size, 1);
  assert.equal(bookingDish.portions_available, 1);
  const [created] = bookingRows.values();
  await waitFor(() => evaluate(`Boolean(document.querySelector('main article img[src^="blob:"]')?.naturalWidth)`), 'booking cover from the private bucket');
  const bookingCover = await evaluate(`(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    window.revokedBookingUrls = [];
    URL.revokeObjectURL = url => { window.revokedBookingUrls.push(url); revoke(url); };
    return document.querySelector('main article img').src;
  })()`);
  await changeAccount('buyer-alt');
  await visible('Бронювань поки немає', '/my-bookings');
  await waitFor(() => evaluate(`window.revokedBookingUrls.includes(${JSON.stringify(bookingCover)})`), 'booking cover revoked when switching account');
  assert.equal(await evaluate(`document.body.innerText.includes('успішно заброньовано!')`), false);
  const details = `/my-bookings?bookingId=${encodeURIComponent(created.id)}`;
  await navigate(details);
  await visible('Заявку не знайдено', '/my-bookings');
  await changeAccount('buyer');
  await visible(created.reference, '/my-bookings');
  bookingDish.deleted_at = new Date().toISOString();
  await navigate(details);
  await visible(created.reference, '/my-bookings');
  await visible(bookingDish.title, '/my-bookings');
  assert.equal(await evaluate(`Boolean(document.querySelector('main article img'))`), false);
  await click('Скасувати');
  await visible('Порції повернуто', '/my-bookings');
  assert.equal(bookingDish.portions_available, 4);
  assert.equal(created.status, 'cancelled');
  const rpc = (identity, name, input) => fetch(`${origin}/rest/v1/rpc/${name}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${identity.session.access_token}` }, body: JSON.stringify(input),
  });
  const repeatCancel = await rpc(identities.get('buyer'), 'cancel_booking', { p_booking_id: created.id });
  assert.equal(repeatCancel.status, 200);
  await repeatCancel.json();
  assert.equal(bookingDish.portions_available, 4);

  await navigate('/dishes/last-portion-fixture/book');
  await visible('Доступно 1 порцій', '/dishes/last-portion-fixture/book');
  const deferredBookingWrite = Promise.withResolvers();
  heldBookingWrite = { ...deferredBookingWrite, account: created.buyer_id, requested: false, release: deferredBookingWrite.resolve };
  await evaluate(`document.querySelector('#confirm-ingredients').click(); document.querySelector('button[type="submit"]').click()`);
  await waitFor(() => heldBookingWrite.requested, 'first booking request is in flight');
  const concurrent = await rpc(identities.get('buyer-alt'), 'create_booking', {
    p_dish_id: finalPortion.id, p_portions: 1, p_request_id: crypto.randomUUID(),
    p_pickup_at: new Date(Date.now() + 600_000).toISOString(), p_comment: null,
  });
  assert.equal(concurrent.status, 200);
  await concurrent.json();
  heldBookingWrite.release();
  await visible('Доступних порцій недостатньо', '/dishes/last-portion-fixture/book');
  assert.equal(finalPortion.portions_available, 0);
  assert.equal([...bookingRows.values()].filter(row => row.dish_id === finalPortion.id).length, 1);
  await navigate('/dishes/past-fixture/book');
  await visible('Страву не знайдено', '/dishes/past-fixture/book');

  const readyToReceive = makeBookingRow('handoff-fixture', receivedDish, identities.get('buyer'));
  const tooLate = makeBookingRow('late-handoff-fixture', expiredDish, identities.get('buyer'));
  bookingRows.set(readyToReceive.id, readyToReceive);
  bookingRows.set(tooLate.id, tooLate);
  await changeAccount('cook');
  await navigate(`/orders?bookingId=${readyToReceive.id}`);
  await visible('Деталі заявки', '/orders');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 812, deviceScaleFactor: 1, mobile: true });
  await evaluate(`document.querySelector('button[aria-label="Відкрити меню"]').click()`);
  assert.equal(await evaluate(`Boolean([...document.querySelectorAll('header a[href="/orders"]')].find(link => link.offsetWidth > 0))`), true);
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await click('Підтвердити видачу');
  await visible('Видачу страви підтверджено.', '/orders');
  assert.equal(readyToReceive.status, 'received');
  assert.equal(readyToReceive.handed_off_at, null);
  await changeAccount('cook-alt');
  await visible('Заявку не знайдено', '/orders');
  await changeAccount('cook');
  await navigate(`/orders?bookingId=${tooLate.id}`);
  await visible('Деталі заявки', '/orders');
  await click('Підтвердити видачу');
  await visible('лише до спливу підтвердженого терміну придатності', '/orders');
  assert.equal(tooLate.status, 'active');
  await navigate('/dishes/bookable-fixture/book');
  await visible('Доступ обмежено', '/dishes/bookable-fixture/book');

  const historyBuyer = identities.get('buyer');
  const pastHistory = Array.from({ length: 101 }, (_, i) => makeBookingRow(`past-${i}`, receivedDish, historyBuyer, { status: 'cancelled' }));
  for (const row of pastHistory) bookingRows.set(row.id, row);
  await changeAccount('buyer');
  bookingOffsets.length = 0;
  await navigate('/my-bookings');
  await visible('Історія бронювань', '/my-bookings');
  assert.deepEqual(bookingOffsets.filter(read => read.account === historyBuyer.user.id).map(read => read.offset), [0, 100]);
  await click('Скасовані (102)');
  await visible('FS-past-100', '/my-bookings');
  const deferredBookingRead = Promise.withResolvers();
  heldBookingRead = { ...deferredBookingRead, account: historyBuyer.user.id, requested: false, release: deferredBookingRead.resolve };
  await navigate('/my-bookings');
  await waitFor(() => heldBookingRead.requested, 'old account booking history in flight');
  await changeAccount('buyer-alt');
  heldBookingRead.release();
  await visible(finalPortion.title, '/my-bookings');
  assert.equal(await evaluate(`document.body.innerText.includes('FS-past-100')`), false);

  await navigate(`/dishes/${receivedDish.id}/book`);
  await visible('Бронювання страви', `/dishes/${receivedDish.id}/book`);
  const lateWrite = Promise.withResolvers();
  heldBookingWrite = { ...lateWrite, account: identities.get('buyer-alt').user.id, requested: false, release: lateWrite.resolve };
  await evaluate(`document.querySelector('#confirm-ingredients').click(); document.querySelector('button[type="submit"]').click()`);
  await waitFor(() => heldBookingWrite.requested, 'old account booking mutation in flight');
  await changeAccount('buyer');
  await waitFor(() => evaluate(`Boolean(document.querySelector('#confirm-ingredients:not(:checked)'))`), 'a fresh form for the new buyer');
  heldBookingWrite.release();
  await visible('Бронювання страви', `/dishes/${receivedDish.id}/book`);
  assert.equal(await evaluate(`document.body.innerText.includes('успішно заброньовано!')`), false);
  assert.deepEqual(await localData(), original);
  console.log('PASS — booking routes and mobile form, guest/cook access, lost response and stable UUID, concurrent last portion, cancel and receipt RPCs, full history and archive, account switch and Blob cleanup.');

  const approvalRow = dishRow('mod-z-approve', 'Оголошення для схвалення', { status: 'pending', latitude: 50.01,
    longitude: 36.24, moderation_submission_id: crypto.randomUUID(), category: 'Випічка для модерації' });
  approvalRow.dish_photos = [{ id: crypto.randomUUID(), dish_id: approvalRow.id, position: 0,
    storage_path: 'fixture/moderation-private.png', uploaded_at: approvalRow.created_at, created_at: approvalRow.created_at, removed_at: null }];
  const rejectionRow = dishRow('mod-z-reject', 'Оголошення для відхилення', { status: 'pending',
    moderation_submission_id: crypto.randomUUID(), owner_id: identities.get('cook-alt').user.id });
  const staleRow = dishRow('mod-z-stale', 'Оголошення старого подання', { status: 'pending', moderation_submission_id: crypto.randomUUID() });
  const waitingRows = Array.from({ length: 100 }, (_, index) => dishRow(`mod-page-${index}`, `Очікує перевірки ${index}`, {
    status: 'pending', moderation_submission_id: crypto.randomUUID(),
  }));
  for (const row of [approvalRow, rejectionRow, staleRow, ...waitingRows,
    dishRow('mod-archive', 'Прихований архів', { deleted_at: new Date().toISOString() }),
    dishRow('mod-draft', 'Прихована чернетка', { status: 'draft' }),
    dishRow('mod-published', 'Раніше схвалена страва'),
    dishRow('mod-paused', 'Призупинена страва', { status: 'paused' }),
    dishRow('mod-rejected', 'Раніше відхилена страва', { status: 'rejected' })]) moderationRows.set(row.id, row);

  const approvalPath = `/moderation/${approvalRow.id}`;
  await navigate(approvalPath);
  await visible('Доступ обмежено', approvalPath);
  for (const role of ['buyer', 'cook']) {
    await changeAccount(role);
    await visible('Доступ обмежено', approvalPath);
    const denied = await rpc(identities.get(role), 'write_dish', { action: 'approve', dish_id: approvalRow.id,
      details: { request_id: crypto.randomUUID(), submission_id: approvalRow.moderation_submission_id } });
    assert.equal(denied.status, 403);
    await denied.json();
  }
  await changeAccount('moderator');
  await visible(approvalRow.title, approvalPath);
  await waitFor(() => evaluate(`Boolean(document.querySelector('main img[src^="blob:"]')?.naturalWidth)`), 'moderator loads a private photo');
  const detailsTime = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await waitFor(async () => {
    try { return (await evaluate('performance.timeOrigin')) !== detailsTime; } catch { return false; }
  }, 'moderation details reload');
  await visible(approvalRow.title, approvalPath);
  assert.equal(await evaluate(`Boolean(document.querySelector('nav a[href="/moderation"]'))`), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 812, deviceScaleFactor: 1, mobile: true });
  await evaluate(`document.querySelector('button[aria-label="Відкрити меню"]').click()`);
  assert.equal(await evaluate(`Boolean([...document.querySelectorAll('header a[href="/moderation"]')].find(link => link.offsetWidth > 0))`), true);
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  moderationOffsets.length = 0;
  await navigate('/moderation');
  await visible(approvalRow.title, '/moderation');
  assert.deepEqual(moderationOffsets, [0, 100]);
  const counters = () => evaluate(`[...document.querySelectorAll('main button')]
    .filter(button => button.querySelectorAll('span').length === 2)
    .map(button => [...button.querySelectorAll('span')].map(span => span.innerText))`);
  assert.deepEqual(await counters(), [['Очікують перевірки', '103'], ['Схвалені', '1'], ['Відхилені', '1'], ['Усі', '106']]);
  const searchModeration = value => evaluate(`(() => {
    const input = document.querySelector('main input[type=search]');
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, ${JSON.stringify(value)});
    input.dispatchEvent(new Event('input', { bubbles: true }));
  })()`);
  for (const [search, title] of [[approvalRow.title, approvalRow.title], [approvalRow.category, approvalRow.title],
    ['Інший синтетичний кухар', rejectionRow.title]]) {
    await searchModeration(search);
    await waitFor(() => evaluate(`document.querySelectorAll('main article').length === 1 && document.querySelector('main article h2').innerText === ${JSON.stringify(title)}`),
      'search matches exactly one record beyond the first page');
  }
  await searchModeration('');
  await evaluate(`[...document.querySelectorAll('main button')].find(button => button.firstElementChild?.innerText === 'Схвалені').click()`);
  await visible('Раніше схвалена страва', '/moderation');
  assert.equal(await evaluate('document.querySelectorAll("main article").length'), 1);
  assert.deepEqual(await evaluate('window.localModerationReads'), []);

  await navigate(approvalPath);
  await visible(approvalRow.title, approvalPath);
  loseModerationReply = true;
  await click('Схвалити та опублікувати');
  await visible('Повторити рішення', approvalPath);
  assert.equal(await evaluate(`document.body.innerText.includes('Оголошення схвалено та опубліковано')`), false);
  await click('Повторити рішення');
  await visible('Оголошення схвалено та опубліковано', approvalPath);
  await visible('Історія модерації', approvalPath);
  assert.deepEqual(moderationWrites[1], moderationWrites[0]);
  assert.equal(moderationJournal.filter(row => row.dish_id === approvalRow.id).length, 1);

  const rejectionPath = `/moderation/${rejectionRow.id}`;
  await navigate(rejectionPath);
  await visible(rejectionRow.title, rejectionPath);
  await click('Відхилити оголошення');
  await visible('Вкажіть обов’язкову причину', rejectionPath);
  assert.equal(moderationWrites.length, 2);
  await type({ 'reject-reason': '  Уточніть склад страви.  ' }, 0);
  await click('Відхилити оголошення');
  await visible('Оголошення відхилено. Причину збережено для кухаря.', rejectionPath);
  await visible('Причина: Уточніть склад страви.', rejectionPath);
  assert.equal(moderationWrites.at(-1).reason, 'Уточніть склад страви.');

  const stalePath = `/moderation/${staleRow.id}`;
  await navigate(stalePath);
  await visible(staleRow.title, stalePath);
  staleRow.title = 'Оголошення нового подання';
  staleRow.moderation_submission_id = crypto.randomUUID();
  await click('Схвалити та опублікувати');
  await visible('Оголошення подано повторно.', stalePath);
  await visible(staleRow.title, stalePath);
  assert.equal(staleRow.status, 'pending');
  assert.equal(moderationJournal.length, 2);
  await click('Схвалити та опублікувати');
  await visible('Оголошення не готове до публікації.', stalePath);
  assert.equal(staleRow.status, 'pending');
  await evaluate(`document.querySelector('main a[href="/moderation"]').click()`);
  await visible(staleRow.title, '/moderation');
  assert.deepEqual(await counters(), [['Очікують перевірки', '101'], ['Схвалені', '2'], ['Відхилені', '2'], ['Усі', '106']]);

  await navigate(approvalPath);
  await visible(approvalRow.title, approvalPath);
  await waitFor(() => evaluate(`Boolean(document.querySelector('main img[src^="blob:"]')?.naturalWidth)`), 'private photo reloads before account switch');
  const moderationPhoto = await evaluate(`(() => {
    const revoke = URL.revokeObjectURL.bind(URL);
    window.revokedModerationUrls = [];
    URL.revokeObjectURL = url => { window.revokedModerationUrls.push(url); revoke(url); };
    return document.querySelector('main img[src^="blob:"]').src;
  })()`);
  await changeAccount('buyer');
  await visible('Доступ обмежено', approvalPath);
  await waitFor(() => evaluate(`window.revokedModerationUrls.includes(${JSON.stringify(moderationPhoto)})`), 'moderation photo revoked after account switch');
  await changeAccount('moderator');
  const privateQueue = Promise.withResolvers();
  heldModerationRead = { ...privateQueue, requested: false, release: privateQueue.resolve };
  await navigate('/moderation');
  await waitFor(() => heldModerationRead.requested, 'moderator queue request in flight');
  await changeAccount('cook');
  await visible('Доступ обмежено', '/moderation');
  heldModerationRead.release();
  assert.equal(await evaluate(`document.body.innerText.includes(${JSON.stringify(staleRow.title)})`), false);
  assert.deepEqual(await evaluate('window.localModerationReads'), []);
  await signOut();
  await visible('Вхід до облікового запису', '/login');
  await navigate(approvalPath);
  await visible('Вхід до облікового запису', '/login');
  assert.deepEqual(await localData(), original);
  console.log('PASS — moderation queue pagination and counts, filters and search, private cover, direct reload, role isolation, reason, approval/rejection, retry UUID, stale submission, updated history and queue, account change and no legacy reads.');

  const chatPath = `/messages?bookingId=${encodeURIComponent(created.id)}`;
  await navigate('/messages');
  await visible('Вхід до облікового запису', '/login');
  await type({ 'login-email': 'buyer@example.test', 'login-password': password });
  await visible('Діалогів поки немає', '/messages');
  const bookingChat = { id: 'synthetic-booking-chat', dish_id: created.dish_id, booking_id: created.id,
    buyer_id: created.buyer_id, seller_id: created.seller_id, created_at: created.created_at, updated_at: created.updated_at };
  chatRows.set(bookingChat.id, bookingChat);
  for (let index = 0; index < 55; index++) {
    const buyerSent = index % 2 === 0;
    const date = new Date(Date.now() - (100 - index) * 1000).toISOString();
    chatMessages.push({ id: `history-${String(index).padStart(2, '0')}`, conversation_id: bookingChat.id,
      sender_id: buyerSent ? bookingChat.buyer_id : bookingChat.seller_id,
      recipient_id: buyerSent ? bookingChat.seller_id : bookingChat.buyer_id,
      sender_name: 'Відправник', recipient_name: 'Одержувач', body: `Синтетична репліка №${index}`, request_id: null,
      created_at: date, updated_at: date, is_read: index === 54 ? null : false, read_at: null });
  }
  await navigate('/messages');
  await waitFor(() => evaluate(`Boolean(document.querySelector('main [aria-label="Непрочитаних повідомлень: 27"]'))`), 'server unread count in the inbox');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 812, deviceScaleFactor: 1, mobile: true });
  await evaluate(`document.querySelector('button[aria-label="Відкрити меню"]').click()`);
  assert.equal(await evaluate(`Boolean([...document.querySelectorAll('header a[href="/messages"]')].find(link => link.offsetWidth > 0))`), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await navigate(`/my-bookings?bookingId=${encodeURIComponent(created.id)}`);
  await visible(created.reference, '/my-bookings');
  await evaluate(`document.querySelector('main article a[href^="/messages"]').click()`);
  await visible('Синтетична репліка №54', '/messages');
  assert.equal(await evaluate('location.pathname + location.search'), chatPath);
  await visible('Стан прочитання невідомий', '/messages');
  assert.equal(openedChats.length, 0);
  await waitFor(() => evaluate(`!document.querySelector('main [aria-label^="Непрочитаних повідомлень"]')`), 'unread state cleared after server acknowledges');
  assert.equal(chatMessages.filter(row => row.recipient_id === created.buyer_id && row.is_read === true).length, 27);
  assert.equal(await evaluate(`document.querySelector('[role="log"]').innerText.includes('Синтетична репліка №0')`), false);
  await click('Раніші повідомлення');
  await visible('Синтетична репліка №0', '/messages');
  assert.equal(await evaluate(`document.querySelector('[role="log"]').innerText.match(/Синтетична репліка №[0-9]+/g).length`), 55);

  const sendChat = () => evaluate(`document.querySelector('main button[type="submit"]').click()`);
  await type({ message: 'Повідомлення з втраченою відповіддю' }, 0);
  loseChatReply = true;
  await sendChat();
  await visible('Не вдалося отримати відповідь сервера.', '/messages');
  assert.equal(await evaluate('document.getElementById("message").disabled'), true);
  assert.equal(await evaluate(`document.querySelector('[role="log"]').innerText.includes('Повідомлення з втраченою відповіддю')`), false);
  await sendChat();
  await visible('Повідомлення з втраченою відповіддю', '/messages');
  assert.deepEqual(chatSends[0], chatSends[1]);
  assert.equal(chatMessages.filter(row => row.request_id === chatSends[0].p_request_id).length, 1);
  await visible('Надіслано', '/messages');

  const pageTime = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await waitFor(async () => {
    try { return (await evaluate('performance.timeOrigin')) !== pageTime; } catch { return false; }
  }, 'message page reload');
  await visible('Повідомлення з втраченою відповіддю', '/messages');
  assert.equal(await evaluate('location.pathname + location.search'), chatPath);
  await changeAccount('cook');
  await waitFor(() => evaluate(`Boolean(document.querySelector('main header a[href^="/orders?bookingId="]'))`), 'same booking conversation for cook');
  await waitFor(() => chatMessages.some(row => row.request_id === chatSends[0].p_request_id && row.is_read), 'cook acknowledges the buyer message');
  assert.equal(chatRows.size, 1);
  await changeAccount('buyer');
  await visible('Прочитано', '/messages');

  const chatDish = dishRow('synthetic-message-dish', 'Страва для загальних питань');
  catalogRows = [chatDish];
  await navigate(`/dishes/${chatDish.id}`);
  await visible('Написати продавцеві', `/dishes/${chatDish.id}`);
  await evaluate(`document.querySelector('main a[href^="/messages?dish="]').click()`);
  await visible('Почніть діалог про цю страву.', '/messages');
  await type({ message: 'Окреме загальне питання' }, 0);
  await sendChat();
  await visible('Окреме загальне питання', '/messages');
  assert.equal(chatRows.size, 2);
  assert.equal(openedChats.every(input => !('p_booking_id' in input)), true);
  await waitFor(() => evaluate(`document.querySelector('main aside li a')?.getAttribute('href')?.includes('dish=')`), 'newest general conversation sorts first in its peer group');
  assert.equal(await evaluate(`document.querySelector('[role="log"]').innerText.includes('Синтетична репліка')`), false);

  const delayedChat = Promise.withResolvers();
  heldChatHistory = { ...delayedChat, requested: false, release: delayedChat.resolve };
  await navigate(chatPath);
  await waitFor(() => heldChatHistory.requested, 'previous account has a history read in progress');
  await changeAccount('buyer-alt');
  await visible('Діалог цієї заявки недоступний', '/messages');
  heldChatHistory.release();
  assert.equal(await evaluate(`Boolean(document.querySelector('[role="log"]')) || document.body.innerText.includes('Синтетична репліка')`), false);
  const strangerSend = await rpc(identities.get('buyer-alt'), 'send_message', { p_conversation_id: bookingChat.id,
    p_body: 'Сторонній запит', p_request_id: crypto.randomUUID() });
  assert.equal(strangerSend.status, 403);
  await strangerSend.json();
  assert.deepEqual(await evaluate('window.localModerationReads'), []);
  assert.equal(await evaluate(`Object.keys(sessionStorage).some(key => key.startsWith('food_sharing_expanded_message_groups_v1:'))`), false);
  assert.deepEqual(await localData(), original);
  console.log('PASS — messaging empty inbox, booking and dish links, shared participants, read receipts and counts, cursor history, retry UUID, sorting, F5, mobile navigation, account change and RLS-shaped isolation.');

  await navigate('/notifications');
  await visible('Поки немає сповіщень.', '/notifications');
  const noticeDate = new Date().toISOString();
  function addNotice(id, recipientId, title, fields = {}) {
    noticeRows.push({ id, recipient_id: recipientId, kind: 'legacy', title, body: 'Синтетична подія',
      event_key: 'synthetic:' + id, created_at: noticeDate, updated_at: noticeDate, is_read: false, read_at: null,
      dish_id: null, dish_title: null, booking_id: null, booking_reference: null, conversation_id: null, message_id: null,
      booking: null, conversation: null, dish: null, ...fields });
  }
  const dates = [0, 1].map(offset => new Date(Date.now() - (offset + 1) * 10000).toISOString());
  for (let index = 0; index < 65; index++) {
    const label = String(index).padStart(2, '0');
    addNotice('test-notice-' + label, created.buyer_id, 'Сповіщення №' + label, { created_at: dates[Number(index >= 34)] });
  }
  addNotice('test-booking-notice', created.buyer_id, 'Синтетичне бронювання', { kind: 'booking_created',
    booking_id: created.id, booking: created, dish_id: created.dish_id, booking_reference: created.reference });
  const generalThread = [...chatRows.values()].find(row => row.booking_id === null && row.dish_id === chatDish.id);
  addNotice('test-message-notice', cookId, 'Синтетичний діалог', { kind: 'message_received',
    dish_id: chatDish.id, dish_title: chatDish.title, conversation_id: generalThread.id, conversation: generalThread, dish: chatDish });
  addNotice('test-moderation-notice', cookId, 'Синтетичне рішення модерації', { kind: 'dish_approved',
    dish_id: chatDish.id, dish_title: chatDish.title, dish: chatDish, created_at: dates[1] });
  addNotice('test-expiration-notice', cookId, 'Синтетичний термін придатності', { kind: 'dish_expiring',
    dish_id: chatDish.id, dish_title: chatDish.title, dish: chatDish });
  addNotice('test-review-notice', cookId, 'Синтетичний відгук', { kind: 'review', dish_id: chatDish.id,
    booking_id: 'test-review-booking', booking: { ...created, id: 'test-review-booking', dish_id: chatDish.id }, dish: chatDish });
  addNotice('test-secret-notice', identities.get('moderator').user.id, 'Сповіщення іншого акаунта');
  failNoticeRead = true;
  await changeAccount('buyer');
  await visible('Не вдалося завантажити сповіщення.', '/notifications');
  await click('Спробувати ще раз');
  const noticeCount = count => waitFor(() => evaluate(`Boolean(document.querySelector('[aria-label="Непрочитаних сповіщень: ${count}"]'))`), 'exact unread notice count ' + count);
  const noticeTitles = () => evaluate(`[...document.querySelectorAll('main article h2')].map(element => element.textContent)`);
  const noticeAction = (title, action, selector = 'button') => evaluate(`[...[...document.querySelectorAll('main article')]
    .find(row => row.querySelector('h2').textContent === ${JSON.stringify(title)}).querySelectorAll(${JSON.stringify(selector)})]
    .find(element => element.textContent.trim() === ${JSON.stringify(action)}).click()`);
  await noticeCount(66);
  assert.equal((await noticeTitles()).length, 30);
  assert.equal((await noticeTitles())[0], 'Синтетичне бронювання');
  await click('Старіші сповіщення');
  await visible('Сповіщення №58', '/notifications');
  await click('Старіші сповіщення');
  await visible('Сповіщення №64', '/notifications');
  assert.equal(new Set(await noticeTitles()).size, 66);
  assert.equal((await noticeTitles()).at(-1), 'Сповіщення №64');
  loseNoticeMarkReply = true;
  await noticeAction('Сповіщення №64', 'Позначити прочитаним');
  await visible('Не вдалося зберегти стан сповіщення.', '/notifications');
  await noticeAction('Сповіщення №64', 'Позначити прочитаним');
  await noticeCount(65);
  assert.deepEqual(noticeMarks[0], noticeMarks[1]);
  await click('Бронювання');
  await waitFor(async () => (await noticeTitles()).length === 1, 'filter only booking notices');
  await noticeAction('Синтетичне бронювання', 'Перейти до заявки', 'a');
  await visible(created.reference, '/my-bookings');
  assert.equal(await evaluate('new URLSearchParams(location.search).get("bookingId")'), created.id);
  await navigate('/notifications');
  await noticeCount(64);
  await click('Позначити всі як прочитані');
  await noticeCount(0);
  assert.deepEqual(noticeMarks.at(-1)[1], {});
  assert.equal(noticeRows.find(row => row.id === 'test-message-notice').is_read, false);
  await click('Непрочитані (0)');
  await visible('Непрочитаних сповіщень немає.', '/notifications');
  const noticePageTime = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await waitFor(async () => {
    try { return (await evaluate('performance.timeOrigin')) !== noticePageTime; } catch { return false; }
  }, 'notification page reload');
  await noticeCount(0);
  assert.equal(await evaluate('location.pathname'), '/notifications');

  await changeAccount('cook');
  await noticeCount(4);
  assert.deepEqual(expirationRefreshes, [cookId]);
  assert.equal(await evaluate(`Boolean(document.querySelector('main a[href="/my-dishes/${chatDish.id}/edit"]'))`), true);
  assert.equal(await evaluate(`Boolean(document.querySelector('main a[href="/dishes/${chatDish.id}#reviews"]'))`), true);
  assert.equal(await evaluate(`Boolean(document.querySelector('main a[href="/orders?bookingId=test-review-booking"]'))`), true);
  await click('Модерація');
  await waitFor(async () => (await noticeTitles()).join() === 'Синтетичне рішення модерації', 'moderation notification filter');
  await click('Повідомлення');
  await visible('Синтетичний діалог', '/notifications');
  await noticeAction('Синтетичний діалог', 'Відкрити діалог', 'a');
  await visible('Окреме загальне питання', '/messages');
  await cdp('Emulation.setDeviceMetricsOverride', { width: 390, height: 812, deviceScaleFactor: 1, mobile: true });
  await evaluate(`document.querySelector('button[aria-label="Відкрити меню"]').click()`);
  assert.equal(await evaluate(`[...document.querySelectorAll('header a[href="/notifications"]')].some(link => link.offsetWidth > 0)`), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  const delayedNotice = Promise.withResolvers();
  heldNoticeRead = { ...delayedNotice, requested: false, release: delayedNotice.resolve };
  await navigate('/notifications');
  await waitFor(() => heldNoticeRead.requested, 'previous account has a notification read in progress');
  await changeAccount('moderator');
  await visible('Сповіщення іншого акаунта', '/notifications');
  heldNoticeRead.release();
  assert.deepEqual(await noticeTitles(), ['Сповіщення іншого акаунта']);
  assert.deepEqual(await evaluate('window.localModerationReads'), []);
  assert.deepEqual(await localData(), original);
  await signOut();
  await visible('Вхід до облікового запису', '/login');
  await navigate('/notifications');
  await visible('Вхід до облікового запису', '/login');
  console.log('PASS — notifications empty and error states, pagination with ties, exact unread totals, filters, single retry and bulk mark, deep links, role menus, F5, account change, logout and local storage isolation.');

  reviewFeed = [];
  const reviewPath = '/review/' + readyToReceive.id;
  const reviewedDishPath = '/dishes/' + receivedDish.id;
  const historyDish = dishRow('public-review-history', 'Страва з історією відгуків');
  catalogRows = [receivedDish, historyDish];
  await navigate(reviewedDishPath + '#reviews');
  await visible('Ще немає відгуків про цю страву.', reviewedDishPath);
  await visible('Ще немає оцінок', reviewedDishPath);
  assert.equal(await evaluate('document.activeElement.id'), 'reviews');
  await navigate(reviewPath);
  await visible('Вхід до облікового запису', '/login');
  await type({ 'login-email': 'buyer@example.test', 'login-password': password });
  await visible('Залишити відгук', reviewPath);
  await navigate('/review/' + tooLate.id);
  await visible('Відгук можна залишити після отримання страви.', '/review/' + tooLate.id);
  for (const [role, bookingId, status] of [
    ['buyer', tooLate.id, 400], ['buyer-alt', readyToReceive.id, 403], ['cook', readyToReceive.id, 403],
  ]) {
    const response = await rpc(identities.get(role), 'create_review', {
      p_booking_id: bookingId, p_quality: 5, p_freshness: 5, p_body: 'Недопустимий відгук',
    });
    assert.equal(response.status, status);
    await response.json();
  }
  await navigate('/my-bookings?bookingId=' + readyToReceive.id);
  await visible(readyToReceive.reference, '/my-bookings');
  await evaluate(`document.querySelector('main a[href="${reviewPath}"]').click()`);
  await visible('Залишити відгук', reviewPath);
  await click('Опублікувати відгук');
  await visible('Напишіть коментар до 1000 символів.', reviewPath);
  assert.equal(reviewWrites.length, 0);
  await evaluate(`document.querySelector('[aria-label="Якість страви: 4 з 5"]').click();
    document.querySelector('[aria-label="Свіжість страви: 3 з 5"]').click();`);
  await type({ 'review-comment': '  Відгук після втрати відповіді  ' }, 0);
  loseReviewReply = true;
  await evaluate(`for (let index = 0; index < 2; index++) document.querySelector('main button[type="submit"]').click()`);
  await visible('Повторити публікацію', reviewPath);
  assert.equal(reviewWrites.length, 1);
  assert.equal(await evaluate(`document.querySelector('#review-comment').disabled`), true);
  await click('Повторити публікацію');
  await visible('Відгук збережено.', reviewedDishPath);
  await visible('Рейтинг страви: ★ 3,5 · 1 відгук', reviewedDishPath);
  await visible('Якість: 4 · Свіжість: 3', reviewedDishPath);
  assert.equal(await evaluate(`location.hash === '#reviews' && document.activeElement.id === 'reviews'`), true);
  assert.equal(reviewFeed.length, 1);
  assert.deepEqual(reviewWrites[0], reviewWrites[1]);
  assert.equal(noticeRows.filter(row => row.event_key === 'review:' + reviewFeed[0].id).length, 1);
  await navigate('/profile');
  await visible('Відгук після втрати відповіді', '/profile');
  await navigate('/my-bookings?bookingId=' + readyToReceive.id);
  await visible('Переглянути відгук', '/my-bookings');
  await evaluate(`document.querySelector('main a[href="${reviewPath}"]').click()`);
  await visible('Відгук для цього бронювання вже існує.', reviewPath);
  const reviewPageTime = await evaluate('performance.timeOrigin');
  await cdp('Page.reload');
  await waitFor(async () => {
    try { return (await evaluate('performance.timeOrigin')) !== reviewPageTime; } catch { return false; }
  }, 'written review reload');
  await visible('Відгук після втрати відповіді', reviewPath);
  const delayedReview = Promise.withResolvers();
  heldReviewLookup = { ...delayedReview, requested: false, release: delayedReview.resolve };
  await navigate(reviewPath);
  await waitFor(() => heldReviewLookup.requested, 'previous account has a review read in progress');
  await changeAccount('buyer-alt');
  await visible('Бронювання не знайдено або недоступне.', reviewPath);
  heldReviewLookup.release();
  assert.equal(await evaluate(`document.body.innerText.includes('Відгук після втрати відповіді')`), false);
  await changeAccount('cook');
  await visible('Доступ обмежено', reviewPath);
  await navigate('/notifications');
  await visible('Новий відгук', '/notifications');
  await noticeAction('Новий відгук', 'Переглянути страву', 'a');
  await visible('Відгук після втрати відповіді', reviewedDishPath);
  assert.equal(await evaluate('location.hash'), '#reviews');
  receivedDish.deleted_at = new Date().toISOString();
  await navigate('/profile');
  await visible('Відгук після втрати відповіді', '/profile');
  await visible('Отримано відгуків: 1', '/profile');
  await changeAccount('buyer');
  await navigate(reviewPath);
  await visible('Відгук після втрати відповіді', reviewPath);
  assert.equal(await evaluate(`Boolean(document.querySelector('main a[href$="#reviews"]'))`), false);
  await signOut();
  await visible('Вхід до облікового запису', '/login');
  await navigate(reviewedDishPath + '#reviews');
  await visible('Страву не знайдено', reviewedDishPath);

  const noDate = 61;
  for (let index = 0; index <= noDate + 1; index++) {
    const label = String(index).padStart(2, '0');
    reviewFeed.push({ ...reviewFeed[0], id: 'history-' + label, dish_id: historyDish.id, body: 'Публічний відгук №' + label,
      created_at: index === noDate ? null : '2026-11-28T12:00:00.123456+00:00',
      hidden_at: index === noDate + 1 ? new Date().toISOString() : null });
  }
  const historyDishPath = '/dishes/' + historyDish.id;
  await navigate(historyDishPath + '#reviews');
  await visible('Відгуки покупців (62)', historyDishPath);
  assert.equal(await evaluate(`document.querySelectorAll('#reviews article').length`), 6);
  assert.equal(await evaluate(`document.querySelector('#reviews article time').dateTime`), '2026-11-28T12:00:00.123456+00:00');
  await click('Показати всі відгуки (62)');
  await visible('Публічний відгук №61', historyDishPath);
  assert.equal(await evaluate(`document.querySelectorAll('#reviews article').length`), 62);
  assert.equal(await evaluate(`document.body.innerText.includes('Публічний відгук №62')`), false);
  assert.deepEqual(publicReviewOffsets.filter(([id]) => id === historyDish.id).map(([, offset]) => offset), [0, 6, 56]);
  await click('Згорнути');
  assert.equal(await evaluate(`document.querySelectorAll('#reviews article').length`), 6);
  assert.deepEqual(await evaluate('window.localModerationReads'), []);
  assert.deepEqual(await localData(), original);
  console.log('PASS — reviews shared form, buyer and booking eligibility, idempotent retry, public and private views, ratings, profile history, notices, paging, F5, archive and account isolation.');
} finally {
  for (const hold of heldProfiles.values()) hold.release();
  heldProfileWrite?.release();
  heldProfileActivity?.release();
  heldReviewPage?.release();
  heldBookingRead?.release();
  heldBookingWrite?.release();
  heldModerationRead?.release();
  heldChatHistory?.release();
  heldNoticeRead?.release();
  heldReviewLookup?.release();
  socket?.close();
  browser?.kill();
  await app.close();
  const resolved = await realpath(profile);
  if (dirname(resolved) === temp && resolved === profile) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}
