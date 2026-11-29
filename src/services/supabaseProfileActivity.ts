import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';
import type { User } from '../types/user';
import type { RatingSummary } from '../utils/reviews';
import { fromReviewRow, type ReviewRow, type SellerRatingRow, type SupabaseReview } from './supabaseReviewMapper';

type CountKey =
  | 'allBookings' | 'activeBookings' | 'receivedBookings' | 'writtenReviews'
  | 'ownDishes' | 'pendingDishes' | 'approvedDishes' | 'rejectedDishes' | 'allDecisions';

export type ProfileReviewPage = { reviews: SupabaseReview[]; hasMore: boolean };

export type SupabaseProfileActivity = {
  counts: Partial<Record<CountKey, number>>;
  rating?: RatingSummary;
  reviewPage?: ProfileReviewPage;
  incomplete: boolean;
};

async function requireProfileSession(client: SupabaseClient, id: string, signal: AbortSignal) {
  signal.throwIfAborted();
  const { data, error } = await client.auth.getSession();
  signal.throwIfAborted();
  if (error || data.session?.user.id !== id) throw new Error('Потрібна активна сесія цього акаунта.');
  return `Bearer ${data.session.access_token}`;
}

async function readReviewPage(
  client: SupabaseClient, id: string, isCook: boolean, authorization: string, signal: AbortSignal, offset: number, limit: number,
): Promise<ProfileReviewPage> {
  const base = client.from('reviews')
    .select('id,dish_id,booking_id,buyer_id,seller_id,buyer_name,quality,freshness,rating,body,created_at,updated_at,hidden_at')
    .eq(isCook ? 'seller_id' : 'buyer_id', id);
  const query = isCook ? base.is('hidden_at', null) : base;
  // The inclusive extra row indicates whether another page exists.
  const response = await query.order('created_at', { ascending: false, nullsFirst: false }).order('id')
    .range(offset, offset + limit).setHeader('Authorization', authorization).abortSignal(signal)
    .overrideTypes<ReviewRow[], { merge: false }>();
  if (response.error || !response.data) throw new Error('Відгуки недоступні.');
  const reviews = response.data.slice(0, limit).map(row => {
    const review = fromReviewRow(row);
    const timestamp = review.createdAt ? Date.parse(review.createdAt) : NaN;
    // PostgreSQL can include microseconds. The shared review view expects an ISO timestamp in milliseconds.
    return { ...review, createdAt: Number.isFinite(timestamp) ? new Date(timestamp).toISOString() : null };
  });
  return { reviews, hasMore: response.data.length > limit };
}

export async function loadSupabaseProfileReviewPage(
  account: Pick<User, 'id' | 'role'>, offset: number, signal: AbortSignal, client: SupabaseClient = getSupabaseClient(),
) {
  if (account.role === 'moderator') throw new Error('Відгуки недоступні для цієї ролі.');
  const authorization = await requireProfileSession(client, account.id, signal);
  const page = await readReviewPage(client, account.id, account.role === 'cook', authorization, signal, offset, 50);
  await requireProfileSession(client, account.id, signal);
  return page;
}

export async function loadSupabaseProfileActivity(
  account: Pick<User, 'id' | 'role'>,
  signal: AbortSignal,
  client: SupabaseClient = getSupabaseClient(),
): Promise<SupabaseProfileActivity> {
  const authorization = await requireProfileSession(client, account.id, signal);
  const id = account.id;
  const isCook = account.role === 'cook';
  const isModerator = account.role === 'moderator';
  const party = isCook ? 'seller_id' : 'buyer_id';

  const dishes = () => client.from('dishes').select('id', { count: 'exact', head: true }).is('deleted_at', null);
  const decisions = () => client.from('moderation_decisions').select('id', { count: 'exact', head: true }).eq('moderator_id', id);
  const bookings = () => client.from('bookings').select('id', { count: 'exact', head: true }).eq(party, id);
  const countQueries = isModerator ? {
    pendingDishes: dishes().eq('status', 'pending'),
    approvedDishes: decisions().eq('decision', 'approved'),
    rejectedDishes: decisions().eq('decision', 'rejected'),
    allDecisions: decisions(),
  } : {
    activeBookings: bookings().eq('status', 'active'),
    receivedBookings: bookings().eq('status', 'received'),
    ...(isCook
      ? { ownDishes: dishes().eq('owner_id', id) }
      : {
        allBookings: bookings(),
        writtenReviews: client.from('reviews').select('id', { count: 'exact', head: true }).eq('buyer_id', id),
      }),
  };
  const counts: SupabaseProfileActivity['counts'] = {};
  const countResults = Promise.allSettled(Object.entries(countQueries).map(async ([key, query]) => {
    if (!query) return;
    const response = await query.setHeader('Authorization', authorization).abortSignal(signal);
    if (response.error || response.count === null || !Number.isSafeInteger(response.count) || response.count < 0) {
      throw new Error('Точну кількість не отримано.');
    }
    counts[key as CountKey] = response.count;
  }));

  async function sellerRating() {
    if (!isCook) return undefined;
    const response = await client.rpc('get_seller_ratings', { p_seller_ids: [id] })
      .select('seller_id,rating,review_count').setHeader('Authorization', authorization).abortSignal(signal)
      .overrideTypes<Pick<SellerRatingRow, 'seller_id' | 'rating' | 'review_count'>[], { merge: false }>();
    const rows = response.data;
    if (response.error || !Array.isArray(rows)) throw new Error('Рейтинг недоступний.');
    const row = rows.find(item => item.seller_id === id);
    if (!row || !Number.isSafeInteger(row.review_count) || row.review_count < 0
      || (row.rating !== null && !Number.isFinite(row.rating))) throw new Error('Рейтинг недоступний.');
    return { rating: row.rating, count: row.review_count };
  }

  const [[reviewResult, ratingResult], countOutcomes] = await Promise.all([
    Promise.allSettled([isModerator ? undefined : readReviewPage(client, id, isCook, authorization, signal, 0, 6), sellerRating()]), countResults,
  ]);
  await requireProfileSession(client, id, signal);
  return {
    counts,
    reviewPage: reviewResult.status === 'fulfilled' ? reviewResult.value : undefined,
    rating: ratingResult.status === 'fulfilled' ? ratingResult.value : undefined,
    incomplete: reviewResult.status === 'rejected' || ratingResult.status === 'rejected'
      || countOutcomes.some(result => result.status === 'rejected'),
  };
}
