import type { PostalAddress } from '../types/address';
import type { Booking, BookingStatus } from '../types/booking';

// The private photo is represented by its reference. Its bytes still require Storage permission.
export type SupabaseBooking = Omit<Booking, 'dishImageUrl' | 'reference' | 'sellerId' | 'buyerName' | 'createdAt'
  | 'pickupAt' | 'sellerComment' | 'cancelledAt' | 'receivedAt'> & {
  reference: string;
  sellerId: string;
  buyerName: string;
  requestId: string | null;
  coverPhotoId: string | null;
  pickupAt: string | null;
  dishExpiresAt: string | null;
  sellerComment: string | null;
  createdAt: string | null;
  updatedAt: string;
  receivedAt: string | null;
  handedOffAt: string | null;
  cancelledAt: string | null;
};

export interface BookingRow {
  id: string;
  reference: string;
  request_id: string | null;
  dish_id: string;
  buyer_id: string;
  seller_id: string;
  dish_title: string;
  buyer_name: string;
  seller_name: string;
  cover_photo_id: string | null;
  location: string;
  pickup_address: PostalAddress | null;
  portions: number;
  unit_price: number;
  is_free: boolean;
  total_price: number;
  status: BookingStatus;
  pickup_at: string | null;
  dish_expires_at: string | null;
  seller_comment: string | null;
  created_at: string | null;
  updated_at: string;
  received_at: string | null;
  handed_off_at: string | null;
  cancelled_at: string | null;
}

export function fromBookingRow(row: BookingRow): SupabaseBooking {
  return {
    id: row.id,
    reference: row.reference,
    requestId: row.request_id,
    dishId: row.dish_id,
    userId: row.buyer_id,
    sellerId: row.seller_id,
    dishTitle: row.dish_title,
    buyerName: row.buyer_name,
    sellerName: row.seller_name,
    coverPhotoId: row.cover_photo_id,
    location: row.location,
    pickupAddress: row.pickup_address ?? undefined,
    portions: row.portions,
    unitPrice: row.unit_price,
    isFree: row.is_free,
    totalPrice: row.total_price,
    status: row.status,
    pickupAt: row.pickup_at,
    dishExpiresAt: row.dish_expires_at,
    sellerComment: row.seller_comment,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    receivedAt: row.received_at,
    handedOffAt: row.handed_off_at,
    cancelledAt: row.cancelled_at,
  };
}
