import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { createClient } from '@supabase/supabase-js';
import { deleteMessagingFixtures } from './fixture-cleanup.mjs';

const origin = 'http://127.0.0.1:54321';
const key = process.env.FOOD_SHARING_LOCAL_PUBLISHABLE_KEY;
assert.ok(key?.startsWith('sb_publishable_'), 'Use the publishable key for the local stack');
const dockerHost = execFileSync('docker', [
  'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}',
], { encoding: 'utf8' }).trim();
assert.match(dockerHost, /^(npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/, 'Use a local Docker context');
const psql = [
  '--host', dockerHost, 'exec', '-i', 'supabase_db_food-sharing',
  'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres',
];
const prefix = 'reviews-moderation-' + randomUUID();
const password = randomUUID();
const emails = ['buyer', 'cook', 'outsider', 'moderator', 'unrated', 'second-moderator']
  .map(role => prefix + '-' + role + '@example.test');
const fixtureUsers = 'select id from auth.users where email in (' + emails.map(email => "'" + email + "'").join(', ') + ')';
const fixtureDishes = "select id from public.dishes where starts_with(id, '" + prefix + "') and owner_id in (" + fixtureUsers + ')';

function sql(statement) {
  return execFileSync('docker', psql, { input: statement, encoding: 'utf8', timeout: 20_000 }).trim();
}

function localClient() {
  let discardRpc;
  const client = createClient(origin, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      const target = new URL(url instanceof Request ? url.url : url);
      assert.equal(target.origin, origin);
      const response = await fetch(url, { ...init, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(25_000) });
      if (discardRpc && target.pathname === '/rest/v1/rpc/' + discardRpc && response.ok) {
        discardRpc = undefined;
        await response.body.cancel();
        throw new TypeError('Simulated lost RPC response after PostgreSQL committed');
      }
      return response;
    } },
  });
  return { client, discard: rpc => { discardRpc = rpc; } };
}

async function signUp(index, role) {
  const fixture = localClient();
  const { data, error } = await fixture.client.auth.signUp({
    email: emails[index], password, options: { data: { name: 'Reviews test ' + index, role } },
  });
  assert.ok(data.session && !error, 'Local Auth needs a session (code ' + (error?.code ?? 'email confirmation') + ')');
  assert.match(data.user.id, /^[a-f0-9-]{36}$/);
  return { ...fixture, id: data.user.id };
}

function seedDish(label, owner, status) {
  const id = prefix + '-' + label;
  sql("with code as (select nextval('private.dish_public_code_seq')::text as n) "
    + 'insert into public.dishes (id, public_code, owner_id, title, description, category, ingredients, '
    + 'location, pickup_address, latitude, longitude, price, portions_available, status, expires_at) '
    + "select '" + id + "', 'FS-D-' || lpad(n, greatest(6, length(n)), '0'), '" + owner
    + "', 'Soup', 'Fresh', 'Soup', array['potato'], 'Pickup', '{\"locality\":\"Kharkiv\"}', "
    + "50, 36, 12.50, 5, '" + status + "', now() + interval '2 days' from code;");
  return id;
}

async function row(client, rpc, args) {
  const result = await client.rpc(rpc, args).single();
  assert.ifError(result.error);
  return result.data;
}

async function values(query) {
  const result = await query;
  assert.ifError(result.error);
  return result.data;
}

const assertCode = (result, code) => assert.equal(result.error?.code, code, JSON.stringify(result.error));
const reviewArgs = (id, quality, freshness, text) => ({
  p_booking_id: id, p_quality: quality, p_freshness: freshness, p_body: text,
});
const decisionArgs = (action, dishId, submissionId, reason) => ({
  action, dish_id: dishId, rejection_reason: reason,
  details: { submission_id: submissionId, request_id: randomUUID() },
});

let checks = 0;
async function check(label, run) {
  await run();
  console.log('ok ' + ++checks + ' - ' + label);
}

async function concurrentDecisions(dishId, requests) {
  const holder = spawn('docker', psql, { stdio: ['pipe', 'pipe', 'inherit'] });
  const closed = once(holder, 'close').then(([code]) => code);
  const marker = 'moderation-race-row-locked';
  const locked = new Promise(resolve => {
    let output = '';
    holder.stdout.on('data', chunk => {
      output += chunk.toString();
      if (output.includes(marker)) resolve();
    });
  });
  let outcomes;
  let results;
  let bothWaiting = false;
  try {
    holder.stdin.write("begin; select id from public.dishes where id = '" + dishId + "' for update; select '" + marker + "';\n");
    await Promise.race([
      locked,
      closed.then(code => { throw new Error('Lock holder exited early (' + code + ')'); }),
      delay(10_000, undefined, { ref: false }).then(() => { throw new Error('Timed out acquiring the moderation test lock'); }),
    ]);
    outcomes = Promise.allSettled(requests.map(request => request()));
    const deadline = Date.now() + 10_000;
    while (Date.now() < deadline && !bothWaiting) {
      bothWaiting = Number(sql("select count(*) from pg_stat_activity where datname = current_database() "
        + "and wait_event_type = 'Lock' and strpos(query, 'write_dish') > 0;")) >= 2;
      if (!bothWaiting) await delay(100);
    }
  } finally {
    if (holder.exitCode === null) holder.stdin.end('rollback;\n');
    const exit = await closed;
    results = await outcomes;
    assert.equal(exit, 0);
  }
  assert.ok(bothWaiting, 'Both RPCs must be waiting in PostgreSQL before releasing the row lock');
  return results.map(result => {
    if (result.status === 'rejected') throw result.reason;
    return result.value;
  });
}

try {
  const buyerAuth = await signUp(0, 'buyer');
  const cookAuth = await signUp(1, 'cook');
  const outsiderAuth = await signUp(2, 'buyer');
  const moderatorAuth = await signUp(3, 'buyer');
  const unratedAuth = await signUp(4, 'cook');
  const secondModeratorAuth = await signUp(5, 'buyer');
  const { client: buyer } = buyerAuth;
  const { client: cook } = cookAuth;
  const { client: outsider } = outsiderAuth;
  const { client: moderator } = moderatorAuth;
  const { client: secondModerator } = secondModeratorAuth;
  const { client: guest } = localClient();

  // Trusted setup uses a loopback Docker database. Product actions below use the Data API.
  sql("update private.user_roles set role = 'moderator' where user_id in ('" + moderatorAuth.id
    + "', '" + secondModeratorAuth.id + "') and user_id in (" + fixtureUsers + ');');
  const mainDish = seedDish('main', cookAuth.id, 'published');
  const archivedDish = seedDish('archived', cookAuth.id, 'published');
  const pendingDish = seedDish('pending', cookAuth.id, 'pending');
  const draftDish = seedDish('draft', unratedAuth.id, 'draft');
  const photoId = randomUUID();
  sql('insert into public.dish_photos (id, dish_id, position, storage_path, uploaded_at) values ('
    + "'" + photoId + "', '" + pendingDish + "', 0, '" + cookAuth.id + '/' + photoId + "', now());");

  const book = dishId => row(buyer, 'create_booking', { p_dish_id: dishId, p_portions: 1, p_request_id: randomUUID() });
  const main = await book(mainDish);
  const past = await book(archivedDish);
  const payload = reviewArgs(main.id, 5, 4, '  Very good  ');

  await check('Only the owning buyer can review a received booking', async () => {
    assertCode(await buyer.rpc('create_review', payload), '23514');
    assertCode(await outsider.rpc('create_review', payload), '42501');
    assertCode(await cook.rpc('create_review', payload), '42501');
    assertCode(await guest.rpc('create_review', payload), '42501');
    for (const booking of [main, past]) {
      assert.equal((await row(cook, 'mark_booking_received', { p_booking_id: booking.id })).status, 'received');
    }
  });

  let review;
  await check('Concurrent identical review submissions share one review and one notification', async () => {
    const [first, second] = await Promise.all([row(buyer, 'create_review', payload), row(buyer, 'create_review', payload)]);
    review = first;
    assert.equal(first.id, second.id);
    assert.equal(first.buyer_id, buyerAuth.id);
    assert.equal(first.seller_id, cookAuth.id);
    assert.equal(first.dish_id, mainDish);
    assert.equal(first.body, 'Very good');
    assert.equal(Number(first.rating), 4.5);
    const notices = await values(cook.from('notifications').select('id,booking_id,booking_reference')
      .eq('event_key', 'review:' + first.id));
    assert.equal(notices.length, 1);
    assert.equal(notices[0].booking_id, main.id);
    assert.equal(notices[0].booking_reference, main.reference);
  });

  let historicalReview;
  await check('A retry after a lost review response returns the original ID', async () => {
    const args = reviewArgs(past.id, 2, 4, 'Second dish');
    buyerAuth.discard('create_review');
    const dropped = await buyer.rpc('create_review', args).single();
    assert.ok(dropped.error);
    assert.equal(dropped.status, 0);
    const [persisted] = await values(cook.from('reviews').select('*').eq('booking_id', past.id));
    historicalReview = await row(buyer, 'create_review', args);
    assert.equal(historicalReview.id, persisted.id);
    assertCode(await buyer.rpc('create_review', { ...args, p_body: 'Changed' }), '23505');
    assert.equal((await values(cook.from('notifications').select('id').eq('event_key', 'review:' + persisted.id))).length, 1);
  });

  await check('REST exposes public review data and limits raw booking relations to participants', async () => {
    const chefRows = await values(cook.from('reviews').select('id,booking:bookings(id)').eq('id', review.id));
    assert.equal(chefRows[0].booking.id, main.id);
    assert.deepEqual(await values(outsider.from('reviews').select('id,booking:bookings(id)').eq('id', review.id)), []);
    assert.deepEqual(await values(moderator.from('reviews').select('id').eq('id', review.id)), []);
    assertCode(await guest.from('reviews').select('id'), '42501');
    assertCode(await buyer.from('reviews').update({ seller_id: outsiderAuth.id }).eq('id', review.id), '42501');
    const [visible] = await values(guest.from('dish_reviews').select('*').eq('id', review.id));
    assert.equal(visible.buyer_name, 'Reviews test 0');
    assert.equal(visible.booking_id, undefined);
    assert.equal(visible.buyer_id, undefined);
    assert.equal(visible.seller_id, undefined);
    assertCode(await guest.from('dish_reviews').select('id,bookings(id)').eq('id', review.id), 'PGRST200');
  });

  await check('A guest can batch-query ratings without gaining access to private profiles or drafts', async () => {
    const ratings = await values(guest.rpc('get_seller_ratings', { p_seller_ids: [cookAuth.id, unratedAuth.id] }));
    const rated = ratings.find(result => result.seller_id === cookAuth.id);
    const unrated = ratings.find(result => result.seller_id === unratedAuth.id);
    assert.equal(Number(rated.rating), 3.75);
    assert.equal(rated.review_count, 2);
    assert.equal(rated.seller_display_name, 'Reviews test 1');
    assert.deepEqual(unrated, { seller_id: unratedAuth.id, seller_display_name: null, rating: null, review_count: 0 });
    assert.deepEqual(await values(guest.from('catalog_dishes').select('id').eq('id', draftDish)), []);
    assert.deepEqual(await values(guest.from('dish_ratings').select('dish_id').eq('dish_id', draftDish)), []);
    const [dishRating] = await values(guest.from('dish_ratings').select('*').eq('dish_id', mainDish));
    assert.equal(Number(dishRating.rating), 4.5);
    assert.deepEqual(await values(outsider.from('profile_private').select('bio').eq('user_id', cookAuth.id)), []);
  });

  await check('Archiving preserves review history and reputation without exposing the archived listing', async () => {
    await row(cook, 'write_dish', { action: 'delete', dish_id: archivedDish });
    assert.deepEqual(await values(guest.from('dish_reviews').select('id').eq('id', historicalReview.id)), []);
    assert.equal((await values(buyer.from('reviews').select('id').eq('id', historicalReview.id))).length, 1);
    const [score] = await values(guest.rpc('get_seller_ratings', { p_seller_ids: [cookAuth.id] }));
    assert.equal(score.review_count, 2);
    assert.equal(Number(score.rating), 3.75);
  });

  await check('Hiding a review updates both public averages and retains the participant record', async () => {
    assert.match(review.id, /^rev-[a-f0-9-]{36}$/);
    sql("update public.reviews set hidden_at = clock_timestamp() where id = '" + review.id
      + "' and dish_id in (" + fixtureDishes + ');');
    assert.deepEqual(await values(guest.from('dish_reviews').select('id').eq('id', review.id)), []);
    assert.equal((await values(buyer.from('reviews').select('id').eq('id', review.id))).length, 1);
    const [aggregate] = await values(guest.from('dish_ratings').select('rating,review_count').eq('dish_id', mainDish));
    assert.deepEqual(aggregate, { rating: null, review_count: 0 });
    const [score] = await values(guest.rpc('get_seller_ratings', { p_seller_ids: [cookAuth.id] }));
    assert.equal(score.review_count, 1);
    assert.equal(Number(score.rating), 3);
  });

  const [pending] = await values(moderator.from('dishes').select('moderation_submission_id').eq('id', pendingDish));
  const rejection = decisionArgs('reject', pendingDish, pending.moderation_submission_id, ' Clarify ingredients ');

  await check('User metadata does not grant moderation powers, and role checks happen on the server', async () => {
    assert.ifError((await outsider.auth.updateUser({ data: { role: 'moderator' } })).error);
    assert.equal(await values(outsider.rpc('get_my_role')), 'buyer');
    assertCode(await outsider.rpc('write_dish', rejection), '42501');
    assertCode(await cook.rpc('write_dish', rejection), '42501');
    assertCode(await guest.rpc('write_dish', rejection), '42501');
    assertCode(await moderator.from('moderation_decisions').insert({ dish_id: pendingDish }), '42501');
    assert.deepEqual(await values(moderator.from('bookings').select('id').eq('id', main.id)), []);
  });

  let decided;
  await check('Overlapping identical decisions and a lost HTTP response commit one decision and one notice', async () => {
    const call = () => moderator.rpc('write_dish', rejection).single();
    moderatorAuth.discard('write_dish');
    const attempts = await concurrentDecisions(pendingDish, [call, call]);
    assert.equal(attempts.filter(result => result.error && result.status === 0).length, 1);
    assert.equal(attempts.filter(result => !result.error && result.data.status === 'rejected').length, 1);
    const retry = await row(moderator, 'write_dish', rejection);
    assert.equal(retry.moderation_reason, 'Clarify ingredients');
    const decisions = await values(moderator.from('moderation_decisions').select('*').eq('dish_id', pendingDish));
    assert.equal(decisions.length, 1);
    [decided] = decisions;
    assert.equal(decided.moderator_id, moderatorAuth.id);
    assert.equal(decided.previous_status, 'pending');
    assert.equal(decided.new_status, 'rejected');
    const notices = await values(cook.from('notifications').select('body,kind').eq('event_key', 'moderation:' + decided.id));
    assert.deepEqual(notices.map(notice => notice.kind), ['dish_rejected']);
    assert.match(notices[0].body, /Clarify ingredients/);
  });

  await check('The owner sees the rejection reason; other users cannot read or alter the internal journal', async () => {
    assert.deepEqual(await values(outsider.from('moderation_decisions').select('id').eq('id', decided.id)), []);
    assert.deepEqual(await values(cook.from('moderation_decisions').select('id').eq('id', decided.id)), []);
    assert.deepEqual(await values(outsider.from('dishes').select('moderation_reason').eq('id', pendingDish)), []);
    const [owned] = await values(cook.from('dishes').select('moderation_reason').eq('id', pendingDish));
    assert.equal(owned.moderation_reason, 'Clarify ingredients');
    assertCode(await moderator.from('moderation_decisions').update({ reason: 'Changed' }).eq('id', decided.id), '42501');
    assertCode(await moderator.from('moderation_decisions').delete().eq('id', decided.id), '42501');
    assertCode(await moderator.rpc('write_dish', { ...rejection, rejection_reason: 'Different intent' }), '22023');
  });

  await check('A stale request cannot decide a resubmission, and competing decisions have one winner', async () => {
    await row(cook, 'write_dish', { action: 'save', dish_id: pendingDish });
    const resubmitted = await row(cook, 'write_dish', { action: 'submit', dish_id: pendingDish });
    assert.notEqual(resubmitted.moderation_submission_id, pending.moderation_submission_id);
    const { details, ...legacyRejection } = rejection;
    assertCode(await moderator.rpc('write_dish', legacyRejection), '22023');
    assertCode(await moderator.rpc('write_dish', { ...rejection, details: { request_id: details.request_id } }), '22023');
    assertCode(await moderator.rpc('write_dish', rejection), '23514');
    assertCode(await moderator.rpc('write_dish',
      decisionArgs('approve', pendingDish, pending.moderation_submission_id)), '23514');
    const [approve, reject] = await concurrentDecisions(pendingDish, [
      () => moderator.rpc('write_dish', decisionArgs('approve', pendingDish, resubmitted.moderation_submission_id)).single(),
      () => secondModerator.rpc('write_dish', decisionArgs('reject', pendingDish, resubmitted.moderation_submission_id, 'Second decision')).single(),
    ]);
    assert.equal([approve, reject].filter(result => result.error === null).length, 1);
    assertCode(approve.error ? approve : reject, '42501');
    const all = await values(moderator.from('moderation_decisions').select('id,new_status,moderator_id').eq('dish_id', pendingDish));
    const winner = all.find(entry => entry.id !== decided.id);
    assert.equal(all.length, 2);
    assert.equal(winner.new_status, approve.data?.status ?? reject.data.status);
    assert.equal(winner.moderator_id, approve.error ? secondModeratorAuth.id : moderatorAuth.id);
    const notices = await values(cook.from('notifications').select('event_key').eq('dish_id', pendingDish));
    assert.deepEqual(notices.map(notice => notice.event_key).sort(), all.map(entry => 'moderation:' + entry.id).sort());
  });

  await check('Archiving the moderated listing preserves the complete journal', async () => {
    await row(cook, 'write_dish', { action: 'delete', dish_id: pendingDish });
    assert.deepEqual(await values(guest.from('catalog_dishes').select('id').eq('id', pendingDish)), []);
    assert.equal((await values(moderator.from('moderation_decisions').select('id').eq('dish_id', pendingDish))).length, 2);
  });

  await check('An owner promoted to moderator cannot approve or reject their own listing', async () => {
    const ownDish = seedDish('own-pending', cookAuth.id, 'pending');
    const ownPhoto = randomUUID();
    sql('insert into public.dish_photos (id, dish_id, position, storage_path, uploaded_at) values ('
      + "'" + ownPhoto + "', '" + ownDish + "', 0, '" + cookAuth.id + '/' + ownPhoto + "', now());");
    sql("update private.user_roles set role = 'moderator' where user_id = '" + cookAuth.id
      + "' and user_id in (" + fixtureUsers + ');');
    assert.equal(await values(cook.rpc('get_my_role')), 'moderator');
    const [submission] = await values(cook.from('dishes').select('moderation_submission_id').eq('id', ownDish));
    const approval = decisionArgs('approve', ownDish, submission.moderation_submission_id);
    const rejection = decisionArgs('reject', ownDish, submission.moderation_submission_id, 'Self rejection');
    for (const input of [approval, rejection]) {
      assertCode(await cook.rpc('write_dish', input), '42501');
    }
    assert.deepEqual(await values(cook.from('dishes').select('status,moderation_reason').eq('id', ownDish)),
      [{ status: 'pending', moderation_reason: null }]);
    assert.deepEqual(await values(moderator.from('moderation_decisions').select('id').eq('dish_id', ownDish)), []);
    assert.deepEqual(await values(cook.from('notifications').select('id').eq('dish_id', ownDish)), []);

    assert.equal((await row(moderator, 'write_dish', approval)).status, 'published');
    assert.equal((await row(moderator, 'write_dish', approval)).status, 'published');
    const decisions = await values(moderator.from('moderation_decisions').select('id,moderator_id').eq('dish_id', ownDish));
    assert.deepEqual(decisions.map(decision => decision.moderator_id), [moderatorAuth.id]);
    assert.deepEqual(await values(cook.from('notifications').select('kind,event_key').eq('dish_id', ownDish)),
      [{ kind: 'dish_approved', event_key: 'moderation:' + decisions[0].id }]);
  });
} finally {
  sql('begin; ' + deleteMessagingFixtures(fixtureDishes)
    + ' delete from public.bookings where dish_id in (' + fixtureDishes + ');'
    + ' delete from public.dish_photos where dish_id in (' + fixtureDishes + ');'
    + ' delete from public.dishes where id in (' + fixtureDishes + ');'
    + ' delete from auth.users where id in (' + fixtureUsers + '); commit;');
  assert.equal(sql('select count(*) from auth.users where id in (' + fixtureUsers + ');'), '0');
  for (const table of ['reviews', 'moderation_decisions', 'notifications', 'conversations', 'bookings']) {
    assert.equal(sql("select count(*) from public." + table + " where starts_with(dish_id, '" + prefix + "');"), '0');
  }
  assert.equal(sql("select count(*) from public.dishes where starts_with(id, '" + prefix + "');"), '0');
}

console.log(checks + ' integration checks passed. Temporary accounts and records removed.');
