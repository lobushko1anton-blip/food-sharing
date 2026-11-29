import type { SupabaseClient } from '@supabase/supabase-js';
import {
  fromDishRatingRow, fromPublicReviewRow, fromReviewRow, fromSellerRatingRow,
  type DishRatingRow, type PublicReviewRow, type ReviewRow, type SellerRatingRow, type SupabaseSellerRating,
} from './supabaseReviewMapper';
import {
  createReviewModerationRequest, pageRange, requireId, requireResult, requireUuid,
  SupabaseReviewModerationError, type ReviewModerationPage,
} from './supabaseReviewModerationRequest';

export type { SupabaseDishRating, SupabasePublicReview, SupabaseReview, SupabaseSellerRating } from './supabaseReviewMapper';
export { SupabaseReviewModerationError } from './supabaseReviewModerationRequest';

export type SupabaseReviewInput = Readonly<{ bookingId: string; quality: number; freshness: number; text: string }>;

export function createSupabaseReviewService(getClient?: () => SupabaseClient) {
  const { publicRequest, signedRequest } = createReviewModerationRequest(getClient);

  return {
    // The booking is the server's idempotency key. After an uncertain response, resend the same input.
    async createReview({ bookingId, quality, freshness, text }: SupabaseReviewInput) {
      requireId(bookingId);
      const body = text.trim();
      if (![quality, freshness].every(score => Number.isInteger(score) && score >= 1 && score <= 5)
        || !body || body.length > 1000 || body.includes('\0')) {
        throw new SupabaseReviewModerationError('invalid_input');
      }
      return signedRequest(async ({ client, query }) => {
        const result = await query(() => client.rpc('create_review', {
          p_booking_id: bookingId, p_quality: quality, p_freshness: freshness, p_body: body,
        }).single<ReviewRow>(), true);
        return fromReviewRow(requireResult(result, true));
      }, { write: true });
    },

    async listDishReviews(dishId: string, page: ReviewModerationPage = {}) {
      requireId(dishId);
      const range = pageRange(page);
      return publicRequest(async ({ client, query }) => {
        const rows = await query(() => client.from('dish_reviews').select('*').eq('dish_id', dishId)
          .order('created_at', { ascending: false, nullsFirst: false }).order('id').range(...range)
          .overrideTypes<PublicReviewRow[], { merge: false }>());
        return requireResult(rows).map(fromPublicReviewRow);
      });
    },

    async getDishRating(dishId: string) {
      requireId(dishId);
      return publicRequest(async ({ client, query }) => {
        const row = await query(() => client.from('dish_ratings').select('*').eq('dish_id', dishId).maybeSingle<DishRatingRow>());
        return row ? fromDishRatingRow(row) : null;
      });
    },

    async getSellerRatings(sellerIds: readonly string[], signal?: AbortSignal): Promise<ReadonlyMap<string, SupabaseSellerRating>> {
      sellerIds.forEach(requireUuid);
      const ids = [...new Set(sellerIds.map(id => id.toLowerCase()))];
      if (ids.length === 0) return new Map();
      if (ids.length > 100) throw new SupabaseReviewModerationError('invalid_input');
      return publicRequest(async ({ client, query }) => {
        const rows = await query(() => {
          const request = client.rpc('get_seller_ratings', { p_seller_ids: ids })
            .select('seller_id,seller_display_name,rating,review_count');
          return (signal ? request.abortSignal(signal) : request).overrideTypes<SellerRatingRow[], { merge: false }>();
        });
        if (!Array.isArray(rows)) throw new SupabaseReviewModerationError('unexpected_error');
        return new Map(rows.map(row => [row.seller_id, fromSellerRatingRow(row)]));
      });
    },

    async getReviewForBooking(bookingId: string) {
      requireId(bookingId);
      return signedRequest(async ({ client, accountId, query }) => {
        const row = await query(() => client.from('reviews').select('*').eq('booking_id', bookingId)
          .eq('buyer_id', accountId).maybeSingle<ReviewRow>());
        return row ? fromReviewRow(row) : null;
      });
    },

    async listMyReviews(direction: 'written' | 'received', page: ReviewModerationPage = {},
      options: { accountId?: string; signal?: AbortSignal } = {}) {
      if (direction !== 'written' && direction !== 'received') throw new SupabaseReviewModerationError('invalid_input');
      const range = pageRange(page);
      const participant = direction === 'written' ? 'buyer_id' : 'seller_id';
      return signedRequest(async ({ client, accountId, query }) => {
        options.signal?.throwIfAborted();
        const rows = await query(() => {
          const request = client.from('reviews').select('*').eq(participant, accountId)
            .order('created_at', { ascending: false, nullsFirst: false }).order('id').range(...range);
          return (options.signal ? request.abortSignal(options.signal) : request).overrideTypes<ReviewRow[], { merge: false }>();
        });
        return requireResult(rows).map(fromReviewRow);
      }, options);
    },
  };
}

export const supabaseReviewService = createSupabaseReviewService();
