import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { NotificationsView, type NoticeFilter } from '../components/notifications/NotificationsView';
import { useAuth } from '../context/AuthContext';
import { bookingService } from '../services/bookingService';
import { BOOKINGS_STORAGE_KEY } from '../services/bookingStorage';
import { DISHES_STORAGE_KEY, dishService } from '../services/dishService';
import { messageService } from '../services/messageService';
import { NOTIFICATIONS_KEY, notificationService } from '../services/notificationService';
import { reviewService } from '../services/reviewService';
import { moderationService } from '../services/moderationService';
import { noticeDetails } from '../utils/noticeDetails';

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

  return <NotificationsView filter={filter} onFilter={setFilter} visible={visible}
    availableTypes={new Set(entries.map(entry => entry.type))} hasNotices={notices.length > 0} hasUnread={hasUnread}
    error={error} onMarkAll={() => updateReadStatus(notificationService.markAllRead(user.id))}
    onMarkRead={id => updateReadStatus(notificationService.markRead(user.id, id))}
    onFollow={(event, notice) => {
      const saved = notificationService.markRead(user.id, notice.id);
      if (!saved) event.preventDefault();
      updateReadStatus(saved);
    }} />;
}
