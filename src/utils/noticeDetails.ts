import { bookingReference } from '../services/bookingStorage';
import { bookingNoticeEvents, type Notice, type NoticeType } from '../services/notificationService';
import type { Booking } from '../types/booking';
import type { Dish } from '../types/dish';
import type { UserRole } from '../types/user';
import { bookingDetailsLink, bookingListPath, messageLink } from './messageLinks';
import { dishEditLink } from './dishLinks';

const localOrigin = 'https://food-sharing.local';
const legacyTypes: Record<string, NoticeType> = {
  'Нове повідомлення': 'message',
  'Оголошення схвалено': 'moderation',
  'Оголошення відхилено': 'moderation',
  'Термін придатності': 'expiration',
  'Новий відгук': 'review',
};
const noticeTypes = new Set<NoticeType>(['booking', ...Object.values(legacyTypes)]);
const preciseTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export type NoticeDetails = {
  type?: NoticeType;
  href?: string;
  action: string;
  reference?: string;
  dishTitle?: string;
  dishCode?: string;
  dishHref?: string;
  general: boolean;
  bookingLinkUnavailable?: boolean;
};

function parseLink(href?: string): URL | undefined {
  if (typeof href !== 'string' || !href.startsWith('/')) return;
  try {
    const url = new URL(href, localOrigin);
    if (url.origin === localOrigin) return url;
  } catch { /* Некоректне старе посилання не відображаємо. */ }
}

function decodeId(segment?: string): string | undefined {
  if (!segment) return;
  try { return decodeURIComponent(segment); } catch { return undefined; }
}

function singleQueryValue(url: URL | undefined, name: string): string | undefined {
  const values = new Set(url?.searchParams.getAll(name));
  return values.size === 1 ? values.values().next().value || undefined : undefined;
}

export function noticeDetails(notice: Notice, role: UserRole, bookings: ReadonlyMap<string, Booking>,
  dishes: ReadonlyMap<string, Dish>, eventBookings: ReadonlyMap<string, string>,
  moderationDishes: ReadonlyMap<string, string>): NoticeDetails {
  const url = parseLink(notice.href);
  const path = url?.pathname.replace(/\/$/, '');
  const legacyEvent = Object.values(bookingNoticeEvents).find(event =>
    event.buyer?.title === notice.title || event.cook?.title === notice.title);
  const legacyType = legacyEvent ? 'booking'
    : Object.prototype.hasOwnProperty.call(legacyTypes, notice.title) ? legacyTypes[notice.title] : undefined;
  const fromBookingPage = path === bookingListPath(false) || path === bookingListPath(true);
  const fromMessages = path === '/messages';
  const legacyReviewId = role === 'buyer' ? decodeId(path?.match(/^\/review\/([^/]+)$/)?.[1]) : undefined;
  const bookingLinkId = fromBookingPage || fromMessages ? singleQueryValue(url, 'bookingId') : legacyReviewId;
  const eventKey = typeof notice.eventKey === 'string' ? notice.eventKey : undefined;
  const bookingEventId = eventKey?.match(/^booking:(.+):[\w-]+$/)?.[1];
  const linkedBookingId = eventKey ? eventBookings.get(eventKey) : undefined;
  const storedBookingId = typeof notice.bookingId === 'string' ? notice.bookingId || undefined : undefined;
  const storedReference = typeof notice.reference === 'string' && /^FS-[A-Z0-9]+$/i.test(notice.reference) ? notice.reference : undefined;
  const linkedDishId = fromMessages ? singleQueryValue(url, 'dish')
    : decodeId(path?.match(/^\/(?:dishes|moderation)\/([^/]+)$/)?.[1]
      ?? path?.match(/^\/my-dishes\/([^/]+)\/edit$/)?.[1]);
  const declaredType = notice.type && noticeTypes.has(notice.type) ? notice.type : legacyType;
  const isDishEvent = declaredType === 'moderation' || declaredType === 'expiration';
  const eventDishId = declaredType === 'moderation' && eventKey ? moderationDishes.get(eventKey)
    : declaredType === 'expiration' ? eventKey?.match(/^expiration:(.+):\d+$/)?.[1] : undefined;
  const storedDishId = typeof notice.dishId === 'string' ? notice.dishId : undefined;
  const dishIds = new Set([storedDishId, linkedDishId, eventDishId].filter(Boolean));
  const knownDishId = dishIds.size === 1 ? dishIds.values().next().value : undefined;
  const messagePeerId = fromMessages ? singleQueryValue(url, 'peer') : undefined;
  const generalMessageLink = linkedDishId && messagePeerId ? messageLink({ dishId: linkedDishId, peerId: messagePeerId }) : undefined;

  const legacyBookingIds = new Set([bookingLinkId, bookingEventId, linkedBookingId].filter(Boolean));
  const legacyBookingId = legacyBookingIds.size === 1 ? legacyBookingIds.values().next().value : undefined;
  let bookingId = isDishEvent ? undefined : storedBookingId ?? legacyBookingId;
  const isBookingNotice = declaredType === 'booking' || (declaredType === undefined && fromBookingPage);
  const ambiguousBookingLink = fromBookingPage && new Set(url?.searchParams.getAll('bookingId')).size > 1;
  if (!isDishEvent && !bookingId && legacyBookingIds.size === 0 && !ambiguousBookingLink && !generalMessageLink) {
    const references = new Set(storedReference ? [storedReference.toUpperCase()] : []);
    if (isBookingNotice) {
      for (const [, reference] of notice.message.matchAll(/^(?:Номер заявки:|Заявка:?)\s+(FS-[A-Z0-9]+)[ \t]*\r?$/gim)) {
        references.add(reference.toUpperCase());
      }
    }
    const byReference = references.size === 1 ? references.values().next().value : undefined;
    const eventContent = role === 'moderator' ? undefined : legacyEvent?.[role];
    const byEventTime = references.size === 0 && knownDishId && isBookingNotice && legacyEvent && role !== 'moderator'
      && eventContent?.title === notice.title && preciseTimestamp.test(notice.createdAt) && Number.isFinite(Date.parse(notice.createdAt))
      ? legacyEvent.timestamp : undefined;
    if (byReference || byEventTime) {
      const matching = [...bookings.values()].filter(booking => (!knownDishId || knownDishId === booking.dishId)
        && (byReference ? bookingReference(booking) === byReference
          : byEventTime && booking[byEventTime] === notice.createdAt && eventContent?.message(booking) === notice.message));
      if (matching.length === 1) bookingId = matching[0].id;
    }
  }
  const type = declaredType ?? (fromMessages || eventKey?.startsWith('message:') ? 'message'
    : eventKey?.startsWith('review:') ? 'review'
      : fromBookingPage || bookingId || bookingEventId ? 'booking' : undefined);
  const booking = bookingId ? bookings.get(bookingId) : undefined;
  if ((type === 'booking' || type === 'review') && (!booking || (knownDishId && knownDishId !== booking.dishId))) {
    bookingId = undefined;
  }
  const linkedBooking = bookingId ? booking : undefined;
  const reference = linkedBooking ? bookingReference(linkedBooking) : bookingId && bookingId === storedBookingId ? storedReference : undefined;
  const dishId = linkedBooking?.dishId ?? knownDishId;
  const dish = dishId ? dishes.get(dishId) : undefined;
  const dishTitle = notice.dishTitle ?? linkedBooking?.dishTitle ?? dish?.title;
  const general = type === 'message' && !bookingId && Boolean(dishId);
  const ownedDishEvent = isDishEvent && role === 'cook' && dish?.ownerId === notice.userId;
  const dishCode = general || ownedDishEvent || type === 'review' ? dish?.publicCode : undefined;

  const originalHref = url ? `${url.pathname}${url.search}${url.hash}` : undefined;
  const details = { type, reference, dishTitle, dishCode, general };
  if (ownedDishEvent && dishId) return { ...details, href: dishEditLink(dishId), action: 'Переглянути страву' };
  if (type === 'message') {
    const href = bookingId ? messageLink({ bookingId }) : generalMessageLink
      ?? (fromMessages && url?.searchParams.has('bookingId') ? '/messages' : originalHref);
    return { ...details, href, action: 'Відкрити діалог' };
  }
  if (role !== 'moderator' && (type === 'booking' || type === 'review')) {
    if (bookingId) return {
      ...details,
      href: bookingDetailsLink(bookingId, role === 'cook'),
      action: 'Перейти до заявки',
      dishHref: type === 'review' && path?.startsWith('/dishes/') && linkedDishId === dishId ? originalHref : undefined,
    };
    if (type === 'booking') return {
      ...details,
      href: bookingListPath(role === 'cook'),
      action: role === 'cook' ? 'Усі замовлення' : 'Усі бронювання',
      bookingLinkUnavailable: true,
    };
  }
  const action = type === 'expiration' || type === 'review' ? 'Переглянути страву'
    : type === 'moderation' ? 'До моїх страв' : 'Відкрити';
  return { ...details, href: originalHref, action };
}
