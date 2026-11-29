import { useCallback, useEffect, useRef, useState } from 'react';
import { DishReadError } from '../components/dishes/DishReadStatus';
import { useAuth } from '../context/AuthContext';
import { useSupabaseDishRead } from '../hooks/useSupabaseDishRead';
import { SupabaseBookingError, supabaseBookingService, type SupabaseBooking } from '../services/supabaseBookingService';
import { supabaseReviewService } from '../services/supabaseReviewService';
import type { Booking } from '../types/booking';
import { MyBookingsView } from './MyBookingsPage';
import { OrdersView } from './OrdersPage';

const pageSize = 100;

export async function readBookingHistory(role: 'buyer' | 'cook', accountId: string, signal: AbortSignal) {
  const list = role === 'buyer' ? supabaseBookingService.listBuyerBookings : supabaseBookingService.listSellerBookings;
  const bookings = new Map<string, SupabaseBooking>();
  for (let offset = 0; ; offset += pageSize) {
    signal.throwIfAborted();
    const rows = await list({ accountId, signal, offset, limit: pageSize });
    for (const row of rows) bookings.set(row.id, row);
    if (rows.length < pageSize) return [...bookings.values()];
  }
}

async function readReviewedBookings(accountId: string, signal: AbortSignal) {
  const ids = new Set<string>();
  for (let offset = 0; ; offset += pageSize) {
    signal.throwIfAborted();
    const rows = await supabaseReviewService.listMyReviews('written', { offset, limit: pageSize }, { accountId, signal });
    for (const row of rows) ids.add(row.bookingId);
    if (rows.length < pageSize) return ids;
  }
}

function toBookingCardData(booking: SupabaseBooking): Booking {
  return {
    ...booking, dishImageUrl: '', pickupAt: booking.pickupAt ?? undefined,
    sellerComment: booking.sellerComment ?? undefined, cancelledAt: booking.cancelledAt ?? undefined,
    receivedAt: booking.receivedAt ?? undefined,
  };
}

export function SupabaseBookingHistoryPage({ role }: { role: 'buyer' | 'cook' }) {
  const { user } = useAuth();
  return user ? <BookingHistory key={`${role}:${user.id}`} role={role} accountId={user.id} /> : null;
}

function BookingHistory({ role, accountId }: { role: 'buyer' | 'cook'; accountId: string }) {
  const read = useCallback(async (signal: AbortSignal) => {
    const bookings = await readBookingHistory(role, accountId, signal);
    const reviewed = role === 'buyer' && bookings.some(row => row.status === 'received')
      ? await readReviewedBookings(accountId, signal).catch(() => {
        signal.throwIfAborted();
        return null;
      }) : new Set<string>();
    return { bookings, reviewed };
  }, [role, accountId]);
  const { state, retry } = useSupabaseDishRead(read);

  if (state.status === 'loading') return <p role="status" className="panel">{role === 'buyer' ? 'Завантажуємо бронювання…' : 'Завантажуємо замовлення…'}</p>;
  if (state.status === 'error') return <DishReadError message={role === 'buyer' ? 'Не вдалося завантажити бронювання.' : 'Не вдалося завантажити замовлення.'} retry={retry} />;
  return <LoadedHistory role={role} accountId={accountId} {...state.data} />;
}

function LoadedHistory({ role, accountId, bookings: initialBookings, reviewed }: {
  role: 'buyer' | 'cook'; accountId: string; bookings: SupabaseBooking[]; reviewed: Set<string> | null;
}) {
  const [bookings, setBookings] = useState(initialBookings);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const inFlight = useRef(false);
  const lifetime = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  async function update(id: string) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || inFlight.current) return { ok: false, ignore: true };
    inFlight.current = true;
    setPendingId(id);
    const options = { accountId, signal };
    try {
      const booking = role === 'buyer' ? await supabaseBookingService.cancelBooking(id, options)
        : await supabaseBookingService.confirmReceived(id, options);
      if (signal.aborted) return { ok: false, ignore: true };
      setBookings(current => current.map(row => row.id === booking.id ? booking : row));
      return { ok: true };
    } catch (cause) {
      if (signal.aborted) return { ok: false, ignore: true };
      return { ok: false, error: cause instanceof SupabaseBookingError ? cause.message : undefined };
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setPendingId(null);
    }
  }

  const photoIds = new Map(bookings.map(row => [row.id, row.coverPhotoId]));
  const props = {
    bookings: bookings.map(toBookingCardData), pendingId,
    renderCover: (booking: Booking) => {
      const photoId = photoIds.get(booking.id);
      return photoId ? <BookingCover key={photoId} bookingId={booking.id} accountId={accountId} title={booking.dishTitle} /> : undefined;
    },
  };
  return role === 'buyer' ? <MyBookingsView {...props} accountId={accountId} cancel={update} hasReview={id => reviewed?.has(id)} />
    : <OrdersView {...props} receive={update} />;
}

function BookingCover({ bookingId, accountId, title }: { bookingId: string; accountId: string; title: string }) {
  const container = useRef<HTMLSpanElement>(null);
  const [source, setSource] = useState<string>();
  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    let url: string | undefined;
    const load = async () => {
      try {
        const blob = await supabaseBookingService.downloadCoverPhoto(bookingId, { accountId, signal });
        if (blob && !signal.aborted) {
          url = URL.createObjectURL(blob);
          setSource(url);
        }
      } catch {
        // The card's placeholder also covers unavailable or unauthorized historical photos.
      }
    };

    let observer: IntersectionObserver | undefined;
    if (container.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (signal.aborted || !entries.some(entry => entry.isIntersecting)) return;
        observer?.disconnect();
        void load();
      });
      observer.observe(container.current);
    } else void load();
    return () => {
      controller.abort();
      observer?.disconnect();
      if (url) URL.revokeObjectURL(url);
    };
  }, [accountId, bookingId]);

  return <span ref={container} className="block h-24 w-[84px] overflow-hidden rounded-xl bg-slate-100 dark:bg-slate-800 sm:h-28 sm:w-[108px]">
    {source && <img src={source} alt={title} className="h-full w-full object-cover" onError={() => setSource(undefined)} />}
  </span>;
}
