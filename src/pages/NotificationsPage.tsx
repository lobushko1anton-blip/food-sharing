import { useEffect, useState, type MouseEvent } from 'react';
import { Link } from 'react-router-dom';
import { Bell, CalendarCheck2, CheckCheck, MessageCircle, ShieldCheck, Star, Timer } from 'lucide-react';
import { DishPublicCode } from '../components/dishes/DishPublicCode';
import { useAuth } from '../context/AuthContext';
import { bookingService } from '../services/bookingService';
import { BOOKINGS_STORAGE_KEY } from '../services/bookingStorage';
import { DISHES_STORAGE_KEY, dishService } from '../services/dishService';
import { messageService } from '../services/messageService';
import { NOTIFICATIONS_KEY, notificationService, type NoticeType } from '../services/notificationService';
import { reviewService } from '../services/reviewService';
import { moderationService } from '../services/moderationService';
import { noticeDetails } from '../utils/noticeDetails';

const filters = [
  ['all', 'Усі'], ['unread', 'Непрочитані'], ['booking', 'Бронювання'], ['message', 'Повідомлення'],
  ['moderation', 'Модерація'], ['expiration', 'Термін придатності'], ['review', 'Відгуки'],
] as const;
type NoticeFilter = typeof filters[number][0];
const icons: Record<NoticeType, typeof Bell> = {
  booking: CalendarCheck2, message: MessageCircle, moderation: ShieldCheck, expiration: Timer, review: Star,
};
const dateFormat = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export function NotificationsPage() {
  const { user } = useAuth();
  const [filter, setFilter] = useState<NoticeFilter>('all');
  const [error, setError] = useState('');
  const [, refresh] = useState(0);

  useEffect(() => {
    if (user?.role === 'cook') {
      notificationService.warnExpiring(user.id, dishService.getByOwnerId(user.id));
      refresh(value => value + 1);
    }
  }, [user]);

  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === NOTIFICATIONS_KEY || event.key === BOOKINGS_STORAGE_KEY || event.key === DISHES_STORAGE_KEY || event.key === null) {
        refresh(value => value + 1);
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  if (!user) return <section className="panel">Сповіщення доступні після <Link to="/login" className="underline" state={{ from: '/notifications' }}>входу</Link>.</section>;

  const notices = notificationService.getByUser(user.id);
  const visibleBookings = user.role === 'buyer' ? bookingService.getByUserId(user.id)
    : user.role === 'cook' ? bookingService.getAllBySellerId(user.id) : [];
  const bookings = new Map(visibleBookings.map(booking => [booking.id, booking]));
  const dishes = new Map(dishService.getAll().map(dish => [dish.id, dish]));
  const eventBookings = new Map<string, string>();
  if (notices.some(notice => !notice.bookingId && typeof notice.eventKey === 'string' && notice.eventKey.startsWith('review:'))) {
    for (const review of reviewService.getAll()) {
      if (bookings.has(review.bookingId)) eventBookings.set(`review:${review.id}`, review.bookingId);
    }
  }
  if (notices.some(notice => !notice.bookingId && typeof notice.eventKey === 'string' && notice.eventKey.startsWith('message:'))) {
    for (const message of messageService.getByUser(user.id)) {
      if (message.bookingId && bookings.has(message.bookingId)) eventBookings.set(`message:${message.id}`, message.bookingId);
    }
  }
  const hasModerationEvents = notices.some(notice => typeof notice.eventKey === 'string' && notice.eventKey.startsWith('moderation:'));
  const moderationDishes = new Map(hasModerationEvents
    ? moderationService.getAllDecisions().map(decision => [`moderation:${decision.id}`, decision.dishId]) : []);
  const entries = notices.map(notice => ({ notice, ...noticeDetails(notice, user.role, bookings, dishes, eventBookings, moderationDishes) }));
  const visible = entries.filter(entry => filter === 'all' || (filter === 'unread' ? !entry.notice.read : entry.type === filter));
  const hasUnread = notices.some(notice => !notice.read);

  function updateReadStatus(saved: boolean) {
    setError(saved ? '' : 'Не вдалося зберегти стан сповіщення.');
    if (saved) refresh(value => value + 1);
  }

  return <section className="mx-auto max-w-4xl space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-semibold">Сповіщення</h1>
      {notices.length > 0 && <button type="button" className="btn-brand gap-2 text-sm disabled:opacity-50" disabled={!hasUnread}
        onClick={() => updateReadStatus(notificationService.markAllRead(user.id))}>
        <CheckCheck size={17} aria-hidden="true"/> Позначити всі як прочитані
      </button>}
    </div>
    <div role="group" aria-label="Фільтри сповіщень" className="flex flex-wrap gap-2">
      {filters.filter(([id]) => id === 'all' || id === 'unread' || id === 'booking' || id === 'message'
        || id === filter || entries.some(entry => entry.type === id)).map(([id, label]) =>
        <button key={id} type="button" aria-pressed={filter === id} onClick={() => setFilter(id)}
          className={`rounded-xl border px-3 py-2 text-sm font-medium ${filter === id
            ? 'border-brand-700 bg-brand-700 text-white' : 'border-brand-700/25 text-brand-700 hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-700/20'}`}>
          {label}
        </button>
      )}
    </div>
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    {!visible.length && <div className="panel py-10 text-center">
      <Bell className="mx-auto mb-2 text-brand-700 dark:text-brand-400" aria-hidden="true"/>
      {notices.length ? filter === 'unread' ? 'Непрочитаних сповіщень немає.' : 'У цій категорії поки немає сповіщень.' : 'Поки немає сповіщень.'}
    </div>}
    <div className="space-y-2.5">
      {visible.map(({ notice, type, href, action, reference, dishTitle, dishCode, general, dishHref, bookingLinkUnavailable }) => {
        const Icon = type && icons[type] ? icons[type] : Bell;
        const created = Date.parse(notice.createdAt);
        const followNotice = (event: MouseEvent<HTMLAnchorElement>) => {
          const saved = notificationService.markRead(user.id, notice.id);
          if (!saved) event.preventDefault();
          updateReadStatus(saved);
        };
        return <article key={notice.id}
          className={`panel flex items-start gap-3 !rounded-xl !border p-3 sm:p-4 ${notice.read
            ? '!border-slate-200 !bg-white dark:!border-slate-700 dark:!bg-slate-800'
            : '!border-brand-700/40 !border-l-[3px] !border-l-brand-700 !bg-brand-50 dark:!border-l-brand-500 dark:!bg-brand-700/15'}`}>
          <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-brand-100 text-brand-700 dark:bg-brand-700/25 dark:text-brand-400"><Icon size={17} aria-hidden="true"/></span>
          <div className="min-w-0 flex-1 space-y-1">
            <div className="flex flex-wrap items-baseline justify-between gap-x-2">
              <h2 className="break-words text-sm font-semibold">{notice.title}</h2>
              <span className={`text-xs ${notice.read ? 'text-slate-600 dark:text-slate-300' : 'font-semibold text-brand-700 dark:text-brand-400'}`}>
                {notice.read ? 'Прочитано' : 'Нове'}
              </span>
            </div>
            {reference && <p className="page-subtitle break-words text-xs font-semibold">Заявка {reference}</p>}
            {general && <p className="page-subtitle break-words text-xs font-semibold">{dishTitle ? `${dishTitle} · ` : ''}Загальні питання</p>}
            <p className="break-words text-sm">{notice.message}</p>
            <DishPublicCode code={dishCode}/>
            {bookingLinkUnavailable && <p className="text-xs text-slate-600 dark:text-slate-300">
              У сповіщенні бракує даних, щоб відкрити конкретну заявку.
            </p>}
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 pt-1">
              {Number.isFinite(created) && <time dateTime={notice.createdAt} className="text-xs text-slate-600 dark:text-slate-300">{dateFormat.format(created)}</time>}
              {href && <Link to={href} onClick={followNotice} className="text-sm font-semibold text-brand-700 underline dark:text-brand-400">{action}</Link>}
              {dishHref && <Link to={dishHref} onClick={followNotice} className="text-xs font-medium text-brand-700 underline dark:text-brand-400">Переглянути страву</Link>}
              {!notice.read && <button type="button" onClick={() => updateReadStatus(notificationService.markRead(user.id, notice.id))}
                className="text-xs font-medium text-brand-700 dark:text-brand-400">Позначити прочитаним</button>}
            </div>
          </div>
        </article>;
      })}
    </div>
  </section>;
}
