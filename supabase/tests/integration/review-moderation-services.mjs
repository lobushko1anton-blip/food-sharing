import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createServer } from 'vite';
import { deleteMessagingFixtures } from './fixture-cleanup.mjs';

const port = process.env.FOOD_SHARING_LOCAL_API_PORT ?? '54321';
const project = process.env.FOOD_SHARING_LOCAL_PROJECT_ID ?? 'food-sharing';
const key = process.env.FOOD_SHARING_LOCAL_PUBLISHABLE_KEY;
assert.match(port, /^\d{1,5}$/);
assert.ok(Number(port) > 0 && Number(port) <= 65535);
assert.match(project, /^food-sharing(?:-[a-z0-9-]+)?$/);
assert.ok(key?.startsWith('sb_publishable_'), 'Use the publishable key of the local stack');
const origin = 'http://127.0.0.1:' + port;
const dockerHost = execFileSync('docker', [
  'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}',
], { encoding: 'utf8' }).trim();
assert.match(dockerHost, /^(npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/, 'Use a local Docker context');
const psql = [
  '--host', dockerHost, 'exec', '-i', 'supabase_db_' + project,
  'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres',
];

const prefix = 'review-moderation-services-' + randomUUID();
const emails = ['buyer', 'cook', 'outsider', 'moderator', 'second-mod'].map(role => prefix + '-' + role + '@example.test');
const password = randomUUID();
const fixtureUsers = 'select id from auth.users where email in (' + emails.map(email => "'" + email + "'").join(', ') + ')';
const fixtureDishes = "select id from public.dishes where starts_with(id, '" + prefix + "') and owner_id in (" + fixtureUsers + ')';

function sql(statement) {
  return execFileSync('docker', psql, { input: statement, encoding: 'utf8', timeout: 20_000 }).trim();
}

function localClient() {
  let discardNext;
  const client = createClient(origin, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      const target = new URL(url instanceof Request ? url.url : url);
      assert.equal(target.origin, origin);
      const response = await fetch(url, { ...init, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(25_000) });
      if (discardNext && target.pathname === '/rest/v1/rpc/' + discardNext && response.ok) {
        discardNext = undefined;
        await response.body.cancel();
        throw new TypeError('Simulated HTTP loss after successful commit');
      }
      return response;
    } },
  });
  return { client, discard: rpc => { discardNext = rpc; } };
}

async function signUp(index, role) {
  const fixture = localClient();
  const { data, error } = await fixture.client.auth.signUp({
    email: emails[index], password, options: { data: { name: 'Test ' + role, role } },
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
    + "50, 36, 12.50, 6, '" + status + "', now() + interval '2 days' from code;");
  return id;
}

async function result(request) {
  const { data, error } = await request;
  assert.ifError(error);
  return data;
}

const codeIs = (code, unknown = false) => error => error.name === 'SupabaseReviewModerationError'
  && error.code === code && error.outcomeUnknown === unknown;
let checks = 0;

async function check(label, run) {
  await run();
  console.log('ok ' + ++checks + ' - ' + label);
}

const vite = await createServer({
  configFile: false, envFile: false, optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, watch: null },
});

try {
  const { createSupabaseReviewService } = await vite.ssrLoadModule('/src/services/supabaseReviewService.ts');
  const { createSupabaseModerationService } = await vite.ssrLoadModule('/src/services/supabaseModerationService.ts');
  const buyer = await signUp(0, 'buyer');
  const cook = await signUp(1, 'cook');
  const outsider = await signUp(2, 'buyer');
  const moderator = await signUp(3, 'buyer');
  const second = await signUp(4, 'buyer');
  const guest = localClient();

  // Trusted fixture setup is scoped to the local Docker stack. All service calls use normal Auth sessions.
  sql("update private.user_roles set role = 'moderator' where user_id in ('" + moderator.id
    + "', '" + second.id + "') and user_id in (" + fixtureUsers + ');');
  const main = seedDish('main', cook.id, 'published');
  const other = seedDish('other', cook.id, 'published');
  const empty = seedDish('empty', cook.id, 'published');
  const pending = seedDish('pending', cook.id, 'pending');
  const draft = seedDish('draft', cook.id, 'draft');
  const photoId = randomUUID();
  sql("insert into public.dish_photos (id, dish_id, position, storage_path, uploaded_at) values ('"
    + photoId + "', '" + pending + "', 0, '" + cook.id + '/' + photoId + "', now());");

  const reviews = createSupabaseReviewService(() => buyer.client);
  const cookReviews = createSupabaseReviewService(() => cook.client);
  const outsiderReviews = createSupabaseReviewService(() => outsider.client);
  const guestReviews = createSupabaseReviewService(() => guest.client);
  const moderation = createSupabaseModerationService(() => moderator.client);
  const secondModeration = createSupabaseModerationService(() => second.client);
  const cookModeration = createSupabaseModerationService(() => cook.client);
  const outsiderModeration = createSupabaseModerationService(() => outsider.client);

  const createBooking = dishId => result(buyer.client.rpc('create_booking', {
    p_dish_id: dishId, p_portions: 1, p_request_id: randomUUID(),
  }).single());
  const received = booking => result(cook.client.rpc('mark_booking_received', { p_booking_id: booking.id }).single());
  const booking = await createBooking(main);
  const otherBooking = await createBooking(other);
  const input = { bookingId: booking.id, quality: 5, freshness: 4, text: '  Good soup.  ' };

  await check('Review writes require the owning signed-in buyer and server-confirmed receipt', async () => {
    assert.equal(await reviews.getReviewForBooking(booking.id), null);
    await assert.rejects(reviews.createReview(input), codeIs('booking_not_received'));
    await assert.rejects(outsiderReviews.createReview(input), codeIs('forbidden'));
    await assert.rejects(cookReviews.createReview(input), codeIs('forbidden'));
    await assert.rejects(guestReviews.createReview(input), codeIs('unauthenticated'));
    await received(booking);
    await received(otherBooking);
  });

  let saved;
  await check('Review survives HTTP loss and exact retries without duplicate reviews or notifications', async () => {
    buyer.discard('create_review');
    await assert.rejects(reviews.createReview(input), codeIs('network_error', true));
    const persisted = await reviews.getReviewForBooking(booking.id);
    assert.ok(persisted);
    const [first, secondReview] = await Promise.all([reviews.createReview(input), reviews.createReview(input)]);
    saved = first;
    assert.equal(first.id, persisted.id);
    assert.equal(secondReview.id, persisted.id);
    assert.equal(first.buyerId, buyer.id);
    assert.equal(first.sellerId, cook.id);
    assert.equal(first.text, 'Good soup.');
    assert.equal(first.rating, 4.5);
    const notices = await result(cook.client.from('notifications').select('id').eq('event_key', 'review:' + first.id));
    assert.equal(notices.length, 1);
    await assert.rejects(reviews.createReview({ ...input, freshness: 5 }), codeIs('review_already_exists'));
  });

  await check('Private histories are scoped, and public reviews omit booking and participant IDs', async () => {
    assert.equal((await reviews.listMyReviews('written'))[0].bookingId, booking.id);
    assert.equal((await cookReviews.listMyReviews('received'))[0].id, saved.id);
    assert.equal(await outsiderReviews.getReviewForBooking(booking.id), null);
    assert.deepEqual(await outsiderReviews.listMyReviews('received'), []);
    assert.equal(await cookReviews.getReviewForBooking(booking.id), null);
    const [visible] = await guestReviews.listDishReviews(main);
    assert.equal(visible.id, saved.id);
    assert.equal(visible.bookingId, undefined);
    assert.equal(visible.buyerId, undefined);
    assert.equal(visible.sellerId, undefined);
  });

  await check('Ratings distinguish unrated and invisible dishes and batch seller scores', async () => {
    await reviews.createReview({ bookingId: otherBooking.id, quality: 2, freshness: 4, text: 'Second review.' });
    assert.deepEqual(await guestReviews.getDishRating(empty), { dishId: empty, count: 0, rating: null });
    assert.equal(await guestReviews.getDishRating(draft), null);
    assert.deepEqual(await guestReviews.getDishRating(main), { dishId: main, count: 1, rating: 4.5 });
    const ratings = await guestReviews.getSellerRatings([cook.id, outsider.id, cook.id]);
    assert.equal(ratings.size, 2);
    assert.deepEqual(ratings.get(cook.id), { sellerId: cook.id, sellerDisplayName: 'Test cook', count: 2, rating: 3.75 });
    assert.deepEqual(ratings.get(outsider.id), { sellerId: outsider.id, sellerDisplayName: null, count: 0, rating: null });
  });

  await check('Hidden reviews leave both public aggregates and remain in the participant history', async () => {
    assert.match(saved.id, /^rev-[a-f0-9-]{36}$/);
    sql("update public.reviews set hidden_at = clock_timestamp() where id = '" + saved.id
      + "' and dish_id in (" + fixtureDishes + ');');
    assert.deepEqual(await guestReviews.listDishReviews(main), []);
    assert.deepEqual(await guestReviews.getDishRating(main), { dishId: main, count: 0, rating: null });
    assert.equal((await guestReviews.getSellerRatings([cook.id])).get(cook.id).rating, 3);
    assert.ok((await reviews.getReviewForBooking(booking.id)).hiddenAt);
  });

  let submission;
  await check('Queue, listing details and history require the verified moderator role', async () => {
    assert.ifError((await outsider.client.auth.updateUser({ data: { role: 'moderator' } })).error);
    await assert.rejects(outsiderModeration.listQueue(), codeIs('forbidden'));
    await assert.rejects(cookModeration.getDish(pending), codeIs('forbidden'));
    await assert.rejects(cookModeration.listDecisionHistory(pending), codeIs('forbidden'));
    assert.equal(await moderation.getDish(draft), null);
    const queue = await moderation.listQueue({ limit: 10 });
    const listing = queue.find(dish => dish.id === pending);
    assert.equal(listing.status, 'pending');
    assert.equal(listing.photos[0].id, photoId);
    const details = await moderation.getDish(pending);
    submission = details.submissionId;
    assert.equal(listing.submissionId, submission);
    assert.match(submission, /^[a-f0-9-]{36}$/);
  });

  const rejection = await moderation.prepareDecision({
    action: 'reject', dishId: pending, submissionId: submission, reason: '  Clarify ingredients.  ',
  });
  await check('Write RPC rejects a non-moderator even if a caller fabricates a prepared input', async () => {
    await assert.rejects(outsiderModeration.prepareDecision(rejection), codeIs('forbidden'));
    await assert.rejects(outsiderModeration.submitDecision({ ...rejection, accountId: outsider.id }), codeIs('forbidden'));
    await assert.rejects(cookModeration.submitDecision(rejection), codeIs('account_changed'));
  });

  await check('Rejection and retry keep the UUID and record one reason, decision and notice', async () => {
    moderator.discard('write_dish');
    await assert.rejects(moderation.submitDecision(rejection), codeIs('network_error', true));
    const rejected = await moderation.submitDecision(rejection);
    assert.equal(rejected.status, 'rejected');
    assert.equal(rejected.moderationReason, 'Clarify ingredients.');
    const history = await moderation.listDecisionHistory(pending);
    assert.equal(history.length, 1);
    assert.equal(history[0].requestId, rejection.requestId);
    assert.equal(history[0].moderatorId, moderator.id);
    const notices = await result(cook.client.from('notifications').select('id').eq('event_key', 'moderation:' + history[0].id));
    assert.equal(notices.length, 1);
    assert.equal(await cookModeration.getOwnRejectionReason(pending), 'Clarify ingredients.');
    assert.equal(await outsiderModeration.getOwnRejectionReason(pending), null);
    await assert.rejects(moderation.submitDecision({ ...rejection, reason: 'Other reason.' }), codeIs('idempotency_conflict'));
  });

  await check('Resubmission makes the previous UUID stale and accepts approval for the new submission', async () => {
    await result(cook.client.rpc('write_dish', { action: 'save', dish_id: pending }).single());
    await result(cook.client.rpc('write_dish', { action: 'submit', dish_id: pending }).single());
    const renewed = await moderation.getDish(pending);
    assert.notEqual(renewed.submissionId, submission);
    await assert.rejects(moderation.submitDecision(rejection), codeIs('stale_submission'));
    const stale = await moderation.prepareDecision({ action: 'approve', dishId: pending, submissionId: submission });
    await assert.rejects(moderation.submitDecision(stale), codeIs('stale_submission'));
    const approval = await moderation.prepareDecision({ action: 'approve', dishId: pending, submissionId: renewed.submissionId });
    assert.equal((await moderation.submitDecision(approval)).status, 'published');
    assert.equal(await cookModeration.getOwnRejectionReason(pending), null);
    assert.equal((await moderation.listDecisionHistory(pending)).length, 2);
  });

  await check('Two moderators competing to approve or reject resolve as one winner and one status conflict', async () => {
    await result(cook.client.rpc('write_dish', { action: 'save', dish_id: pending }).single());
    const renewed = await result(cook.client.rpc('write_dish', { action: 'submit', dish_id: pending }).single());
    const common = { dishId: pending, submissionId: renewed.moderation_submission_id };
    const approve = await moderation.prepareDecision({ action: 'approve', ...common });
    const reject = await secondModeration.prepareDecision({ action: 'reject', ...common, reason: 'Check quality.' });
    const outcomes = await Promise.allSettled([moderation.submitDecision(approve), secondModeration.submitDecision(reject)]);
    assert.equal(outcomes.filter(outcome => outcome.status === 'fulfilled').length, 1);
    const loser = outcomes.find(outcome => outcome.status === 'rejected');
    assert.ok(codeIs('dish_status_changed')(loser.reason), String(loser.reason));
    const history = await moderation.listDecisionHistory(pending);
    assert.equal(history.length, 3);
    const decisions = history.filter(item => item.submissionId === common.submissionId);
    assert.equal(decisions.length, 1);
    assert.equal((await moderation.getDish(pending)).status, decisions[0].newStatus);
    const missing = await moderation.prepareDecision({ ...common, dishId: prefix + '-missing', action: 'approve' });
    await assert.rejects(moderation.submitDecision(missing), codeIs('not_found'));
  });
} finally {
  try {
    sql('begin; ' + deleteMessagingFixtures(fixtureDishes)
      + ' delete from public.bookings where dish_id in (' + fixtureDishes + ');'
      + ' delete from public.dish_photos where dish_id in (' + fixtureDishes + ');'
      + ' delete from public.dishes where id in (' + fixtureDishes + ');'
      + ' delete from auth.users where id in (' + fixtureUsers + '); commit;');
    assert.equal(sql('select count(*) from auth.users where id in (' + fixtureUsers + ');'), '0');
    for (const table of ['reviews', 'moderation_decisions', 'notifications', 'conversations', 'bookings', 'dish_photos']) {
      assert.equal(sql("select count(*) from public." + table + " where starts_with(dish_id, '" + prefix + "');"), '0');
    }
    assert.equal(sql("select count(*) from public.dishes where starts_with(id, '" + prefix + "');"), '0');
  } finally {
    await vite.close();
  }
}

console.log(checks + ' review and moderation service checks passed. Temporary users and records removed.');
