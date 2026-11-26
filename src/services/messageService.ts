import type { Booking } from '../types/booking';
import type { User } from '../types/user';
import { messageLink, type MessageTarget } from '../utils/messageLinks';
import { bookingReference, bookingSellerId, readAllBookings } from './bookingStorage';
import { dishService } from './dishService';
import { authService } from './authService';
import { notificationService } from './notificationService';
import { storageService } from './storageService';

const KEY = 'food_sharing_messages_v1';

export type Message = {
  id: string;
  dishId: string;
  bookingId?: string;
  fromId: string;
  toId: string;
  fromName: string;
  toName: string;
  text: string;
  createdAt: string;
};

type BookingConversation = { booking: Booking; peerId: string; peerName: string };
export type MessageThread = {
  target: MessageTarget;
  dishId: string;
  peerId: string;
  peerName: string;
  dishTitle: string;
  dishImageUrl?: string;
  dishPublicCode?: string;
  booking?: Booking;
  last?: Message;
};

function readStorage(): unknown[] {
  const saved = storageService.get<unknown>(KEY, []);
  return Array.isArray(saved) ? saved : [];
}

function isMessage(value: unknown): value is Message {
  if (!value || typeof value !== 'object') return false;
  const message = value as Record<string, unknown>;
  return [message.id, message.dishId, message.fromId, message.toId, message.text, message.createdAt]
    .every(field => typeof field === 'string') &&
    (message.bookingId === undefined || typeof message.bookingId === 'string');
}

const peerOf = (message: Message, userId: string) => message.fromId === userId ? message.toId : message.fromId;
function peerNameOf(message: Message, userId: string): string {
  const name = message.fromId === userId ? message.toName : message.fromName;
  return typeof name === 'string' && name ? name : 'Співрозмовник';
}

function bookingConversation(booking: Booking, userId: string, names: ReadonlyMap<string, string>): BookingConversation | undefined {
  const sellerId = bookingSellerId(booking);
  if (!sellerId || sellerId === booking.userId) return undefined;
  if (userId === booking.userId) return { booking, peerId: sellerId, peerName: names.get(sellerId) ?? (booking.sellerName || 'Продавець') };
  if (userId === sellerId) return { booking, peerId: booking.userId, peerName: names.get(booking.userId) ?? (booking.buyerName || 'Покупець') };
}

function deliver(sender: User, target: MessageTarget, dish: { id: string; title: string }, peerId: string, peerName: string, text: string, booking?: Booking) {
  const body = text.trim();
  if (!body || body.length > 1000) return { ok: false as const, error: 'Напишіть повідомлення до 1000 символів.' };

  const message: Message = {
    id: `msg-${Date.now()}-${Math.random().toString(36).slice(2)}`,
    dishId: dish.id, fromId: sender.id, toId: peerId, fromName: sender.name, toName: peerName,
    text: body, createdAt: new Date().toISOString(),
    ...('bookingId' in target ? { bookingId: target.bookingId } : {}),
  };
  if (!storageService.set(KEY, [...readStorage(), message])) {
    return { ok: false as const, error: 'Не вдалося зберегти повідомлення.' };
  }
  const recipientTarget = 'bookingId' in target ? target : { dishId: dish.id, peerId: sender.id };
  notificationService.add(peerId, 'Нове повідомлення', `${sender.name}: ${body.slice(0, 100)}`, messageLink(recipientTarget), {
    type: 'message', eventKey: `message:${message.id}`, dishId: dish.id, dishTitle: dish.title,
    ...(booking ? { bookingId: booking.id, reference: bookingReference(booking) } : { bookingId: undefined, reference: undefined }),
  });
  return { ok: true as const, message };
}

export const messageService = {
  getByUser(userId: string): Message[] {
    const names = authService.getPublicDisplayNames();
    return readStorage().filter(isMessage).filter(message => message.fromId === userId || message.toId === userId)
      .map(message => ({ ...message, fromName: names.get(message.fromId) ?? message.fromName, toName: names.get(message.toId) ?? message.toName }))
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  getThread(userId: string, peerId: string, dishId: string): Message[] {
    return this.getByUser(userId).filter(message =>
      message.bookingId === undefined && message.dishId === dishId && peerOf(message, userId) === peerId);
  },

  getBookingConversation(userId: string, bookingId: string): BookingConversation | undefined {
    const booking = bookingId ? readAllBookings().find(item => item.id === bookingId) : undefined;
    return booking && bookingConversation(booking, userId, authService.getPublicDisplayNames());
  },

  getBookingThread(userId: string, bookingId: string): Message[] {
    const conversation = this.getBookingConversation(userId, bookingId);
    if (!conversation) return [];
    return this.getByUser(userId).filter(message => message.bookingId === bookingId &&
      message.dishId === conversation.booking.dishId && peerOf(message, userId) === conversation.peerId);
  },

  getThreads(userId: string): MessageThread[] {
    const threads = new Map<string, MessageThread>();
    const names = authService.getPublicDisplayNames();
    for (const booking of readAllBookings()) {
      const conversation = bookingConversation(booking, userId, names);
      if (!conversation) continue;
      const target = { bookingId: booking.id };
      threads.set(messageLink(target), {
        target, booking, peerId: conversation.peerId, peerName: conversation.peerName,
        dishId: booking.dishId, dishTitle: booking.dishTitle,
        dishImageUrl: booking.dishImageUrl || dishService.getById(booking.dishId)?.imageUrl,
      });
    }
    for (const message of this.getByUser(userId)) {
      const { bookingId, dishId } = message;
      const peerId = peerOf(message, userId);
      const target = bookingId === undefined ? { dishId, peerId } : { bookingId };
      const key = messageLink(target);
      const thread = threads.get(key);
      if (bookingId !== undefined) {
        if (thread && thread.dishId === dishId && thread.peerId === peerId) thread.last = message;
        continue;
      }
      const dish = thread ? undefined : dishService.getById(dishId);
      threads.set(key, {
        target, dishId, peerId, peerName: peerNameOf(message, userId),
        dishTitle: thread?.dishTitle ?? dish?.title ?? 'Страва', dishImageUrl: thread?.dishImageUrl ?? dish?.imageUrl,
        dishPublicCode: thread?.dishPublicCode ?? dish?.publicCode,
        last: message,
      });
    }
    const latestAt = (thread: MessageThread) => thread.last?.createdAt ?? thread.booking?.createdAt ?? '';
    return [...threads.values()].sort((a, b) => latestAt(b).localeCompare(latestAt(a)));
  },

  send(sender: User | null, dishId: string, peerId: string, peerName: string, text: string) {
    if (!sender) return { ok: false as const, error: 'Увійдіть до облікового запису.' };
    const dish = dishService.getById(dishId);
    if (!dish) return { ok: false as const, error: 'Страву не знайдено.' };
    if (peerId === sender.id) return { ok: false as const, error: 'Не можна написати самому собі.' };
    if (!peerId || (sender.id !== dish.ownerId && peerId !== dish.ownerId)) {
      return { ok: false as const, error: 'Чат доступний лише між покупцем і продавцем цієї страви.' };
    }
    return deliver(sender, { dishId, peerId }, dish, peerId, peerName, text);
  },

  sendForBooking(sender: User | null, bookingId: string, text: string) {
    if (!sender) return { ok: false as const, error: 'Увійдіть до облікового запису.' };
    const conversation = this.getBookingConversation(sender.id, bookingId);
    if (!conversation) return { ok: false as const, error: 'Діалог доступний лише учасникам цього бронювання.' };
    const { booking, peerId, peerName } = conversation;
    return deliver(sender, { bookingId }, { id: booking.dishId, title: booking.dishTitle }, peerId, peerName, text, booking);
  },
};
