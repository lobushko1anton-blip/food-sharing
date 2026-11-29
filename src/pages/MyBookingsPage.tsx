import type { FC, ReactNode } from 'react';
import { useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { XCircle, CheckCircle2, Lock, ShoppingBag, MessageCircle, Eye, Star } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { bookingService } from '../services/bookingService';
import type { Booking, BookingUpdateResult } from '../types/booking';
import { reviewService } from '../services/reviewService';
import { messageLink } from '../utils/messageLinks';
import { useBookingFocus } from '../hooks/useBookingFocus';
import { BookingCard, bookingPrimaryActionClass, bookingSecondaryActionClass } from '../components/bookings/BookingCard';
import { BookingStatusFilters, filterBookings, type BookingFilter } from '../components/bookings/BookingStatusFilters';

export const MyBookingsPage: FC = () => {
  const { user } = useAuth();
  const [bookings, setBookings] = useState<Booking[]>(() =>
    user && user.role === 'buyer' ? bookingService.getByUserId(user.id) : []
  );

  if (!user) {
    return (
      <div className="max-w-lg mx-auto py-10">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-8 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-full bg-brand-50 dark:bg-brand-700/20 text-brand-700 dark:text-brand-400 mx-auto flex items-center justify-center">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold">Увійдіть, щоб переглянути бронювання</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Історія та керування бронюваннями доступні авторизованим покупцям.
          </p>
          <Link
            to="/login"
            state={{ from: '/my-bookings' }}
            className="inline-block px-5 py-2.5 rounded-xl bg-brand-700 hover:bg-brand-600 text-white font-medium text-sm transition-colors"
          >
            Увійти в акаунт
          </Link>
        </div>
      </div>
    );
  }

  if (user.role !== 'buyer') {
    return (
      <div className="max-w-lg mx-auto py-10 text-center space-y-4">
        <h1 className="text-2xl font-bold">Мої бронювання</h1>
        <p className="text-sm text-slate-600 dark:text-slate-400">
          Цей розділ призначений для користувачів із роллю «Покупець».
        </p>
        <Link
          to="/"
          className="inline-block px-5 py-2.5 rounded-xl bg-brand-700 hover:bg-brand-600 text-white font-medium text-sm"
        >
          Перейти до каталогу
        </Link>
      </div>
    );
  }

  return <MyBookingsView bookings={bookings} hasReview={id => Boolean(reviewService.getByBooking(id))}
    cancel={id => {
      const result = bookingService.cancelBooking(user.id, id);
      if (result.ok) setBookings(bookingService.getByUserId(user.id));
      return result;
    }} />;
};

export function MyBookingsView({ bookings, hasReview, cancel, pendingId, renderCover, accountId }: {
  bookings: Booking[]; hasReview: (id: string) => boolean | undefined;
  cancel: (id: string) => BookingUpdateResult | Promise<BookingUpdateResult>;
  pendingId?: string | null; renderCover?: (booking: Booking) => ReactNode; accountId?: string;
}) {
  const location = useLocation();
  const selectedBookingId = new URLSearchParams(location.search).get('bookingId');
  const bookingState = location.state as { justBookedTitle?: string; bookingMessageWarning?: string; accountId?: string } | null;
  const justBookedTitle = bookingState?.accountId === accountId ? bookingState?.justBookedTitle : undefined;

  const [filter, setFilter] = useState<BookingFilter>('all');
  const bookingFocus = useBookingFocus(bookings.some(booking => booking.id === selectedBookingId) ? selectedBookingId : null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(() =>
    bookingState?.accountId === accountId && bookingState?.bookingMessageWarning
      ? {type:'error', text: bookingState.bookingMessageWarning}
      : justBookedTitle ? { type: 'success', text: `Страву «${justBookedTitle}» успішно заброньовано!` } : null
  );

  const handleCancel = async (id: string) => {
    const operation = cancel(id);
    const result = operation instanceof Promise ? await operation : operation;
    if (result.ignore) return;
    setFeedback(result.ok
      ? { type: 'success', text: 'Бронювання скасовано. Порції повернуто в доступний залишок.' }
      : { type: 'error', text: result.error || 'Не вдалося скасувати бронювання.' });
  };

  const filteredBookings = filterBookings(bookings, filter, selectedBookingId);

  return (
    <section className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">
            Мої бронювання
          </h1>
          <p className="mt-1 text-sm text-slate-600 dark:text-slate-400">
            Переглядайте активні замовлення або скасовуйте їх за потреби.
          </p>
        </div>

        {selectedBookingId !== null ? <Link to="/my-bookings" className="self-start text-sm font-semibold text-brand-700 underline dark:text-brand-400">
          Усі бронювання
        </Link> : <BookingStatusFilters bookings={bookings} filter={filter} onChange={setFilter}/>}
      </div>

      {feedback && (
        <div
          className={`flex items-center gap-2 p-3.5 rounded-xl text-sm border ${
            feedback.type === 'success'
              ? 'bg-brand-50 dark:bg-brand-700/20 text-brand-700 dark:text-brand-300 border-brand-200 dark:border-brand-700'
              : 'bg-blush dark:bg-rose-950/60 text-rose-800 dark:text-rose-200 border-rose-200 dark:border-rose-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <XCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {filteredBookings.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 dark:border-slate-700 p-10 text-center space-y-3">
          <ShoppingBag className="w-10 h-10 mx-auto text-slate-400" />
          <h2 className="text-lg font-semibold">{selectedBookingId === null ? 'Бронювань поки немає' : 'Заявку не знайдено'}</h2>
          {selectedBookingId === null && <><p className="text-sm text-slate-500 dark:text-slate-400">
            Оберіть домашню страву в каталозі, щоб оформити перше бронювання.
          </p>
          <Link
            to="/"
            className="inline-block mt-2 px-5 py-2.5 rounded-xl bg-brand-700 hover:bg-brand-600 text-white text-sm font-medium transition-colors"
          >
            Перейти до каталогу
          </Link></>}
        </div>
      ) : (
        <div className="space-y-3">
          <div className="flex items-center justify-between"><h2 className="text-lg font-semibold">Історія бронювань</h2><span className="page-subtitle text-xs">{filteredBookings.length} заявки</span></div>
          {filteredBookings.map((booking) => {
            const chatLink = messageLink({ bookingId: booking.id });
            const reviewed = hasReview(booking.id);
            const reviewHref = accountId ? `/review/${encodeURIComponent(booking.id)}`
              : reviewed ? `/dishes/${booking.dishId}` : `/review/${booking.id}`;
            const selected = booking.id === selectedBookingId;
            return <BookingCard key={booking.id} booking={booking} variant="buyer" selected={selected} cover={renderCover?.(booking)} server={Boolean(accountId)}
              highlighted={selected && bookingFocus.highlighted} cardRef={selected ? bookingFocus.target : undefined}
              actions={<>
                <Link to={`/dishes/${booking.dishId}`} className={bookingPrimaryActionClass}><Eye size={16}/> Переглянути</Link>
                <Link to={chatLink} className={bookingPrimaryActionClass}><MessageCircle size={16}/> Написати продавцю</Link>
                {booking.status === 'active' ? <button type="button" onClick={() => void handleCancel(booking.id)} disabled={Boolean(pendingId)} className="flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-[#d42323]/55 bg-white px-2 py-2 text-sm font-semibold text-[#b91c1c] hover:bg-red-50 dark:bg-[#381f28] dark:text-red-200"><XCircle size={16}/> {pendingId === booking.id ? 'Скасовуємо…' : 'Скасувати'}</button>
                  : booking.status === 'received' ? <Link to={reviewHref} className={bookingSecondaryActionClass}><Star size={16}/> {reviewed === undefined ? 'Відгук' : reviewed ? 'Переглянути відгук' : 'Залишити відгук'}</Link>
                  : <span aria-label="Заявку скасовано" className="flex min-h-10 w-full items-center justify-center rounded-xl border border-brand-700/25 px-2 py-2 text-sm opacity-60">Заявку скасовано</span>}
              </>}/>;
          })}
        </div>
      )}
    </section>
  );
}
