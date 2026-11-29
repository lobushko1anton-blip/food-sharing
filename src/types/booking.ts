import type { PostalAddress } from './address';

export type BookingStatus = 'active' | 'received' | 'cancelled';
export type PickupWindowIssue = 'invalid' | 'past' | 'at-or-after-expiration';

export interface Booking {
  id: string;
  userId: string;
  sellerId?: string;
  buyerName?: string;
  dishId: string;
  dishTitle: string;
  dishImageUrl: string;
  sellerName: string;
  location: string;
  pickupAddress?: PostalAddress;
  portions: number;
  unitPrice: number;
  isFree: boolean;
  totalPrice: number;
  status: BookingStatus;
  createdAt?: string | null;
  reference?: string;
  pickupAt?: string;
  sellerComment?: string;
  cancelledAt?: string;
  receivedAt?: string;
}

export interface BookingActionResult {
  ok: boolean;
  booking?: Booking;
  error?: string;
  pickupIssue?: PickupWindowIssue;
  field?: 'portions' | 'comment';
  commentError?: string;
}

export type BookingUpdateResult = { ok: boolean; error?: string; ignore?: boolean };
