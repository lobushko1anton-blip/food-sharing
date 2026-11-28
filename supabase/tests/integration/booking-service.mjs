import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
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
const password = randomUUID();
const emails = ['seller', 'buyer', 'other-buyer', 'moderator'].map(role => `fs-booking-service-${role}-${runId}@example.test`);
const fixtureUsers = `select id from auth.users where email in (${emails.map(email => `'${email}'`).join(', ')})`;
const prefix = `booking-service-${runId}-`;
const fixtureDishes = `select id from public.dishes where starts_with(id, '${prefix}') and owner_id in (${fixtureUsers})`;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkS0AAAAASUVORK5CYII=', 'base64',
);

const vite = await createServer({
  configFile: false, envFile: false, optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, watch: null },
});

function sql(statement) {
  return execFileSync('docker', psql, { input: statement, encoding: 'utf8', timeout: 20_000 }).trim();
}

function localClient() {
  let discardNextCreation = false;
  const client = createClient(origin, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      const target = new URL(url instanceof Request ? url.url : url);
      assert.equal(target.origin, origin);
      const response = await fetch(url, { ...init, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(25_000) });
      if (discardNextCreation && target.pathname === '/rest/v1/rpc/create_booking' && response.ok) {
        discardNextCreation = false;
        await response.body.cancel();
        throw new TypeError('Simulated lost response after PostgreSQL committed');
      }
      return response;
    } },
  });
  return { client, discardNextCreation: () => { discardNextCreation = true; } };
}

async function signUp(index, role) {
  const fixture = localClient();
  const { data, error } = await fixture.client.auth.signUp({
    email: emails[index], password, options: { data: { name: `Test ${role}`, role } },
  });
  assert.ok(data.session && !error, `Local Auth needs a session (code ${error?.code ?? 'email confirmation'})`);
  assert.match(data.user.id, /^[a-f0-9-]{36}$/);
  return { ...fixture, id: data.user.id };
}

function seedDish(label, owner, portions, status = 'published', expires = '1 day', archived = false) {
  const id = prefix + label;
  sql(`with code as (select nextval('private.dish_public_code_seq')::text as n)
    insert into public.dishes (id, public_code, owner_id, title, description, category, ingredients,
      location, pickup_address, latitude, longitude, price, portions_available, status, expires_at, deleted_at)
    select '${id}', 'FS-D-' || lpad(n, greatest(6, length(n)), '0'), '${owner}', 'Soup', 'Fresh', 'Soup',
      array['potato'], 'Pickup', '{"locality":"Kharkiv"}', 50, 36, 12.5, ${portions},
      '${status}', now() + interval '${expires}', ${archived ? 'now()' : 'null'} from code;`);
  return id;
}

const stock = dishId => Number(sql(`select portions_available from public.dishes where id = '${dishId}';`));
const codeIs = code => error => error.name === 'SupabaseBookingError' && error.code === code;
let sellerDishes;
let checks = 0;

async function check(label, run) {
  await run();
  console.log(`ok ${++checks} - ${label}`);
}

async function raceForLastPortion(dishId, start) {
  const holder = spawn('docker', psql, { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(holder, 'close').then(([code]) => code);
  const locked = new Promise(resolve => {
    let output = '';
    holder.stdout.on('data', chunk => {
      output += chunk.toString();
      if (output.includes('bookings-service-locked')) resolve();
    });
  });
  let requests;
  let bothWaiting = false;
  holder.stdin.write(`begin; select id from public.dishes where id = '${dishId}' for update; select 'bookings-service-locked';\n`);
  try {
    await Promise.race([
      locked,
      closed.then(code => { throw new Error(`Lock holder exited early (${code})`); }),
      delay(10_000, undefined, { ref: false }).then(() => { throw new Error('Timed out obtaining the test lock'); }),
    ]);
    requests = Promise.allSettled(start());
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      await delay(150);
      const waiting = Number(sql(`select count(*) from pg_stat_activity where datname = current_database()
        and wait_event_type = 'Lock' and strpos(query, 'create_booking') > 0;`));
      if (waiting >= 2) {
        bothWaiting = true;
        break;
      }
    }
  } finally {
    if (holder.exitCode === null) holder.stdin.end('rollback;\n');
    assert.equal(await closed, 0, 'Lock holder rolled back');
  }
  const outcomes = await requests;
  assert.ok(bothWaiting, 'Both SDK requests must reach PostgreSQL before the test releases the row lock');
  return outcomes;
}

try {
  const { createSupabaseBookingService } = await vite.ssrLoadModule('/src/services/supabaseBookingService.ts');
  const { createSupabaseDishService } = await vite.ssrLoadModule('/src/services/supabaseDishService.ts');
  const sellerAuth = await signUp(0, 'cook');
  const buyerAuth = await signUp(1, 'buyer');
  const otherAuth = await signUp(2, 'buyer');
  const moderatorAuth = await signUp(3, 'buyer');
  // Provision only the temporary moderator fixture. The services use normal sessions and a publishable key.
  sql(`update private.user_roles set role = 'moderator' where user_id = '${moderatorAuth.id}' and user_id in (${fixtureUsers});`);
  const seller = createSupabaseBookingService(() => sellerAuth.client);
  const buyer = createSupabaseBookingService(() => buyerAuth.client);
  const other = createSupabaseBookingService(() => otherAuth.client);
  const guestClient = localClient().client;
  const guest = createSupabaseBookingService(() => guestClient);
  sellerDishes = createSupabaseDishService(() => sellerAuth.client);
  const main = seedDish('history', sellerAuth.id, 4, 'draft');
  const photo = await sellerDishes.uploadPhoto(main, 0, new Blob([png], { type: 'image/png' }));
  await sellerDishes.setStatus(main, 'submit');
  const submission = await moderatorAuth.client.from('dishes').select('moderation_submission_id').eq('id', main).single();
  assert.ifError(submission.error);
  const approval = await moderatorAuth.client.rpc('write_dish', {
    action: 'approve', dish_id: main,
    details: { submission_id: submission.data.moderation_submission_id, request_id: randomUUID() },
  }).single();
  assert.ifError(approval.error);
  assert.equal(approval.data.status, 'published');

  const pickupAt = new Date(Date.now() + 3600_000).toISOString();
  const request = await buyer.prepareBooking({ dishId: main, portions: 2, pickupAt, comment: '  До зустрічі  ' });
  await check('No authenticated session means no private reads or mutations', async () => {
    await assert.rejects(guest.getById('example'), codeIs('unauthenticated'));
    await assert.rejects(guest.listSellerBookings(), codeIs('unauthenticated'));
    await assert.rejects(guest.createBooking(request), codeIs('unauthenticated'));
  });
  await check('Seller role cannot create a booking through the client', async () => {
    await assert.rejects(seller.createBooking(await seller.prepareBooking({ dishId: main, portions: 1 })), codeIs('forbidden'));
  });
  const initial = await buyer.createBooking(request);
  await check('Booking maps the full server snapshot and reserves exactly two portions', () => {
    assert.match(initial.reference, /^FS-[0-9A-F]{8}$/);
    assert.equal(initial.requestId, request.requestId);
    assert.equal(initial.dishId, main);
    assert.equal(initial.userId, buyerAuth.id);
    assert.equal(initial.sellerId, sellerAuth.id);
    assert.equal(initial.dishTitle, 'Soup');
    assert.equal(initial.sellerName, 'Test cook');
    assert.equal(initial.buyerName, 'Test buyer');
    assert.deepEqual(initial.pickupAddress, { locality: 'Kharkiv' });
    assert.equal(initial.location, 'Pickup');
    assert.equal(new Date(initial.pickupAt).toISOString(), pickupAt);
    assert.equal(initial.sellerComment, 'До зустрічі');
    assert.equal(initial.coverPhotoId, photo.id);
    assert.equal(initial.unitPrice, 12.5);
    assert.equal(initial.totalPrice, 25);
    assert.equal(initial.status, 'active');
    assert.equal(stock(main), 2);
  });
  await check('Buyer and seller read their shared booking details and history', async () => {
    assert.equal((await buyer.listBuyerBookings())[0]?.id, initial.id);
    assert.equal((await seller.listSellerBookings())[0]?.id, initial.id);
    assert.deepEqual(await seller.getById(initial.id), await buyer.getById(initial.id));
  });
  await check('Other user has no access to the booking, photo or status changes', async () => {
    assert.equal(await other.getById(initial.id), null);
    assert.equal(await other.downloadCoverPhoto(initial.id), null);
    assert.deepEqual(await other.listBuyerBookings(), []);
    await assert.rejects(other.cancelBooking(initial.id), codeIs('forbidden'));
  });
  await check('Authorized booking photo downloads from private Storage', async () => {
    assert.deepEqual(Buffer.from(await (await buyer.downloadCoverPhoto(initial.id)).arrayBuffer()), png);
  });
  await check('Repeat uses the same UUID and the same stock deduction', async () => {
    assert.equal((await buyer.createBooking(request)).id, initial.id);
    assert.equal(stock(main), 2);
  });
  await check('Changed input with the same UUID is rejected, including reuse under another account', async () => {
    await assert.rejects(buyer.createBooking({ ...request, portions: 1 }), codeIs('idempotency_conflict'));
    await assert.rejects(other.createBooking(request), codeIs('account_changed'));
  });
  await check('Insufficient portions and invalid pickup are separate application errors', async () => {
    await assert.rejects(buyer.createBooking(await buyer.prepareBooking({ dishId: main, portions: 3 })), codeIs('insufficient_portions'));
    await assert.rejects(buyer.createBooking(await buyer.prepareBooking({
      dishId: main, portions: 1, pickupAt: new Date(Date.now() - 60_000).toISOString(),
    })), codeIs('invalid_pickup'));
  });

  const lossDish = seedDish('lost-response', sellerAuth.id, 1);
  const uncertain = await buyer.prepareBooking({ dishId: lossDish, portions: 1 });
  await check('Discarding a successful HTTP response reports an unknown outcome and retry returns the persisted booking', async () => {
    buyerAuth.discardNextCreation();
    await assert.rejects(buyer.createBooking(uncertain), { code: 'network_error', outcomeUnknown: true });
    const stored = sql(`select id from public.bookings where dish_id = '${lossDish}' and request_id = '${uncertain.requestId}';`);
    assert.ok(stored);
    assert.equal((await buyer.createBooking(uncertain)).id, stored);
    assert.equal(stock(lossDish), 0);
  });
  const race = seedDish('race', sellerAuth.id, 1);
  const buyerRequest = await buyer.prepareBooking({ dishId: race, portions: 1 });
  const otherRequest = await other.prepareBooking({ dishId: race, portions: 1 });
  await check('Two overlapping SDK requests cannot both take the last portion', async () => {
    const outcomes = await raceForLastPortion(race, () => [buyer.createBooking(buyerRequest), other.createBooking(otherRequest)]);
    assert.equal(outcomes.filter(result => result.status === 'fulfilled').length, 1);
    assert.equal(outcomes.find(result => result.status === 'rejected').reason.code, 'insufficient_portions');
    assert.equal(stock(race), 0);
  });

  const expired = seedDish('expired', sellerAuth.id, 1, 'published', '-1 hour');
  const archived = seedDish('archived', sellerAuth.id, 1, 'published', '1 day', true);
  for (const [label, dishId] of [['Expired', expired], ['Archived', archived]]) {
    await check(`${label} dish cannot be booked`, async () => {
      await assert.rejects(buyer.createBooking(await buyer.prepareBooking({ dishId, portions: 1 })), codeIs('dish_unavailable'));
    });
  }
  const late = await buyer.createBooking(await buyer.prepareBooking({ dishId: main, portions: 1 }));
  const received = await seller.confirmReceived(initial.id);
  await check('Seller confirms receipt with server time and no claimed physical handoff', () => {
    assert.equal(received.status, 'received');
    assert.ok(received.receivedAt);
    assert.equal(received.handedOffAt, null);
  });
  await check('Received booking cannot be cancelled by the buyer', () => {
    return assert.rejects(buyer.cancelBooking(initial.id), codeIs('invalid_transition'));
  });
  await sellerDishes.archive(main);
  await check('Archive preserves booking details and photo ID while Storage access falls back to null', async () => {
    const history = await seller.getById(initial.id);
    assert.equal(history.coverPhotoId, photo.id);
    assert.equal(history.totalPrice, initial.totalPrice);
    assert.equal(history.dishTitle, initial.dishTitle);
    assert.equal(await seller.downloadCoverPhoto(initial.id), null);
    assert.equal(await buyer.downloadCoverPhoto(initial.id), null);
  });
  sql(`update public.dishes set expires_at = now() - interval '1 second' where id = '${main}' and id in (${fixtureDishes});`);
  await check('First confirmation after expiry is denied, but repeating a saved receipt keeps its original time', async () => {
    await assert.rejects(seller.confirmReceived(late.id), codeIs('handoff_deadline'));
    assert.equal((await seller.confirmReceived(received.id)).receivedAt, received.receivedAt);
  });
  await check('An expired booking can be cancelled without a second stock return on retry', async () => {
    const before = stock(main);
    const cancelled = await buyer.cancelBooking(late.id);
    assert.equal(cancelled.status, 'cancelled');
    assert.ok(cancelled.cancelledAt);
    assert.equal((await buyer.cancelBooking(late.id)).cancelledAt, cancelled.cancelledAt);
    assert.equal(stock(main), before + 1);
  });
} finally {
  try {
    if (sellerDishes) {
      const uploaded = JSON.parse(sql(`select coalesce(jsonb_agg(jsonb_build_object(
        'id', photo.id, 'dishId', photo.dish_id, 'storagePath', photo.storage_path, 'removedAt', photo.removed_at
      )), '[]'::jsonb) from public.dish_photos photo join storage.objects object
        on object.bucket_id = 'dish-photos' and object.name = photo.storage_path where photo.dish_id in (${fixtureDishes});`));
      // Reopen only disposable fixtures so their normal owner APIs can remove the bytes.
      for (const photo of uploaded) {
        sql(`update public.dishes set deleted_at = null, status = 'draft' where id = '${photo.dishId}' and id in (${fixtureDishes});`);
        if (photo.removedAt) await sellerDishes.deleteDetachedPhoto(photo);
        else await sellerDishes.deletePhoto(photo.dishId, photo.id);
      }
    }
    sql(`begin;
      do $cleanup$ begin
        if exists (select from storage.objects where bucket_id = 'dish-photos'
          and split_part(name, '/', 1) in (select id::text from auth.users where id in (${fixtureUsers})))
        then raise exception 'Fixture Storage objects were not removed'; end if;
      end; $cleanup$;
      ${deleteMessagingFixtures(fixtureDishes)}
      delete from public.bookings where dish_id in (${fixtureDishes});
      delete from public.dish_photos where dish_id in (${fixtureDishes});
      delete from public.dishes where id in (${fixtureDishes});
      delete from auth.users where id in (${fixtureUsers});
      commit;`);
    assert.equal(sql(`select count(*) from public.bookings where starts_with(dish_id, '${prefix}');`), '0');
    assert.equal(sql(`select count(*) from public.dishes where starts_with(id, '${prefix}');`), '0');
    assert.equal(sql(`select count(*) from auth.users where id in (${fixtureUsers});`), '0');
  } finally {
    await vite.close();
  }
}

console.log(`${checks} booking service checks passed. Temporary records and Storage files removed.`);
