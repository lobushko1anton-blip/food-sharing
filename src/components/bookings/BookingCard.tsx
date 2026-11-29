import type { ReactNode, Ref } from 'react';
import { Link } from 'react-router-dom';
import { CalendarClock, ChefHat, Clock3, MapPin, UserRound } from 'lucide-react';
import { highlightedBookingClass } from '../../hooks/useBookingFocus';
import { bookingReference, parseBookingTimestamp } from '../../services/bookingService';
import type { Booking } from '../../types/booking';
import { formatPickupAddress } from '../../utils/address';

export const bookingPrimaryActionClass = 'btn-brand min-h-10 w-full gap-2 !px-2 !py-2 text-center text-sm';
export const bookingSecondaryActionClass = 'flex min-h-10 w-full items-center justify-center gap-2 rounded-xl border border-brand-700 bg-white px-2 py-2 text-center text-sm font-semibold text-brand-700 dark:bg-[#1d2b3b] dark:text-brand-400';

const dateFormat = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const statuses = {
  active: { buyer: 'Очікує отримання', seller: 'Очікує отримання', className: 'border-amber-500 text-amber-800 dark:text-amber-200' },
  received: { buyer: 'Отримане', seller: 'Передано', className: 'border-green-600 text-green-700 dark:text-green-300' },
  cancelled: { buyer: 'Скасоване', seller: 'Скасовано', className: 'border-red-500 text-red-600 dark:text-red-300' },
};

function BookingDates({ booking, seller, server }: { booking: Booking; seller: boolean; server: boolean }) {
  const created = parseBookingTimestamp(booking.createdAt);
  const received = !seller && booking.status === 'received' ? parseBookingTimestamp(booking.receivedAt) : null;
  const pickup = received ?? parseBookingTimestamp(booking.pickupAt);
  const pickupLabel = received !== null ? (server ? 'Отримання підтверджено' : 'Отримано') : booking.status === 'cancelled' ? 'Було заплановано'
    : seller || booking.status === 'received' ? 'Заплановане отримання' : 'Отримання';

  return <>
    <p className="page-subtitle flex items-start gap-1 text-xs">
      <Clock3 size={13} className="mt-0.5 shrink-0" aria-hidden="true"/>
      <span>{created === null ? 'Дата створення невідома' : <>Створено: <time dateTime={booking.createdAt ?? undefined}>{dateFormat.format(created)}</time></>}</span>
    </p>
    <p className="page-subtitle flex items-start gap-1 text-xs">
      <CalendarClock size={13} className="mt-0.5 shrink-0" aria-hidden="true"/>
      <span>{seller && pickup === null ? 'Час отримання невідомий' : <>{pickupLabel}: {pickup === null ? 'час невідомий'
        : <time dateTime={received !== null ? booking.receivedAt : booking.pickupAt}>{dateFormat.format(pickup)}</time>}</>}</span>
    </p>
  </>;
}

export function BookingCard({ booking, variant, actions, cardRef, selected = false, highlighted = false, cover, server = false }: {
  booking: Booking; variant: 'buyer' | 'seller'; actions: ReactNode; cardRef?: Ref<HTMLElement>; selected?: boolean; highlighted?: boolean; cover?: ReactNode; server?: boolean;
}) {
  const reference = bookingReference(booking);
  const status = statuses[booking.status];
  const dishLink = `/dishes/${booking.dishId}`;
  const seller = variant === 'seller';

  return <article ref={cardRef} tabIndex={selected ? -1 : undefined} aria-label={selected ? `Заявка ${reference}` : undefined}
    className={`panel !border-brand-700/50 p-4 sm:p-5 ${highlighted ? highlightedBookingClass : selected ? 'scroll-mt-24' : ''}`}>
    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 text-xs">
      <span className="min-w-0 break-words font-semibold text-brand-700 dark:text-brand-400">Номер заявки: {reference}</span>
      <span className={`rounded-lg border px-2.5 py-1 font-medium ${status.className}`}>{status[variant]}</span>
    </div>
    <div className="grid grid-cols-[84px_minmax(0,1fr)] items-start gap-3 sm:grid-cols-[108px_minmax(0,1fr)_auto] sm:gap-4">
      <Link to={dishLink} aria-label={booking.dishTitle}>
        {cover ?? (booking.dishImageUrl ? <img src={booking.dishImageUrl} alt={booking.dishTitle} className="h-24 w-[84px] rounded-xl bg-white object-cover sm:h-28 sm:w-[108px]"/>
          : <span className="block h-24 w-[84px] rounded-xl bg-slate-100 dark:bg-slate-800 sm:h-28 sm:w-[108px]" aria-hidden="true"/>)}
      </Link>
      <div className="min-w-0 space-y-1">
        <Link to={dishLink} className="block break-words font-bold hover:underline">{booking.dishTitle}</Link>
        {seller ? <p className="page-subtitle flex items-start gap-1 text-xs"><UserRound size={13} className="mt-0.5 shrink-0" aria-hidden="true"/>
          <span className="min-w-0 break-words">{booking.buyerName ? `Покупець: ${booking.buyerName}` : 'Ім’я покупця невідоме'}</span>
        </p> : <>
          <p className="page-subtitle flex items-start gap-1 text-xs"><ChefHat size={13} className="shrink-0" aria-hidden="true"/><span className="min-w-0 break-words">{booking.sellerName} — домашня кухня</span></p>
          <p className="page-subtitle flex items-start gap-1 text-xs"><MapPin size={13} className="shrink-0" aria-hidden="true"/><span className="min-w-0 break-words">{formatPickupAddress(booking.dishId, booking.location, booking.pickupAddress)}</span></p>
        </>}
        <BookingDates booking={booking} seller={seller} server={server}/>
        <p className="text-xs">{booking.portions} {booking.portions === 1 ? 'порція' : 'порції'}</p>
      </div>
      <div className="col-span-2 flex items-baseline justify-between gap-2 border-t border-brand-700/15 pt-2 text-sm sm:col-span-1 sm:flex-col sm:items-end sm:justify-center sm:border-t-0 sm:pt-0">
        <span className="page-subtitle text-xs">Сума</span><strong className="whitespace-nowrap text-base">{booking.isFree ? 'Безкоштовно' : `${booking.totalPrice} грн`}</strong>
      </div>
    </div>
    <div className="mt-4 grid grid-cols-1 gap-2 border-t border-brand-700/20 pt-3 sm:grid-cols-3">{actions}</div>
  </article>;
}
