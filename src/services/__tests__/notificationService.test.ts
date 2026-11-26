import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { User } from '../../types/user';
import { bookingReference, bookingService } from '../bookingService';
import { dishService } from '../dishService';
import { messageService } from '../messageService';
import { moderationService } from '../moderationService';
import { NOTIFICATIONS_KEY, notificationService } from '../notificationService';
import { reviewService } from '../reviewService';
import { bookingDetailsLink, messageLink } from '../../utils/messageLinks';

const buyer: User = { id: 'notice-buyer', role: 'buyer', name: 'Покупець', email: 'buyer@example.test', district: 'Центр' };
const moderator: User = { ...buyer, id: 'notice-moderator', role: 'moderator' };
const cookFor = (sellerId: string): User => ({ ...buyer, id: sellerId, role: 'cook', name: 'Кухар' });

describe('сповіщення про події Food Sharing', () => {
  beforeEach(() => {
    const values = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value) });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('адресує створення, скасування і видачу потрібним учасникам та точним заявкам', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook = cookFor(dish.ownerId);
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    expect(bookingService.cancelBooking(buyer.id, first.id).ok).toBe(true);
    expect(bookingService.cancelBooking(buyer.id, first.id).ok).toBe(false);
    expect(bookingService.confirmReceived(cook, second.id).ok).toBe(true);
    expect(bookingService.confirmReceived(cook, second.id).ok).toBe(false);

    const buyerNotices = notificationService.getByUser(buyer.id);
    const sellerNotices = notificationService.getByUser(cook.id);
    expect(bookingService.getByUserId(buyer.id)).toEqual(bookingService.getAllBySellerId(cook.id));
    for (const [notices, isSeller] of [[buyerNotices, false], [sellerNotices, true]] as const) {
      expect(notices).toHaveLength(3);
      for (const booking of [first, second]) {
        expect(notices).toContainEqual(expect.objectContaining({
          type: 'booking', bookingId: booking.id, reference: bookingReference(booking),
          href: bookingDetailsLink(booking.id, isSeller), dishId: dish.id, dishTitle: dish.title,
        }));
      }
    }
    expect(sellerNotices.find(notice => notice.title === 'Бронювання скасовано')).toMatchObject({
      bookingId: first.id, reference: bookingReference(first),
    });
    expect(buyerNotices.find(notice => notice.title === 'Страву передано')).toMatchObject({
      bookingId: second.id, reference: bookingReference(second),
    });
    expect(buyerNotices.filter(notice => notice.title === 'Бронювання створено').map(notice => notice.reference))
      .toEqual(expect.arrayContaining([bookingReference(first), bookingReference(second)]));
    expect(sellerNotices.filter(notice => notice.title === 'Нове бронювання').map(notice => notice.reference))
      .toEqual(expect.arrayContaining([bookingReference(first), bookingReference(second)]));
    expect(notificationService.getByUser(moderator.id)).toEqual([]);
  });

  it('прив’язує відгук до конкретної заявки й оголошення продавця', () => {
    const dish = dishService.getCatalogDishes()[0];
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const cook = cookFor(dish.ownerId);
    expect(bookingService.confirmReceived(cook, second.id).ok).toBe(true);
    expect(reviewService.create(buyer, second.id, 5, 5, 'Дякую!').ok).toBe(true);
    const notices = notificationService.getByUser(cook.id).filter(notice => notice.type === 'review');
    expect(notices).toEqual([expect.objectContaining({
      dishId: dish.id, bookingId: second.id, reference: bookingReference(second), href: `/dishes/${dish.id}`,
    })]);
    expect(notices[0].bookingId).not.toBe(first.id);
    expect(notificationService.getByUser(moderator.id)).toEqual([]);
  });

  it('спрямовує коментар заявки й загальне запитання в різні діалоги', () => {
    const dish = dishService.getCatalogDishes()[0];
    const booking = bookingService.createBooking(buyer, dish.id, 1, { comment: 'Час отримання' }).booking!;
    messageService.send(buyer, dish.id, dish.ownerId, dish.seller.name, 'Питання про склад');
    const messages = notificationService.getByUser(dish.ownerId).filter(notice => notice.type === 'message');
    expect(messages).toHaveLength(2);
    expect(messages).toContainEqual(expect.objectContaining({
      href: messageLink({ bookingId: booking.id }), bookingId: booking.id, reference: bookingReference(booking),
    }));
    const general = messages.find(notice => !notice.bookingId);
    expect(general).toMatchObject({ href: messageLink({ dishId: dish.id, peerId: buyer.id }), dishTitle: dish.title });
    expect(general?.reference).toBeUndefined();
    expect(notificationService.getByUser(buyer.id).some(notice => notice.type === 'message')).toBe(false);
  });

  it('повідомляє автора оголошення про рішення й додає одну нагадувальну подію на відомий термін', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook = cookFor(dish.ownerId);
    const now = Date.now();
    const expiresAt = new Date(now + 600_000).toISOString();
    const pending = dishService.createDish(cook, { ...dish, expiresAt }, 'pending').dish!;
    expect(moderationService.approveDish(moderator, pending.id).ok).toBe(true);
    expect(moderationService.approveDish(moderator, pending.id).ok).toBe(false);
    for (let i = 0; i < 2; i += 1) notificationService.warnExpiring(cook.id, [pending], now);
    expect(notificationService.getByUser(cook.id)).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'moderation', dishId: pending.id }),
      expect.objectContaining({ type: 'expiration', dishId: pending.id, href: `/my-dishes/${pending.id}/edit` }),
    ]));
    expect(notificationService.getByUser(cook.id)).toHaveLength(2);
    expect(notificationService.getByUser(moderator.id)).toEqual([]);
    expect(notificationService.getByUser(buyer.id)).toEqual([]);
  });

  it('зберігає наявні записи й змінює прочитаність лише для потрібного одержувача', () => {
    const older = Array.from({ length: 300 }, (_, index) => ({
      id: `old-${index}`, userId: index === 0 ? moderator.id : buyer.id, title: 'Стара подія', message: 'Текст',
      createdAt: '2026-11-01T06:00:00.000Z', read: false,
    }));
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(older));
    const context = { type: 'booking', eventKey: 'booking:example:created', bookingId: 'example',
      reference: 'FS-EXAMPLE', dishId: 'dish-1', dishTitle: 'Страва' } as const;
    notificationService.add(buyer.id, 'Нове бронювання', 'Текст', '/my-bookings', context);
    notificationService.add(buyer.id, 'Нове бронювання', 'Текст', '/my-bookings', context);
    expect(JSON.parse(localStorage.getItem(NOTIFICATIONS_KEY)!)).toHaveLength(301);
    expect(notificationService.markRead(buyer.id, 'old-0')).toBe(false);
    expect(notificationService.markRead(buyer.id, 'old-1')).toBe(true);
    expect(notificationService.getByUser(buyer.id).filter(notice => notice.read)).toHaveLength(1);
    notificationService.markAllRead(buyer.id);
    expect(notificationService.getByUser(buyer.id).every(notice => notice.read)).toBe(true);
    expect(notificationService.getByUser(moderator.id)[0].read).toBe(false);
  });
});
