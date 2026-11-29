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
const identities = new Map(['buyer', 'cook', 'moderator'].map((role, index) => {
  const id = `00000000-0000-4000-8000-00000000000${index + 1}`;
  const user = { id, email: `${role}@example.test`, role: 'authenticated', aud: 'authenticated', user_metadata: { role: 'moderator' } };
  const payload = { sub: id, iat: timestamp, exp: timestamp + 3600, role: 'authenticated' };
  const jwtPart = data => Buffer.from(JSON.stringify(data)).toString('base64url');
  const session = { user, access_token: `${jwtPart({ alg: 'HS256' })}.${jwtPart(payload)}.fixture`,
    refresh_token: `synthetic-refresh-${role}`, expires_in: 3600, expires_at: payload.exp, token_type: 'bearer' };
  return [role, { role, user, session }];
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
const app = await createServer({
  configFile: false,
  envFile: false,
  plugins: [react(), {
    name: 'auth-loopback-fixtures',
    configureServer(server) { server.middlewares.use(simulateAuth); },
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
      const rows = catalogRows.filter(row => row.status === 'published' && !row.deleted_at);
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
      return json(response, [{ seller_id: cookId, seller_display_name: 'Публічний Кухар',
        ...(profileActivityFixture?.rating ?? { rating: 4.5, review_count: 2 }) }]);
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
    switch (url.pathname) {
      case '/rest/v1/bookings': {
        const party = role === 'cook' ? 'seller_id' : 'buyer_id';
        assert.notEqual(role, 'moderator');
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
      case '/rest/v1/reviews': {
        assert.notEqual(role, 'moderator');
        const party = role === 'cook' ? 'seller_id' : 'buyer_id';
        assert.equal(url.searchParams.get(party), `eq.${user.id}`);
        if (request.method === 'HEAD') {
          assert.equal(role, 'buyer');
          return profileCount(request, response, profileActivityFixture?.written ?? 0);
        }
        assert.equal(request.method, 'GET');
        const offset = Number(url.searchParams.get('offset'));
        const limit = Number(url.searchParams.get('limit'));
        assert.equal(limit, offset === 0 ? 7 : 51);
        assert.equal(url.searchParams.get('order'), 'created_at.desc.nullslast,id.asc');
        if (role === 'cook') assert.equal(url.searchParams.get('hidden_at'), 'is.null');
        if (profileActivityFixture) profileReviewReads.push({ role, offset });
        let rows = profileActivityFixture?.reviews[role] ?? [];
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
      case '/rest/v1/moderation_decisions': {
        assert.equal(role, 'moderator');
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
        assert.equal(role, 'cook');
        assert.equal(url.searchParams.get('owner_id'), `eq.${user.id}`);
        const id = url.searchParams.get('id');
        const rows = [...cookRows.values()].filter(row => row.owner_id === user.id && !row.deleted_at
          && (!id || id === `eq.${row.id}`));
        return json(response, rows.map(row => ({ ...row, dish_photos: row.dish_photos.filter(photo => !photo.removed_at) })));
      }
      case '/rest/v1/rpc/write_dish': {
        assert.equal(role, 'cook');
        const { action, dish_id: id, details } = await readJson(request);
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
    food_sharing_registered_users_v1: JSON.stringify([{ id: 'local-id', password }]) };
  await evaluate(`Object.entries(${JSON.stringify(original)}).forEach(([key,value]) => localStorage.setItem(key,value))`);
  await type({ 'login-email': 'cook@example.test', 'login-password': password }, 2);
  await visible('Розділ ще не підключено', '/orders');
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
  await visible('Розділ ще не підключено', '/moderation');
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

  await navigate('/map');
  await visible('2 на мапі', '/map');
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
  await cdp('Emulation.setDeviceMetricsOverride', { width: 375, height: 812, deviceScaleFactor: 1, mobile: true });
  await waitFor(() => evaluate(`[...document.querySelectorAll('[role="dialog"]')].some(dialog => dialog.offsetWidth > 0)`),
    'selected dish dock at a mobile width');
  assert.equal(await evaluate('document.documentElement.scrollWidth <= window.innerWidth'), true);
  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });

  await navigate('/dishes/fixture-draft');
  await visible('Страву не знайдено', '/dishes/fixture-draft');
  await navigate('/dishes/fixture-archived');
  await visible('Страву не знайдено', '/dishes/fixture-archived');
  await navigate('/dishes/fixture-near');
  await visible('Бронювання ще не підключено', '/dishes/fixture-near');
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
  await visible('Бронювання ще не підключено', '/dishes/fixture-near');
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
} finally {
  for (const hold of heldProfiles.values()) hold.release();
  heldProfileWrite?.release();
  heldProfileActivity?.release();
  heldReviewPage?.release();
  socket?.close();
  browser?.kill();
  await app.close();
  const resolved = await realpath(profile);
  if (dirname(resolved) === temp && resolved === profile) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}
