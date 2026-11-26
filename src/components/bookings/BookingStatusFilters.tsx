import type { Booking, BookingStatus } from '../../types/booking';

export type BookingFilter = 'all' | BookingStatus;

export function filterBookings(bookings: Booking[], filter: BookingFilter, bookingId: string | null): Booking[] {
  return bookings.filter(booking => bookingId !== null ? booking.id === bookingId : filter === 'all' || booking.status === filter);
}

export function BookingStatusFilters({ bookings, filter, onChange, receivedLabel = 'Отримані' }: {
  bookings: Booking[]; filter: BookingFilter; onChange: (filter: BookingFilter) => void; receivedLabel?: string;
}) {
  const counts = { all: bookings.length, active: 0, received: 0, cancelled: 0 };
  for (const booking of bookings) counts[booking.status] += 1;
  const tabs = [['all', 'Усі'], ['active', 'Активні'], ['received', receivedLabel], ['cancelled', 'Скасовані']] as const;

  return <div role="group" aria-label="Статус заявки"
    className="flex max-w-full flex-wrap gap-1 self-start rounded-xl border border-slate-200 bg-slate-100 p-1 dark:border-slate-800 dark:bg-slate-900">
    {tabs.map(([key, label]) => <button key={key} type="button" aria-pressed={filter === key} onClick={() => onChange(key)}
      className={`rounded-lg px-3 py-1.5 text-xs font-medium transition-colors sm:text-sm ${filter === key
        ? 'bg-brand-700 text-white shadow-sm'
        : 'text-slate-600 hover:text-slate-900 dark:text-slate-300 dark:hover:text-white'}`}>
      {label} ({counts[key]})
    </button>)}
  </div>;
}
