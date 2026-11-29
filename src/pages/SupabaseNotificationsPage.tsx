import { useEffect, useRef, useState, type MouseEvent } from 'react';
import { useNavigate } from 'react-router-dom';
import { DishReadError } from '../components/dishes/DishReadStatus';
import { NotificationsView, type NoticeCard, type NoticeEntry, type NoticeFilter } from '../components/notifications/NotificationsView';
import { useAuth } from '../context/AuthContext';
import { notificationKinds, supabaseNotificationService as notifications, type SupabaseNotification } from '../services/supabaseNotificationService';
import type { NoticeType } from '../services/notificationService';
import type { UserRole } from '../types/user';
import { bookingListPath } from '../utils/messageLinks';

const pageSize = 30;
const kinds = Object.entries(notificationKinds) as [NoticeType, SupabaseNotification['kind'][]][];

function toEntry(row: SupabaseNotification, role: UserRole): NoticeEntry {
  const type = kinds.find(([, values]) => values.includes(row.kind))?.[0];
  const hasBookingPage = role === 'buyer' || role === 'cook';
  const bookingPath = bookingListPath(role === 'cook');
  const bookingHref = hasBookingPage && row.href?.startsWith(bookingPath + '?') ? row.href : undefined;
  const dishHref = role === 'cook' ? row.href ?? undefined : undefined;
  const general = type === 'message' && row.bookingId === null && row.dishId !== null;
  const entry: NoticeEntry = {
    notice: { id: row.id, title: row.title, message: row.message, createdAt: row.createdAt, read: row.isRead },
    type, general, action: 'Відкрити', reference: row.bookingReference ?? undefined, dishTitle: row.dishTitle ?? undefined,
    dishCode: general || type === 'review' || type === 'moderation' || type === 'expiration' ? row.dishCode : undefined,
  };
  switch (type) {
    case 'message':
      return { ...entry, href: row.href ?? undefined, action: 'Відкрити діалог' };
    case 'booking':
      if (bookingHref) return { ...entry, href: bookingHref, action: 'Перейти до заявки' };
      return { ...entry, href: hasBookingPage ? bookingPath : undefined,
        action: role === 'cook' ? 'Усі замовлення' : 'Усі бронювання', bookingLinkUnavailable: true };
    case 'moderation':
      return { ...entry, href: dishHref ?? (role === 'cook' ? '/my-dishes' : undefined),
        action: dishHref ? 'Переглянути страву' : 'До моїх страв' };
    case 'expiration':
      return { ...entry, href: dishHref, action: 'Переглянути страву' };
    case 'review': {
      const reviewHref = row.publicDishHref ? `${row.publicDishHref}#reviews` : undefined;
      return bookingHref
        ? { ...entry, href: bookingHref, action: 'Перейти до заявки', dishHref: reviewHref }
        : { ...entry, href: reviewHref, action: 'Переглянути страву' };
    }
    default:
      return entry;
  }
}

export function SupabaseNotificationsPage() {
  const { user } = useAuth();
  return user ? <NotificationFeed key={user.id} accountId={user.id} role={user.role} /> : null;
}

type Feed = { rows: SupabaseNotification[]; next?: SupabaseNotification };

function page(rows: SupabaseNotification[]): Feed {
  const visible = rows.slice(0, pageSize);
  return { rows: visible, next: rows.length > pageSize ? visible[visible.length - 1] : undefined };
}

function NotificationFeed({ accountId, role }: { accountId: string; role: UserRole }) {
  const navigate = useNavigate();
  const [filter, setFilter] = useState<NoticeFilter>('all');
  const [feed, setFeed] = useState<Feed>();
  const [availableTypes, setAvailableTypes] = useState<ReadonlySet<NoticeType>>(new Set());
  const [hasNotices, setHasNotices] = useState(false);
  const [unreadCount, setUnreadCount] = useState<number>();
  const [error, setError] = useState('');
  const [loadError, setLoadError] = useState('');
  const [revision, setRevision] = useState(0);
  const [saving, setSaving] = useState(false);
  const [more, setMore] = useState<'idle' | 'loading' | 'error'>('idle');
  const loading = useRef<AbortController>();
  const writing = useRef<AbortController>();
  const busy = useRef(false);
  const refreshedExpiration = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    writing.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    loading.current = controller;
    const options = { accountId, signal: controller.signal };
    async function load() {
      if (role === 'cook' && !refreshedExpiration.current) {
        await notifications.refreshExpirationNotifications(options);
        controller.signal.throwIfAborted();
        refreshedExpiration.current = true;
      }
      const [rows, count, types] = await Promise.all([
        notifications.listNotifications({ filter, limit: pageSize + 1 }, options),
        notifications.unreadCount(options),
        notifications.availableExtraTypes(options),
      ]);
      if (controller.signal.aborted) return;
      setFeed(page(rows));
      setUnreadCount(count);
      setAvailableTypes(types);
      if (filter === 'all') setHasNotices(rows.length > 0);
      else if (rows.length > 0 || count > 0 || types.size > 0) setHasNotices(true);
    }
    void load().catch(() => {
      if (!controller.signal.aborted) setLoadError('Не вдалося завантажити сповіщення.');
    });
    return () => controller.abort();
  }, [accountId, filter, revision, role]);

  function reload(nextFilter = filter) {
    loading.current?.abort();
    setFeed(undefined);
    setLoadError('');
    setError('');
    setMore('idle');
    setFilter(nextFilter);
    setRevision(current => current + 1);
  }

  async function loadMore() {
    const signal = loading.current?.signal;
    if (!feed?.next || !signal || signal.aborted || busy.current) return;
    busy.current = true;
    setMore('loading');
    try {
      const next = page(await notifications.listNotifications({ filter, before: feed.next, limit: pageSize + 1 }, { accountId, signal }));
      if (!signal.aborted) setFeed(current => current && { rows: [...current.rows, ...next.rows], next: next.next });
      if (!signal.aborted) setMore('idle');
    } catch {
      if (!signal.aborted) setMore('error');
    } finally {
      busy.current = false;
    }
  }

  async function markRead(id?: string) {
    const signal = writing.current?.signal;
    if (!signal || signal.aborted || busy.current) return false;
    busy.current = true;
    setSaving(true);
    setError('');
    try {
      const options = { accountId, signal };
      if (id === undefined) await notifications.markAllRead(options);
      else await notifications.markRead(id, options);
      if (signal.aborted) return false;
      if (filter === 'unread') reload();
      else {
        setFeed(current => current && { ...current,
          rows: current.rows.map(row => id === undefined || row.id === id ? { ...row, isRead: true } : row) });
        try {
          const count = await notifications.unreadCount(options);
          if (!signal.aborted) setUnreadCount(count);
        } catch {
          if (!signal.aborted) {
            setUnreadCount(undefined);
            setLoadError('Не вдалося оновити лічильник сповіщень.');
          }
        }
      }
      return !signal.aborted;
    } catch {
      if (!signal.aborted) setError('Не вдалося зберегти стан сповіщення.');
      return false;
    } finally {
      busy.current = false;
      if (!signal.aborted) setSaving(false);
    }
  }

  function follow(event: MouseEvent<HTMLAnchorElement>, notice: NoticeCard, href: string) {
    if (notice.read) return;
    if (event.metaKey || event.altKey || event.ctrlKey || event.shiftKey) {
      void markRead(notice.id);
      return;
    }
    event.preventDefault();
    void markRead(notice.id).then(saved => {
      if (saved && !writing.current?.signal.aborted) navigate(href);
    });
  }

  const status = loadError ? <DishReadError message={loadError} retry={() => reload()} />
    : !feed ? <p role="status" className="panel">Завантажуємо сповіщення…</p> : undefined;
  return <NotificationsView filter={filter} onFilter={next => { if (next !== filter && !busy.current) reload(next); }}
    visible={feed?.rows.map(row => toEntry(row, role)) ?? []}
    availableTypes={availableTypes} hasNotices={hasNotices} hasUnread={(unreadCount ?? 0) > 0} unreadCount={feed ? unreadCount : undefined}
    saving={saving || more === 'loading'} error={error} status={status}
    onMarkRead={id => void markRead(id)} onMarkAll={() => void markRead()} onFollow={follow}
    more={feed?.next && (more === 'error'
      ? <DishReadError message="Не вдалося завантажити старіші сповіщення." retry={() => void loadMore()} />
      : <button type="button" className="btn-brand text-sm disabled:opacity-50" disabled={more === 'loading' || saving}
        onClick={() => void loadMore()}>{more === 'loading' ? 'Завантажуємо…' : 'Старіші сповіщення'}</button>)} />;
}
