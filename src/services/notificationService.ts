import type { Booking } from '../types/booking';
import { bookingDetailsLink } from '../utils/messageLinks';
import { dishEditLink } from '../utils/dishLinks';
import { bookingReference, bookingSellerId } from './bookingStorage';
import { storageService } from './storageService';

export const NOTIFICATIONS_KEY = 'food_sharing_notifications_v1';
export type NoticeType = 'booking' | 'message' | 'moderation' | 'expiration' | 'review';
type BookingEvent = 'created' | 'cancelled' | 'received';
type BookingNoticeContent = { title: string; message: (booking: Booking) => string };
type BookingNoticeEvent = {
  timestamp: 'createdAt' | 'cancelledAt' | 'receivedAt';
  buyer?: BookingNoticeContent;
  cook?: BookingNoticeContent;
};

export const bookingNoticeEvents: Record<BookingEvent, BookingNoticeEvent> = {
  created: {
    timestamp: 'createdAt',
    buyer: { title: 'Бронювання створено', message: booking => `Страву «${booking.dishTitle}» заброньовано.` },
    cook: { title: 'Нове бронювання', message: booking => `Для «${booking.dishTitle}» заброньовано ${booking.portions} порц.` },
  },
  cancelled: {
    timestamp: 'cancelledAt',
    cook: { title: 'Бронювання скасовано', message: booking => `Замовлення «${booking.dishTitle}» скасовано.` },
  },
  received: {
    timestamp: 'receivedAt',
    buyer: { title: 'Страву передано', message: booking => `Отримання «${booking.dishTitle}» підтверджено. Можна залишити відгук.` },
  },
};

type NoticeDish = {
  eventKey: string;
  dishId: string;
  dishTitle: string;
};
type NoticeBooking = { bookingId: string; reference: string };
type NoticeContext = NoticeDish & (
  | ({ type: 'booking' | 'message' | 'review' } & NoticeBooking)
  | { type: 'message' | 'moderation' | 'expiration'; bookingId?: never; reference?: never }
);
export type Notice = {
  id: string;
  userId: string;
  title: string;
  message: string;
  href?: string;
  createdAt: string;
  read: boolean;
  type?: NoticeType;
} & Partial<NoticeDish & NoticeBooking>;

function readStorage(): unknown[] {
  const data = storageService.get<unknown>(NOTIFICATIONS_KEY, []);
  return Array.isArray(data) ? data : [];
}

function isNotice(item: unknown): item is Notice {
  if (!item || typeof item !== 'object') return false;
  const notice = item as Record<string, unknown>;
  return [notice.id, notice.userId, notice.title, notice.message, notice.createdAt].every(value => typeof value === 'string');
}

export const notificationService = {
  getByUser(userId: string): Notice[] {
    return readStorage().filter(isNotice).filter(notice => notice.userId === userId)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  },

  add(userId: string, title: string, message: string, href: string, context: NoticeContext): boolean {
    if (!userId) return false;
    const existing = readStorage();
    if (existing.some(item => isNotice(item) && item.userId === userId && item.eventKey === context.eventKey)) return true;

    const notice: Notice = {
      id: `notice-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      userId, title, message, href, createdAt: new Date().toISOString(), read: false, ...context,
    };
    return storageService.set(NOTIFICATIONS_KEY, [notice, ...existing]);
  },

  addBookingEvent(booking: Booking, event: BookingEvent) {
    const definition = bookingNoticeEvents[event];
    const context = {
      type: 'booking',
      eventKey: `booking:${booking.id}:${event}`,
      bookingId: booking.id,
      reference: bookingReference(booking),
      dishId: booking.dishId,
      dishTitle: booking.dishTitle,
    } as const;
    for (const role of ['cook', 'buyer'] as const) {
      const content = definition[role];
      if (!content) continue;
      const userId = role === 'cook' ? bookingSellerId(booking) : booking.userId;
      if (userId) this.add(userId, content.title, content.message(booking), bookingDetailsLink(booking.id, role === 'cook'), context);
    }
  },

  markRead(userId: string, id: string): boolean {
    const all = readStorage();
    const index = all.findIndex(item => isNotice(item) && item.userId === userId && item.id === id);
    if (index < 0) return false;
    const notice = all[index] as Notice;
    if (notice.read) return true;
    all[index] = { ...notice, read: true };
    return storageService.set(NOTIFICATIONS_KEY, all);
  },

  markAllRead(userId: string): boolean {
    return storageService.set(NOTIFICATIONS_KEY, readStorage().map(item =>
      isNotice(item) && item.userId === userId && !item.read ? { ...item, read: true } : item));
  },

  warnExpiring(userId: string, dishes: { id: string; title: string; expiresAt: string }[], now = Date.now()) {
    const existing = this.getByUser(userId);
    const windowMs = 24 * 3600_000;
    for (const dish of dishes) {
      const expiresAt = Date.parse(dish.expiresAt);
      if (!Number.isFinite(expiresAt) || expiresAt <= now || expiresAt - now > windowMs) continue;

      const href = dishEditLink(dish.id);
      const hasLegacyWarning = existing.some(notice => {
        const notifiedAt = Date.parse(notice.createdAt);
        return !notice.eventKey && notice.title === 'Термін придатності' && notice.href === href &&
          notifiedAt < expiresAt && notifiedAt >= expiresAt - windowMs;
      });
      if (!hasLegacyWarning) this.add(userId, 'Термін придатності', `Для «${dish.title}» залишилося менше 24 годин.`, href, {
        type: 'expiration', eventKey: `expiration:${dish.id}:${expiresAt}`, dishId: dish.id, dishTitle: dish.title,
      });
    }
  },
};
