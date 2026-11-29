import type { MouseEvent, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Bell, CalendarCheck2, CheckCheck, MessageCircle, ShieldCheck, Star, Timer } from 'lucide-react';
import { DishPublicCode } from '../dishes/DishPublicCode';
import type { Notice, NoticeType } from '../../services/notificationService';
import type { NoticeDetails } from '../../utils/noticeDetails';

const filters = [
  ['all', 'Усі'], ['unread', 'Непрочитані'], ['booking', 'Бронювання'], ['message', 'Повідомлення'],
  ['moderation', 'Модерація'], ['expiration', 'Термін придатності'], ['review', 'Відгуки'],
] as const;
export type NoticeFilter = typeof filters[number][0];
const icons: Record<NoticeType, typeof Bell> = {
  booking: CalendarCheck2, message: MessageCircle, moderation: ShieldCheck, expiration: Timer, review: Star,
};
const dateFormat = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

export type NoticeCard = Pick<Notice, 'id' | 'title' | 'message' | 'createdAt' | 'read'>;
export type NoticeEntry = NoticeDetails & { notice: NoticeCard };

export function NotificationsView({ filter, onFilter, visible, availableTypes, hasNotices, hasUnread,
  onMarkRead, onMarkAll, onFollow, error, unreadCount, saving, status, more }: {
  filter: NoticeFilter; onFilter: (filter: NoticeFilter) => void; visible: NoticeEntry[];
  availableTypes: ReadonlySet<NoticeType | undefined>; hasNotices: boolean; hasUnread: boolean;
  onMarkRead: (id: string) => void; onMarkAll: () => void;
  onFollow: (event: MouseEvent<HTMLAnchorElement>, notice: NoticeCard, href: string) => void;
  error?: string; unreadCount?: number; saving?: boolean; status?: ReactNode; more?: ReactNode;
}) {
  return <section className="mx-auto max-w-4xl space-y-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h1 className="text-3xl font-semibold">Сповіщення</h1>
      {hasNotices && <button type="button" className="btn-brand gap-2 text-sm disabled:opacity-50" disabled={!hasUnread || saving}
        onClick={onMarkAll}>
        <CheckCheck size={17} aria-hidden="true"/> Позначити всі як прочитані
      </button>}
    </div>
    <div role="group" aria-label="Фільтри сповіщень" className="flex flex-wrap gap-2">
      {filters.filter(([id]) => id === 'all' || id === 'unread' || id === 'booking' || id === 'message'
        || id === filter || availableTypes.has(id)).map(([id, label]) =>
        <button key={id} type="button" aria-pressed={filter === id} disabled={saving} onClick={() => onFilter(id)}
          className={`rounded-xl border px-3 py-2 text-sm font-medium ${filter === id
            ? 'border-brand-700 bg-brand-700 text-white' : 'border-brand-700/25 text-brand-700 hover:bg-brand-50 dark:text-brand-400 dark:hover:bg-brand-700/20'}`}>
          {label}{id === 'unread' && unreadCount !== undefined && <span aria-label={`Непрочитаних сповіщень: ${unreadCount}`}> ({unreadCount})</span>}
        </button>
      )}
    </div>
    {error && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{error}</p>}
    {status}
    {!visible.length && !status && !more && <div className="panel py-10 text-center">
      <Bell className="mx-auto mb-2 text-brand-700 dark:text-brand-400" aria-hidden="true"/>
      {hasNotices ? filter === 'unread' ? 'Непрочитаних сповіщень немає.' : 'У цій категорії поки немає сповіщень.' : 'Поки немає сповіщень.'}
    </div>}
    <div className="space-y-2.5">
      {visible.map(({ notice, type, href, action, reference, dishTitle, dishCode, general, dishHref, bookingLinkUnavailable }) => {
        const Icon = type && icons[type] ? icons[type] : Bell;
        const created = Date.parse(notice.createdAt);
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
              {href && <Link to={href} onClick={event => onFollow(event, notice, href)} className="text-sm font-semibold text-brand-700 underline dark:text-brand-400">{action}</Link>}
              {dishHref && <Link to={dishHref} onClick={event => onFollow(event, notice, dishHref)} className="text-xs font-medium text-brand-700 underline dark:text-brand-400">Переглянути страву</Link>}
              {!notice.read && <button type="button" disabled={saving} onClick={() => onMarkRead(notice.id)}
                className="text-xs font-medium text-brand-700 dark:text-brand-400">Позначити прочитаним</button>}
            </div>
          </div>
        </article>;
      })}
    </div>
    {more}
  </section>;
}
