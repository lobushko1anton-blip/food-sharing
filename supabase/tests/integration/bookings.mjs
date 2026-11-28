import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { deleteMessagingFixtures } from './fixture-cleanup.mjs';

const origin = 'http://127.0.0.1:54321';
const key = process.env.FOOD_SHARING_LOCAL_PUBLISHABLE_KEY;
assert.ok(key?.startsWith('sb_publishable_'), 'Use the local publishable key');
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
const emails = ['seller', 'other-seller', 'buyer', 'other-buyer', 'moderator']
  .map(role => `fs-booking-${role}-${runId}@example.test`);
const fixtureUsers = `select id from auth.users where email in (${emails.map(email => `'${email}'`).join(', ')})`;
const fixtureDishes = `select id from public.dishes where starts_with(id, 'booking-it-${runId}-') and owner_id in (${fixtureUsers})`;
let checks = 0;
let seller;
let cover;
const image = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkS0AAAAASUVORK5CYII=', 'base64',
);

function sql(statement) {
  return execFileSync('docker', psql, { input: statement, encoding: 'utf8', timeout: 20_000 }).trim();
}

function check(passed, label) {
  assert.ok(passed, label);
  console.log(`ok ${++checks} - ${label}`);
}

async function request(path, { token, method = 'GET', body, contentType = 'application/json', dropReply = false } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': contentType }),
    },
    body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
    redirect: 'error', signal: AbortSignal.timeout(25_000),
  });
  if (dropReply) {
    assert.ok(response.ok, 'The real request must finish on the server before discarding the reply');
    await response.body.cancel();
    throw new Error('Simulated transport loss before reading the booking response');
  }
  const data = response.headers.get('content-type')?.includes('application/json')
    ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { ok: response.ok, status: response.status, data };
}

async function signUp(index, role) {
  const { ok, status, data } = await request('/auth/v1/signup', {
    method: 'POST', body: { email: emails[index], password, data: { name: 'Booking API Test', role } },
  });
  assert.ok(ok && data.access_token, `Local Auth signup needs an active session (HTTP ${status})`);
  assert.match(data.user.id, /^[a-f0-9-]{36}$/);
  return { id: data.user.id, token: data.access_token };
}

const rpc = (name, token, body) => request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body });
const create = (token, dish, requestId = randomUUID(), extras) => rpc('create_booking', token, {
  p_dish_id: dish, p_portions: 1, p_request_id: requestId, ...extras,
});
const settle = (name, token, id) => rpc(name, token, { p_booking_id: id });
const history = (token, id) => request(`/rest/v1/bookings?id=eq.${encodeURIComponent(id)}`, { token });
const stock = id => Number(sql(`select portions_available from public.dishes where id = '${id}';`));
const errorsWith = (response, code) => !response.ok && response.data.code === code;
const photoPath = path => `/storage/v1/object/dish-photos/${path}`;
const download = (path, token) => request(`/storage/v1/object/authenticated/dish-photos/${path}`, { token });

function seedDish(label, owner, portions, status = 'published', expires = '1 day', archived = false) {
  const id = `booking-it-${runId}-${label}`;
  sql(`with code as (select nextval('private.dish_public_code_seq')::text as n)
    insert into public.dishes (
      id, public_code, owner_id, title, description, category, ingredients, location, latitude, longitude,
      price, portions_available, status, expires_at, deleted_at
    )
    select '${id}', 'FS-D-' || lpad(n, greatest(6, length(n)), '0'), '${owner}', 'Soup', 'Fresh', 'Soup',
      array['potato'], 'Pickup', 50, 36, 10,
      ${portions}, '${status}', now() + interval '${expires}', ${archived ? 'now()' : 'null'} from code;`);
  return id;
}

async function contendForDish(dish, functionNames, start) {
  // Hold the row from a third connection until both REST transactions are waiting on locks.
  const holder = spawn('docker', psql, { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(holder, 'close').then(([code]) => code);
  const ready = new Promise(resolve => {
    let output = '';
    holder.stdout.on('data', chunk => {
      output += chunk.toString();
      if (output.includes('booking-test-lock-ready')) resolve();
    });
  });
  let requests;
  let bothWaiting = false;
  holder.stdin.write(`begin; select id from public.dishes where id = '${dish}' for update; select 'booking-test-lock-ready';\n`);
  try {
    await Promise.race([
      ready,
      closed.then(code => { throw new Error(`Lock holder exited early (code ${code})`); }),
      delay(10_000, undefined, { ref: false }).then(() => { throw new Error('Timed out obtaining the test lock'); }),
    ]);
    requests = Promise.all(start());
    requests.catch(() => {});
    const deadline = Date.now() + 12_000;
    while (Date.now() < deadline) {
      await delay(150);
      const predicate = functionNames.map(name => `strpos(query, '${name}') > 0`).join(' or ');
      const waiting = Number(sql(`select count(*) from pg_stat_activity
        where datname = current_database() and wait_event_type = 'Lock' and (${predicate});`));
      if (waiting >= 2) {
        bothWaiting = true;
        break;
      }
    }
  } finally {
    if (holder.exitCode === null) holder.stdin.end('rollback;\n');
    assert.equal(await closed, 0, 'Lock holder rolled back');
  }
  const replies = await requests;
  assert.ok(bothWaiting, 'Both independent HTTP requests must reach PostgreSQL before the lock is released');
  return replies;
}

try {
  seller = await signUp(0, 'cook');
  const otherSeller = await signUp(1, 'cook');
  const buyer = await signUp(2, 'buyer');
  const otherBuyer = await signUp(3, 'buyer');
  const moderator = await signUp(4, 'buyer');
  sql(`update private.user_roles set role = 'moderator' where user_id = '${moderator.id}' and user_id in (${fixtureUsers});`);

  const race = seedDish('race', seller.id, 1);
  const retry = seedDish('retry', seller.id, 2, 'draft');
  const reserved = await rpc('write_dish_photo', seller.token, { action: 'add', dish_id: retry, photo_position: 0 });
  assert.ok(reserved.ok, 'Reserve the private Storage fixture');
  cover = reserved.data;
  assert.match(cover.storage_path, /^[a-f0-9-]{36}\/[a-f0-9-]{36}$/);
  assert.ok((await request(photoPath(cover.storage_path), {
    token: seller.token, method: 'POST', body: image, contentType: 'image/png',
  })).ok, 'Upload the actual Storage fixture');
  assert.ok((await rpc('write_dish_photo', seller.token, {
    action: 'confirm', dish_id: retry, photo_id: cover.id,
  })).ok);
  const submission = await rpc('write_dish', seller.token, { action: 'submit', dish_id: retry });
  assert.ok(submission.ok);
  assert.ok((await rpc('write_dish', moderator.token, {
    action: 'approve', dish_id: retry,
    details: { submission_id: submission.data.moderation_submission_id, request_id: randomUUID() },
  })).ok);
  const hidden = seedDish('hidden', seller.id, 1, 'paused');
  const expired = seedDish('expired', seller.id, 1, 'published', '-1 hour');
  const archived = seedDish('archived', seller.id, 1, 'published', '1 day', true);
  const owned = seedDish('owned', buyer.id, 1);
  check(errorsWith(await create(seller.token, race), '42501'), 'Seller cannot create bookings');
  check(errorsWith(await create(moderator.token, race), '42501'), 'Moderator cannot create bookings');
  check(errorsWith(await create(undefined, race), '42501'), 'Anonymous booking is denied');
  check(errorsWith(await create(buyer.token, owned), '42501'), 'Buyer cannot book a listing they own');
  for (const [label, dish] of [['hidden', hidden], ['expired', expired], ['archived', archived]]) {
    check(errorsWith(await create(buyer.token, dish), '23514'), `A ${label} dish cannot be booked`);
  }
  check(errorsWith(await create(buyer.token, retry, randomUUID(), { p_portions: 0 }), '22023'), 'Portions must be positive');
  check(errorsWith(await create(buyer.token, retry, randomUUID(), { p_pickup_at: new Date(Date.now() - 60_000).toISOString() }), '23514'),
    'Past pickup is rejected');
  check(errorsWith(await create(buyer.token, retry, randomUUID(), { p_comment: 'a'.repeat(1001) }), '23514') && stock(retry) === 2,
    'A failed booking insert rolls the stock update back');
  check(errorsWith(await create(buyer.token, retry, randomUUID(), { p_buyer_id: otherBuyer.id, p_seller_id: otherSeller.id }), 'PGRST202'),
    'REST cannot supply arbitrary buyer and seller IDs as RPC arguments');

  const raceKeys = [randomUUID(), randomUUID()];
  const results = await contendForDish(race, ['create_booking'], () => [
    create(buyer.token, race, raceKeys[0]), create(otherBuyer.token, race, raceKeys[1]),
  ]);
  const winners = results.filter(result => result.ok);
  check(winners.length === 1 && results.some(result => errorsWith(result, '23514')) && stock(race) === 0,
    'Two simultaneous buyers cannot both reserve the last portion');
  const winner = results[0].ok ? buyer : otherBuyer;
  const loser = results[0].ok ? otherBuyer : buyer;
  const booked = winners[0].data;
  check(booked.buyer_id === winner.id && booked.seller_id === seller.id && booked.portions === 1
    && booked.total_price === 10 && booked.status === 'active', 'Winning booking has correct parties, price and reserved stock');
  check((await history(winner.token, booked.id)).data.length === 1 && (await history(seller.token, booked.id)).data.length === 1,
    'Buyer and seller can read their booking');
  check((await history(loser.token, booked.id)).data.length === 0 && (await history(otherSeller.token, booked.id)).data.length === 0
    && (await history(moderator.token, booked.id)).data.length === 0 && !(await history(undefined, booked.id)).ok,
  'Booking is private from other users, moderators and guests');
  check(errorsWith(await request(`/rest/v1/bookings?id=eq.${booked.id}`, {
    token: winner.token, method: 'PATCH',
    body: { buyer_id: loser.id, seller_id: otherSeller.id, portions: 9, unit_price: 1, status: 'received' },
  }), '42501'), 'Data API refuses direct changes to parties, price, status and quantity');
  check(errorsWith(await settle('cancel_booking', loser.token, booked.id), '42501')
    && errorsWith(await settle('cancel_booking', seller.token, booked.id), '42501')
    && errorsWith(await settle('mark_booking_received', otherSeller.token, booked.id), '42501')
    && errorsWith(await settle('mark_booking_received', winner.token, booked.id), '42501'),
  'Only the participant with the proper role can change booking status');

  const [cancelled, again] = await contendForDish(race, ['cancel_booking'], () => [
    settle('cancel_booking', winner.token, booked.id), settle('cancel_booking', winner.token, booked.id),
  ]);
  check(cancelled.ok && again.ok && cancelled.data.status === 'cancelled'
    && cancelled.data.cancelled_at === again.data.cancelled_at && stock(race) === 1,
  'Two concurrent cancellation requests restore exactly one portion');
  check(errorsWith(await settle('mark_booking_received', seller.token, booked.id), '23514'), 'Cancelled bookings cannot become received');
  const repeated = await create(winner.token, race, raceKeys[results[0].ok ? 0 : 1]);
  check(repeated.ok && repeated.data.id === booked.id && repeated.data.status === 'cancelled' && stock(race) === 1,
    'Retry of the original creation after cancelling does not create a new booking');

  const retryKey = randomUUID();
  const [first, duplicate] = await contendForDish(retry, ['create_booking'], () => [
    create(buyer.token, retry, retryKey), create(buyer.token, retry, retryKey),
  ]);
  check(first.ok && duplicate.ok && first.data.id === duplicate.data.id && stock(retry) === 1,
    'Two concurrent identical requests return the same booking and reserve only once');
  check(errorsWith(await create(buyer.token, race, retryKey), '22023'), 'A reused key with another dish is rejected');
  const other = await create(otherBuyer.token, retry, retryKey);
  check(other.ok && other.data.id !== first.data.id && stock(retry) === 0, 'Different buyers have separate request UUID namespaces');

  const uncertainDish = seedDish('lost-reply', seller.id, 1);
  const uncertainKey = randomUUID();
  await assert.rejects(request('/rest/v1/rpc/create_booking', {
    token: buyer.token, method: 'POST', dropReply: true,
    body: { p_dish_id: uncertainDish, p_portions: 1, p_request_id: uncertainKey },
  }), /Simulated transport loss/);
  const committedId = sql(`select id from public.bookings
    where dish_id = '${uncertainDish}' and buyer_id = '${buyer.id}' and request_id = '${uncertainKey}';`);
  const retryAfterLoss = await create(buyer.token, uncertainDish, uncertainKey);
  check(Boolean(committedId) && retryAfterLoss.ok && retryAfterLoss.data.id === committedId && stock(uncertainDish) === 0,
    'Retry after discarding a committed HTTP response returns the same booking');

  const received = await settle('mark_booking_received', seller.token, first.data.id);
  check(received.ok && received.data.status === 'received' && received.data.received_at && received.data.handed_off_at === null
    && stock(retry) === 0
    && errorsWith(await settle('cancel_booking', buyer.token, first.data.id), '23514'), 'Receiving a booking is final and consumes the portion');
  check(first.data.cover_photo_id === cover.id
    && (await download(cover.storage_path, seller.token)).data.equals(image), 'Booking references an actual photo readable by the owner before archive');

  const archive = await rpc('write_dish', seller.token, { action: 'delete', dish_id: retry });
  const archivedReceipt = (await history(buyer.token, first.data.id)).data[0];
  check(archive.ok && archive.data.deleted_at && archivedReceipt?.status === 'received'
    && archivedReceipt.cover_photo_id === cover.id && (await history(seller.token, other.data.id)).data[0]?.status === 'active',
    'Archiving preserves buyer and seller booking history and its photo reference');
  check(!(await download(cover.storage_path, buyer.token)).ok && !(await download(cover.storage_path, seller.token)).ok,
    'Remembering the archived photo path grants neither participant access to private Storage');
  const afterArchive = await settle('cancel_booking', otherBuyer.token, other.data.id);
  check(afterArchive.ok && afterArchive.data.status === 'cancelled' && stock(retry) === 1
    && errorsWith(await create(buyer.token, retry), '23514'), 'Cancellation releases stock on an archived dish without relisting it');

  const transition = seedDish('transition', seller.id, 1);
  const pending = await create(buyer.token, transition);
  assert.ok(pending.ok && stock(transition) === 0);
  const [cancelAttempt, receiveAttempt] = await contendForDish(transition, ['cancel_booking', 'mark_booking_received'], () => [
    settle('cancel_booking', buyer.token, pending.data.id),
    settle('mark_booking_received', seller.token, pending.data.id),
  ]);
  check((cancelAttempt.ok && errorsWith(receiveAttempt, '23514') && stock(transition) === 1)
    || (receiveAttempt.ok && errorsWith(cancelAttempt, '23514') && stock(transition) === 0),
  'Concurrent cancellation and handoff produce one final status and the matching stock');

  const late = seedDish('late', seller.id, 1);
  const alreadyBooked = await create(buyer.token, late);
  assert.ok(alreadyBooked.ok);
  sql(`update public.dishes set expires_at = now() - interval '1 second' where id = '${late}' and id in (${fixtureDishes});`);
  const lateHandoff = await settle('mark_booking_received', seller.token, alreadyBooked.data.id);
  check(errorsWith(lateHandoff, '23514') && (await history(buyer.token, alreadyBooked.data.id)).data[0]?.status === 'active'
    && errorsWith(await create(buyer.token, late), '23514'), 'Expired stock allows neither a new booking nor first confirmation');
  check(errorsWith(await rpc('mark_booking_received', seller.token, {
    p_booking_id: alreadyBooked.data.id, p_handed_off_at: new Date(Date.now() - 60_000).toISOString(),
  }), 'PGRST202'), 'REST does not accept a claimed earlier handoff time');
  sql(`update public.dishes set expires_at = now() - interval '1 second' where id = '${retry}' and id in (${fixtureDishes});`);
  const repeatReceived = await settle('mark_booking_received', seller.token, first.data.id);
  check(repeatReceived.ok && repeatReceived.data.received_at === received.data.received_at
    && repeatReceived.data.handed_off_at === null, 'Retry after expiry returns the original server confirmation');
} finally {
  if (cover?.storage_path && Number(sql(`select count(*) from storage.objects where bucket_id = 'dish-photos'
    and name = '${cover.storage_path}' and split_part(name, '/', 1) = '${seller.id}';`))) {
    // Reopen only the disposable listing so its owner can remove the physical test object.
    sql(`update public.dishes set status = 'draft', deleted_at = null where id = '${cover.dish_id}' and id in (${fixtureDishes});`);
    const detached = await rpc('write_dish_photo', seller.token, { action: 'remove', dish_id: cover.dish_id, photo_id: cover.id });
    assert.ok(detached.ok, 'Detach the temporary Storage object');
    await request(photoPath(cover.storage_path), { token: seller.token, method: 'DELETE' });
  }
  assert.equal(sql(`select count(*) from storage.objects where bucket_id = 'dish-photos'
    and split_part(name, '/', 1) in (select id::text from auth.users where id in (${fixtureUsers}));`), '0');
  sql(`begin;
    ${deleteMessagingFixtures(fixtureDishes)}
    delete from public.bookings where dish_id in (${fixtureDishes});
    delete from public.dish_photos where dish_id in (${fixtureDishes});
    delete from public.dishes where id in (${fixtureDishes});
    delete from auth.users where id in (${fixtureUsers});
    commit;`);
  assert.equal(sql(`select count(*) from public.bookings where starts_with(dish_id, 'booking-it-${runId}-');`), '0');
  assert.equal(sql(`select count(*) from public.dishes where starts_with(id, 'booking-it-${runId}-');`), '0');
  assert.equal(sql(`select count(*) from auth.users where id in (${fixtureUsers});`), '0');
}

console.log(`${checks} booking checks passed. Temporary users and records removed.`);
