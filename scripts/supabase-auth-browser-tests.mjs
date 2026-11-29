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
let expectedRedirect;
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

async function simulateAuth(request, response, next) {
  const url = new URL(request.url, 'http://127.0.0.1');
  if (!/^\/(?:auth|rest)\/v1\//.test(url.pathname)) return next();
  try {
    if (url.pathname === '/auth/v1/token' || url.pathname === '/auth/v1/signup') {
      let raw = '';
      for await (const chunk of request) raw += chunk;
      const data = JSON.parse(raw);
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
      case '/auth/v1/user': return json(response, user);
      case '/auth/v1/logout': return failLogout ? json(response, { msg: 'Fixture logout failure' }, 400) : json(response, null, 204);
      case '/rest/v1/rpc/get_my_role': return json(response, role);
      case '/rest/v1/profiles': {
        assert.equal(url.searchParams.get('id'), `eq.${user.id}`);
        const hold = heldProfiles.get(role);
        if (hold) {
          hold.requested = true;
          await hold.promise;
        }
        return json(response, [{ first_name: role, last_name: null, display_name: `Profile ${role}`, avatar_url: null }]);
      }
      case '/rest/v1/profile_private': {
        assert.equal(url.searchParams.get('user_id'), `eq.${user.id}`);
        return json(response, [{ bio: `Private profile ${role}`, address: null, latitude: null, longitude: null }]);
      }
      default: return json(response, { msg: 'Unexpected fixture request' }, 404);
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
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    for (const [id, value] of Object.entries(${JSON.stringify(fields)})) {
      const input = document.getElementById(id);
      set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
    }
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    })()`);
    await evaluate(`for (let index = 0; index < ${count}; index++) document.querySelector('button[type=submit]').click()`);
  };
  const registration = { 'register-name': 'Fixture', 'register-email': 'buyer@example.test',
    'register-password': password, 'register-confirm': password };
  const signOut = () => evaluate(`document.querySelector('button[aria-label="Вийти"]').click()`);
  const localData = () => evaluate(`Object.fromEntries(Object.entries(localStorage).filter(([key]) => key.startsWith('food_sharing_') && key !== 'food_sharing_supabase_theme'))`);

  await cdp('Emulation.setDeviceMetricsOverride', { width: 1440, height: 900, deviceScaleFactor: 1, mobile: false });
  await navigate('/orders?bookingId=existing');
  await visible('Вхід до облікового запису', '/login');
  const original = { food_sharing_bookings_v1: '[{"id":"old-booking","userId":"local-id"}]',
    food_sharing_current_user: '{"id":"local-id","name":"Local fixture"}', food_sharing_theme: '"dark"',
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
  assert.equal(await evaluate(`document.body.innerText.includes('Private profile buyer')`), false);
  nextProfile.release();
  await visible('Private profile moderator', '/profile');
  oldProfile.release();
  await evaluate(`new Promise(resolve => setTimeout(resolve, 100))`);
  await visible('Private profile moderator', '/profile');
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
  await visible('Private profile buyer', '/profile');
  assert.deepEqual(await localData(), original);
  console.log('PASS — browser auth, route guards, email callback, logout failure, session reload, account switch, and untouched local records.');
} finally {
  for (const hold of heldProfiles.values()) hold.release();
  socket?.close();
  browser?.kill();
  await app.close();
  const resolved = await realpath(profile);
  if (dirname(resolved) === temp && resolved === profile) {
    await rm(resolved, { recursive: true, force: true, maxRetries: 8, retryDelay: 200 });
  }
}
