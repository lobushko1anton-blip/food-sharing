import type { Booking } from '../types/booking';
import { dishService } from './dishService';
import { storageService } from './storageService';

export const BOOKINGS_STORAGE_KEY = 'food_sharing_bookings_v1';

/** Відображуваний номер також для старих заявок зі збереженим ID. */
export const bookingReference = (booking: Pick<Booking, 'id' | 'reference'>): string =>
  booking.reference || `FS-${booking.id.replace(/[^a-z\d]/gi, '').slice(-8).toUpperCase()}`;

function isBooking(item: unknown): item is Booking {
  if (!item || typeof item !== 'object') return false;
  const booking = item as Record<string, unknown>;
  return typeof booking.id === 'string' && typeof booking.userId === 'string' &&
    typeof booking.dishId === 'string' && typeof booking.dishTitle === 'string' && typeof booking.portions === 'number' &&
    (booking.status === 'active' || booking.status === 'received' || booking.status === 'cancelled') &&
    (booking.createdAt == null || typeof booking.createdAt === 'string');
}

export function readAllBookings(): Booking[] {
  const raw = storageService.get<unknown>(BOOKINGS_STORAGE_KEY, []);
  return Array.isArray(raw) ? raw.filter(isBooking) : [];
}

export function bookingSellerId(booking: Booking): string | undefined {
  return booking.sellerId || dishService.getById(booking.dishId)?.ownerId;
}
