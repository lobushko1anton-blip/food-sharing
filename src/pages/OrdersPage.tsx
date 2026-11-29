import { useState, type ReactNode } from 'react';
import { CheckCircle2, Eye, MessageCircle, ShoppingBag, XCircle } from 'lucide-react';
import { Link, useSearchParams } from 'react-router-dom';
import { BookingCard, bookingPrimaryActionClass, bookingSecondaryActionClass } from '../components/bookings/BookingCard';
import { BookingStatusFilters, filterBookings, type BookingFilter } from '../components/bookings/BookingStatusFilters';
import { useAuth } from '../context/AuthContext';
import { useBookingFocus } from '../hooks/useBookingFocus';
import { bookingService } from '../services/bookingService';
import { bookingDetailsLink, messageLink } from '../utils/messageLinks';
import type { Booking, BookingUpdateResult } from '../types/booking';

export function OrdersPage() {
  const { user } = useAuth();
  const [bookings, setBookings] = useState(() => user?.role === 'cook' ? bookingService.getAllBySellerId(user.id) : []);
  if (!user || user.role !== 'cook') return <div className="panel">Розділ доступний кухарю після входу.</div>;

  return <OrdersView bookings={bookings} receive={id => {
    const result = bookingService.confirmReceived(user, id);
    setBookings(bookingService.getAllBySellerId(user.id));
    return result;
  }} />;
}

export function OrdersView({ bookings, receive, pendingId, renderCover }: {
  bookings: Booking[]; pendingId?: string | null; renderCover?: (booking: Booking) => ReactNode;
  receive: (id: string) => BookingUpdateResult | Promise<BookingUpdateResult>;
}) {
  const [params] = useSearchParams();
  const [filter, setFilter] = useState<BookingFilter>('all');
  const [feedback, setFeedback] = useState<{ ok: boolean; text: string } | null>(null);
  const selectedBookingId = params.get('bookingId');
  const bookingFocus = useBookingFocus(bookings.some(booking => booking.id === selectedBookingId) ? selectedBookingId : null);
  const visibleBookings = filterBookings(bookings, filter, selectedBookingId);
  const confirm = async (id: string) => {
    const operation = receive(id);
    const result = operation instanceof Promise ? await operation : operation;
    if (result.ignore) return;
    setFeedback({ ok: result.ok, text: result.ok
      ? 'Видачу страви підтверджено. Покупець тепер може залишити відгук.'
      : result.error || 'Не вдалося підтвердити видачу.' });
  };

  return <section className="space-y-6">
    <div className="flex flex-col justify-between gap-4 sm:flex-row sm:items-end">
      <div>
        <h1 className="text-2xl font-bold text-slate-900 dark:text-white sm:text-3xl">Замовлення моїх страв</h1>
        <p className="page-subtitle mt-1 text-sm">Підтверджуйте передавання замовлення покупцеві після фактичної видачі.</p>
      </div>
      {selectedBookingId !== null
        ? <Link to="/orders" className="self-start text-sm font-semibold text-brand-700 underline dark:text-brand-400">Усі замовлення</Link>
        : <BookingStatusFilters bookings={bookings} filter={filter} onChange={setFilter} receivedLabel="Передані"/>}
    </div>

    {feedback && <div role="status" className={`flex items-center gap-2 rounded-xl border p-3.5 text-sm ${feedback.ok
      ? 'border-brand-200 bg-brand-50 text-brand-700 dark:border-brand-700 dark:bg-brand-700/20 dark:text-brand-300'
      : 'border-rose-200 bg-blush text-rose-800 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200'}`}>
      {feedback.ok ? <CheckCircle2 size={16} className="shrink-0" aria-hidden="true"/> : <XCircle size={16} className="shrink-0" aria-hidden="true"/>}
      <span>{feedback.text}</span>
    </div>}

    {visibleBookings.length === 0 ? <div className="space-y-3 rounded-2xl border border-dashed border-slate-300 p-10 text-center dark:border-slate-700">
      <ShoppingBag aria-hidden="true" className="mx-auto h-10 w-10 text-slate-400"/>
      <h2 className="text-lg font-semibold">{selectedBookingId !== null ? 'Заявку не знайдено' : filter === 'all' ? 'Замовлень поки немає' : 'Замовлень із цим статусом немає'}</h2>
      {selectedBookingId !== null && <p className="page-subtitle text-sm">Заявка відсутня або недоступна для цього облікового запису.</p>}
    </div> : <div className="space-y-3">
      <h2 className="text-lg font-semibold">{selectedBookingId === null ? 'Історія замовлень' : 'Деталі заявки'}</h2>
      {visibleBookings.map(booking => {
        const selected = booking.id === selectedBookingId;
        return <BookingCard key={booking.id} booking={booking} variant="seller" selected={selected} cover={renderCover?.(booking)}
          highlighted={selected && bookingFocus.highlighted} cardRef={selected ? bookingFocus.target : undefined}
          actions={<>
            <Link to={selected ? `/dishes/${booking.dishId}` : bookingDetailsLink(booking.id, true)} className={bookingPrimaryActionClass}>
              <Eye size={16} className="shrink-0" aria-hidden="true"/> {selected ? 'Переглянути страву' : 'Переглянути заявку'}
            </Link>
            <Link to={messageLink({ bookingId: booking.id })} className={bookingPrimaryActionClass}>
              <MessageCircle size={16} className="shrink-0" aria-hidden="true"/> Написати покупцеві
            </Link>
            {booking.status === 'active' && <button type="button" className={bookingSecondaryActionClass} disabled={Boolean(pendingId)} onClick={() => void confirm(booking.id)}>
              <CheckCircle2 size={16} className="shrink-0" aria-hidden="true"/> {pendingId === booking.id ? 'Підтверджуємо…' : 'Підтвердити видачу'}
            </button>}
          </>}/>;
      })}
    </div>}
  </section>;
}
