import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ModerationDecisionRow, ModerationDishWithPhotosRow } from '../supabaseModerationMapper';
import { createSupabaseModerationService } from '../supabaseModerationService';
import type { ReviewRow } from '../supabaseReviewMapper';
import { createSupabaseReviewService } from '../supabaseReviewService';

const buyer = 'ad0ac241-1142-42c5-9703-756c3de0c101';
const cook = 'ad0ac241-1142-42c5-9703-756c3de0c102';
const moderator = 'ad0ac241-1142-42c5-9703-756c3de0c103';
const submission = 'ad0ac241-1142-42c5-9703-756c3de0c104';
const nextSubmission = 'ad0ac241-1142-42c5-9703-756c3de0c105';
const stamp = '2026-11-28T12:00:00Z';
const review: ReviewRow = {
  id: 'review:legacy/1', booking_id: 'booking:legacy/1', dish_id: 'dish:legacy/1',
  buyer_id: buyer, seller_id: cook, buyer_name: 'Покупець', body: 'Свіжа страва',
  quality: 5, freshness: 4, rating: 4.5, created_at: null, updated_at: null, hidden_at: stamp,
};
const dish: ModerationDishWithPhotosRow = {
  id: review.dish_id, owner_id: cook, public_code: 'FS-D-000100', title: 'Soup',
  description: 'Soups', category: 'Soup', ingredients: ['Potato'], allergens: [],
  portions_available: 2, price: 20, is_free: false, location: 'Pickup', pickup_address: null,
  latitude: null, longitude: null, expires_at: null, status: 'pending', moderation_reason: null,
  created_at: stamp, updated_at: stamp, deleted_at: null, moderation_submission_id: submission,
  dish_photos: [{
    id: 'photo', dish_id: review.dish_id, created_at: stamp, position: 0, storage_path: 'cook/photo',
    uploaded_at: stamp, removed_at: null,
  }],
};
const decision: ModerationDecisionRow = {
  id: 'mod-legacy', dish_id: dish.id, moderator_id: moderator, moderator_name: 'Модератор',
  decision: 'approved', previous_status: 'pending', new_status: 'published', decided_at: stamp,
  reason: null, submission_id: null, request_id: null,
};
const input = { bookingId: review.booking_id, quality: 5, freshness: 4, text: '  Свіжа страва  ' };
const approval = { action: 'approve', dishId: dish.id, submissionId: submission } as const;

function query<T>(data: T, error: unknown = null, status = 200) {
  const result = { data, error, status };
  const resolve = Promise.resolve(result);
  return {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), range: vi.fn().mockReturnThis(),
    setHeader: vi.fn().mockReturnThis(), single: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(),
    overrideTypes: vi.fn().mockReturnThis(), then: resolve.then.bind(resolve),
  };
}

const client = { auth: { getSession: vi.fn() }, from: vi.fn(), rpc: vi.fn() };
const getClient = () => client as unknown as SupabaseClient;
const reviews = createSupabaseReviewService(getClient);
const moderation = createSupabaseModerationService(getClient);
const session = (id: string | null) => ({
  data: { session: id ? { user: { id }, access_token: `token-${id}` } : null }, error: null,
});
const asUser = (id: string | null) => client.auth.getSession.mockResolvedValue(session(id));
const asModerator = () => {
  asUser(moderator);
  client.rpc.mockReturnValue(query('moderator'));
};
const rejectsWith = (code: string, message: string) => query(null, { code, message }, code === '42501' ? 403 : 400);

beforeEach(() => {
  vi.resetAllMocks();
  asUser(buyer);
});

describe('Supabase review service', () => {
  it('creates a review using only the booking, ratings and text, and maps server data', async () => {
    const rpc = query(review);
    client.rpc.mockReturnValue(rpc);
    const supplied = { ...input, buyerId: moderator, sellerId: moderator };
    const record = await reviews.createReview(supplied);
    expect(client.rpc).toHaveBeenCalledWith('create_review', {
      p_booking_id: review.booking_id, p_quality: 5, p_freshness: 4, p_body: 'Свіжа страва',
    });
    expect(rpc.setHeader).toHaveBeenCalledWith('Authorization', `Bearer token-${buyer}`);
    expect(record).toEqual({
      id: review.id, bookingId: review.booking_id, dishId: dish.id, buyerId: buyer, sellerId: cook,
      buyerName: review.buyer_name, text: review.body, quality: 5, freshness: 4, rating: 4.5,
      createdAt: null, updatedAt: null, hiddenAt: stamp,
    });
  });

  it('resends the exact review payload after an uncertain response and reports differing input as a conflict', async () => {
    client.rpc.mockReturnValueOnce(query(null, { message: 'Disconnected' }, 0)).mockReturnValueOnce(query(review))
      .mockReturnValueOnce(rejectsWith('23505', 'This booking already has a different review'));
    await expect(reviews.createReview(input)).rejects.toMatchObject({ code: 'network_error', outcomeUnknown: true });
    await expect(reviews.createReview(input)).resolves.toMatchObject({ id: review.id });
    expect(client.rpc.mock.calls[0]).toEqual(client.rpc.mock.calls[1]);
    await expect(reviews.createReview({ ...input, freshness: 3 })).rejects.toMatchObject({
      code: 'review_already_exists', outcomeUnknown: false,
    });
  });

  it('distinguishes an unreceived booking from insufficient rights and a missing session', async () => {
    client.rpc.mockReturnValueOnce(rejectsWith('23514', 'Only received bookings can be reviewed'))
      .mockReturnValueOnce(rejectsWith('42501', 'Booking is unavailable for review'));
    await expect(reviews.createReview(input)).rejects.toMatchObject({ code: 'booking_not_received' });
    await expect(reviews.createReview(input)).rejects.toMatchObject({ code: 'forbidden' });
    asUser(null);
    await expect(reviews.createReview(input)).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(client.rpc).toHaveBeenCalledTimes(2);
  });

  it('validates both integer scores and text before sending anything', async () => {
    for (const fields of [{ quality: 0 }, { freshness: 4.5 }, { freshness: 6 }, { text: '　' }, { text: '😀'.repeat(501) }]) {
      await expect(reviews.createReview({ ...input, ...fields })).rejects.toMatchObject({ code: 'invalid_input' });
    }
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('reads a public page without leaking participant fields and uses the requested range', async () => {
    asUser(null);
    const read = query([review]);
    client.from.mockReturnValue(read);
    const result = await reviews.listDishReviews(dish.id, { offset: 3, limit: 2 });
    expect(client.from).toHaveBeenCalledWith('dish_reviews');
    expect(read.eq).toHaveBeenCalledWith('dish_id', dish.id);
    expect(read.range).toHaveBeenCalledWith(3, 4);
    expect(read.setHeader).not.toHaveBeenCalled();
    expect(result[0]).toMatchObject({ id: review.id, text: review.body, rating: 4.5, createdAt: null });
    expect(result[0]).not.toHaveProperty('bookingId');
    expect(result[0]).not.toHaveProperty('buyerId');
    expect(result[0]).not.toHaveProperty('sellerId');
    expect(result[0]).not.toHaveProperty('hiddenAt');
  });

  it('distinguishes a public dish with no reviews from an unavailable dish', async () => {
    asUser(null);
    client.from.mockReturnValueOnce(query({ dish_id: dish.id, review_count: 0, rating: null })).mockReturnValueOnce(query(null));
    await expect(reviews.getDishRating(dish.id)).resolves.toEqual({ dishId: dish.id, rating: null, count: 0 });
    await expect(reviews.getDishRating('hidden-dish')).resolves.toBeNull();
  });

  it('fetches ratings once for distinct seller UUIDs and preserves server rating values', async () => {
    client.rpc.mockReturnValue(query([
      { seller_id: cook, seller_display_name: 'Кухар', rating: 3.75, review_count: 2 },
      { seller_id: buyer, seller_display_name: null, rating: null, review_count: 0 },
    ]));
    const result = await reviews.getSellerRatings([cook.toUpperCase(), buyer, cook]);
    expect(client.rpc).toHaveBeenCalledWith('get_seller_ratings', { p_seller_ids: [cook, buyer] });
    expect(result.get(cook)).toEqual({ sellerId: cook, sellerDisplayName: 'Кухар', rating: 3.75, count: 2 });
    expect(result.get(buyer)?.rating).toBeNull();
    await expect(reviews.getSellerRatings([])).resolves.toEqual(new Map());
    await expect(reviews.getSellerRatings(['plain-id'])).rejects.toMatchObject({ code: 'invalid_input' });
    expect(client.rpc).toHaveBeenCalledTimes(1);
  });

  it('rejects an invalid non-array rating RPC result', async () => {
    client.rpc.mockReturnValue(query({ seller_id: cook }));
    await expect(reviews.getSellerRatings([cook])).rejects.toMatchObject({ code: 'unexpected_error', outcomeUnknown: false });
  });

  it('reads the review for a booking only as author, and scopes received history to the cook', async () => {
    const bookingLookup = query(review);
    const history = query([review]);
    client.from.mockReturnValueOnce(bookingLookup).mockReturnValueOnce(history);
    await expect(reviews.getReviewForBooking(review.booking_id)).resolves.toMatchObject({ id: review.id });
    expect(bookingLookup.eq.mock.calls).toEqual([['booking_id', review.booking_id], ['buyer_id', buyer]]);
    asUser(cook);
    await expect(reviews.listMyReviews('received')).resolves.toMatchObject([{ id: review.id, sellerId: cook }]);
    expect(history.eq).toHaveBeenCalledWith('seller_id', cook);
  });

  it('discards private results when the signed-in account changes', async () => {
    client.auth.getSession.mockResolvedValueOnce(session(buyer)).mockResolvedValueOnce(session(cook));
    client.from.mockReturnValue(query([review]));
    await expect(reviews.listMyReviews('written')).rejects.toMatchObject({ code: 'account_changed', outcomeUnknown: false });
  });

  it('pins writes to the expected buyer and aborts a superseded review request', async () => {
    const controller = new AbortController();
    const rpc = query(review);
    client.rpc.mockReturnValue(rpc);
    await expect(reviews.createReview(input, { accountId: cook })).rejects.toMatchObject({ code: 'account_changed' });
    expect(client.rpc).not.toHaveBeenCalled();
    await reviews.createReview(input, { accountId: buyer, signal: controller.signal });
    expect(rpc.abortSignal).toHaveBeenCalledWith(controller.signal);
    controller.abort();
    await expect(reviews.getReviewForBooking(review.booking_id, { accountId: buyer, signal: controller.signal }))
      .rejects.toMatchObject({ name: 'AbortError' });
    expect(client.from).not.toHaveBeenCalled();
  });
});

describe('Supabase moderation service', () => {
  it('requires the server role for queue, details and decision history', async () => {
    client.rpc.mockReturnValue(query('buyer'));
    await expect(moderation.listQueue()).rejects.toMatchObject({ code: 'forbidden' });
    await expect(moderation.getDish(dish.id)).rejects.toMatchObject({ code: 'forbidden' });
    await expect(moderation.listDecisionHistory(dish.id)).rejects.toMatchObject({ code: 'forbidden' });
    expect(client.rpc.mock.calls).toEqual(Array(3).fill(['get_my_role']));
    expect(client.from).not.toHaveBeenCalled();
  });

  it('returns pending submissions by default and never lists drafts when browsing all', async () => {
    asModerator();
    const pending = query([dish]);
    const all = query([dish]);
    client.from.mockReturnValueOnce(pending).mockReturnValueOnce(all);
    const result = await moderation.listQueue();
    expect(result[0]).toMatchObject({ id: dish.id, submissionId: submission, photos: [{ id: 'photo' }] });
    expect(pending.eq).toHaveBeenCalledWith('status', 'pending');
    expect(pending.is).toHaveBeenCalledWith('deleted_at', null);
    await moderation.listQueue({ status: 'all', limit: 1 });
    expect(all.neq).toHaveBeenCalledWith('status', 'draft');
    expect(all.range).toHaveBeenCalledWith(0, 0);
  });

  it('returns details and maps missing or RLS-hidden records to null', async () => {
    asModerator();
    const found = query(dish);
    client.from.mockReturnValueOnce(found).mockReturnValueOnce(query(null));
    await expect(moderation.getDish(dish.id)).resolves.toMatchObject({ id: dish.id, submissionId: submission });
    expect(found.eq).toHaveBeenCalledWith('id', dish.id);
    expect(found.neq).toHaveBeenCalledWith('status', 'draft');
    await expect(moderation.getDish('private-draft')).resolves.toBeNull();
  });

  it('reads a pending seller name through the profile summary RPC and coalesces duplicate IDs', async () => {
    asModerator();
    const role = query('moderator');
    const profile = query({ display_name: 'Кухар з неопублікованою стравою' });
    client.rpc.mockReturnValueOnce(role).mockReturnValueOnce(profile);
    const signal = new AbortController().signal;
    const result = await moderation.getSellerNames([cook, cook], { accountId: moderator, signal });
    expect(result).toEqual(new Map([[cook, 'Кухар з неопублікованою стравою']]));
    expect(client.rpc.mock.calls).toEqual([['get_my_role'], ['get_profile_summary', { profile_id: cook }]]);
    expect(profile.select).toHaveBeenCalledWith('display_name');
    expect(profile.abortSignal).toHaveBeenCalledWith(signal);
  });

  it('does not request moderation data for a different or aborted account', async () => {
    asModerator();
    await expect(moderation.listQueue({}, { accountId: buyer })).rejects.toMatchObject({ code: 'account_changed' });
    const controller = new AbortController();
    controller.abort();
    await expect(moderation.getDish(dish.id, { accountId: moderator, signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    expect(client.rpc).not.toHaveBeenCalled();
    expect(client.from).not.toHaveBeenCalled();
  });

  it('maps the server readiness rejection without reporting an uncertain write', async () => {
    asModerator();
    const prepared = await moderation.prepareDecision(approval);
    client.rpc.mockReturnValue(rejectsWith('23514', 'Dish is incomplete, expired or has unconfirmed photos'));
    await expect(moderation.submitDecision(prepared)).rejects.toMatchObject({ code: 'dish_incomplete', outcomeUnknown: false });
  });

  it('maps decision history including historical nulls and keeps the owner reason on a separate read', async () => {
    asModerator();
    const history = query([decision]);
    const reason = query({ moderation_reason: 'Відсутні фото' });
    client.from.mockReturnValueOnce(history).mockReturnValueOnce(reason);
    await expect(moderation.listDecisionHistory(dish.id)).resolves.toEqual([{
      id: decision.id, dishId: dish.id, moderatorId: moderator, moderatorName: decision.moderator_name,
      decision: 'approved', previousStatus: 'pending', newStatus: 'published',
      reason: undefined, decidedAt: stamp, submissionId: null, requestId: null,
    }]);
    expect(history.eq).toHaveBeenCalledWith('dish_id', dish.id);
    asUser(cook);
    await expect(moderation.getOwnRejectionReason(dish.id)).resolves.toBe('Відсутні фото');
    expect(reason.select).toHaveBeenCalledWith('moderation_reason');
    expect(reason.eq.mock.calls).toEqual([['id', dish.id], ['owner_id', cook], ['status', 'rejected']]);
  });

  it('submits an approval with both UUIDs and without a rejection reason', async () => {
    asModerator();
    const prepared = await moderation.prepareDecision(approval);
    expect(Object.isFrozen(prepared)).toBe(true);
    expect(prepared.requestId).toMatch(/^[0-9a-f-]{36}$/);
    client.rpc.mockReturnValue(query({ ...dish, status: 'published' }));
    await expect(moderation.submitDecision(prepared)).resolves.toMatchObject({ submissionId: submission, status: 'published' });
    expect(client.rpc).toHaveBeenLastCalledWith('write_dish', {
      action: 'approve', dish_id: dish.id, details: { submission_id: submission, request_id: prepared.requestId },
    });
  });

  it('retries the identical rejection after loss and distinguishes the UUID conflict', async () => {
    asModerator();
    const prepared = await moderation.prepareDecision({ ...approval, action: 'reject', reason: '  Уточніть склад  ' });
    client.rpc.mockClear().mockReturnValueOnce(query(null, { message: 'Disconnected' }, 0))
      .mockReturnValueOnce(query({ ...dish, status: 'rejected', moderation_reason: 'Уточніть склад' }))
      .mockReturnValueOnce(rejectsWith('22023', 'Request UUID is already used for a different moderation decision'));
    await expect(moderation.submitDecision(prepared)).rejects.toMatchObject({ code: 'network_error', outcomeUnknown: true });
    await expect(moderation.submitDecision(prepared)).resolves.toMatchObject({ status: 'rejected', moderationReason: 'Уточніть склад' });
    const expected = {
      action: 'reject', dish_id: dish.id, details: { submission_id: submission, request_id: prepared.requestId },
      rejection_reason: 'Уточніть склад',
    };
    expect(client.rpc.mock.calls).toEqual(Array(2).fill(['write_dish', expected]));
    await expect(moderation.submitDecision({ ...prepared, action: 'reject', reason: 'Інше рішення' })).rejects.toMatchObject({
      code: 'idempotency_conflict', outcomeUnknown: false,
    });
  });

  it('recognizes a stale submission returned directly by the RPC', async () => {
    asModerator();
    const prepared = await moderation.prepareDecision(approval);
    client.rpc.mockReturnValue(rejectsWith('23514', 'Dish submission has changed'));
    await expect(moderation.submitDecision(prepared)).rejects.toMatchObject({ code: 'stale_submission' });
    expect(client.from).not.toHaveBeenCalled();
  });

  it('distinguishes a lost race, a replay for a prior submission and an unavailable record', async () => {
    asModerator();
    const prepared = await moderation.prepareDecision(approval);
    client.rpc.mockReturnValueOnce(rejectsWith('42501', 'Dish is unavailable for this operation'))
      .mockReturnValueOnce(rejectsWith('23514', 'Decision already recorded for a previous dish state'))
      .mockReturnValueOnce(rejectsWith('42501', 'Dish is unavailable for this operation'));
    client.from.mockReturnValueOnce(query({ moderation_submission_id: submission }))
      .mockReturnValueOnce(query({ moderation_submission_id: nextSubmission })).mockReturnValueOnce(query(null));
    await expect(moderation.submitDecision(prepared)).rejects.toMatchObject({ code: 'dish_status_changed' });
    await expect(moderation.submitDecision(prepared)).rejects.toMatchObject({ code: 'stale_submission' });
    await expect(moderation.submitDecision(prepared)).rejects.toMatchObject({ code: 'not_found' });
  });

  it('rejects blank reasons, invalid UUIDs, changed accounts and missing sessions', async () => {
    asModerator();
    const prepared = await moderation.prepareDecision(approval);
    client.rpc.mockClear();
    await expect(moderation.prepareDecision({ ...approval, action: 'reject', reason: '   ' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(moderation.submitDecision({ ...prepared, requestId: '' })).rejects.toMatchObject({ code: 'invalid_input' });
    asUser(cook);
    await expect(moderation.submitDecision(prepared)).rejects.toMatchObject({ code: 'account_changed', outcomeUnknown: false });
    asUser(null);
    await expect(moderation.submitDecision(prepared)).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(client.rpc).not.toHaveBeenCalled();
  });
});
