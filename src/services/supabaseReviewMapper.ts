import type { RatingSummary } from '../utils/reviews';
import type { Review } from './reviewService';

export interface PublicReviewRow {
  id: string;
  dish_id: string;
  buyer_name: string;
  quality: number;
  freshness: number;
  rating: number;
  body: string;
  created_at: string | null;
  updated_at: string | null;
}

export interface ReviewRow extends PublicReviewRow {
  booking_id: string;
  buyer_id: string;
  seller_id: string;
  hidden_at: string | null;
}

export interface DishRatingRow {
  dish_id: string;
  rating: number | null;
  review_count: number;
}

export interface SellerRatingRow extends Omit<DishRatingRow, 'dish_id'> {
  seller_id: string;
  seller_display_name: string | null;
}

export type SupabasePublicReview = Omit<Review, 'bookingId' | 'buyerId' | 'createdAt'> & {
  rating: number;
  createdAt: string | null;
  updatedAt: string | null;
};

export type SupabaseReview = SupabasePublicReview & Pick<Review, 'bookingId' | 'buyerId'> & {
  sellerId: string;
  hiddenAt: string | null;
};

export type SupabaseDishRating = RatingSummary & { dishId: string };
export type SupabaseSellerRating = RatingSummary & { sellerId: string; sellerDisplayName: string | null };

export function fromPublicReviewRow(row: PublicReviewRow): SupabasePublicReview {
  return {
    id: row.id, dishId: row.dish_id, buyerName: row.buyer_name, quality: row.quality, freshness: row.freshness,
    rating: row.rating, text: row.body, createdAt: row.created_at, updatedAt: row.updated_at,
  };
}

export function fromReviewRow(row: ReviewRow): SupabaseReview {
  return {
    ...fromPublicReviewRow(row),
    bookingId: row.booking_id, buyerId: row.buyer_id, sellerId: row.seller_id, hiddenAt: row.hidden_at,
  };
}

export function fromDishRatingRow(row: DishRatingRow): SupabaseDishRating {
  return { dishId: row.dish_id, rating: row.rating, count: row.review_count };
}

export function fromSellerRatingRow(row: SellerRatingRow): SupabaseSellerRating {
  return {
    sellerId: row.seller_id, sellerDisplayName: row.seller_display_name, rating: row.rating, count: row.review_count,
  };
}
