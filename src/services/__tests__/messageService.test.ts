import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { messageService } from '../messageService';
import { bookingService } from '../bookingService';
import { notificationService } from '../notificationService';
import { dishService } from '../dishService';
import type { User } from '../../types/user';
const buyer: User = { id: 'test-buyer', name: 'Покупець', email: 'buyer@example.test', role: 'buyer', district: 'Центр' };
const memory = () => {
  const v = new Map<string, string>();
  return { getItem: (k: string) => v.get(k) ?? null, setItem: (k: string, s: string) => { v.set(k, s); }, removeItem: (k: string) => { v.delete(k); }, clear: () => v.clear() };
};

describe('messageService: приватні діалоги', () => {
  beforeEach(() => { vi.restoreAllMocks(); vi.stubGlobal('localStorage', memory()); });
  afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });
  it('надсилає повідомлення між покупцем і кухарем та сповіщає отримувача', () => {
    const dish = dishService.getCatalogDishes()[0];
    const result = messageService.send(buyer, dish.id, dish.ownerId, dish.seller.name, 'Добрий день!');
    expect(result.ok).toBe(true);
    expect(messageService.getThread(buyer.id, dish.ownerId, dish.id)).toHaveLength(1);
    expect(messageService.getThread(dish.ownerId, buyer.id, dish.id)).toHaveLength(1);
    expect(notificationService.getByUser(dish.ownerId).some(n => n.title === 'Нове повідомлення')).toBe(true);
  });
  it('забороняє повідомлення собі та сторонньому користувачеві', () => {
    const dish = dishService.getCatalogDishes()[0];
    expect(messageService.send(buyer, dish.id, buyer.id, buyer.name, 'Привіт').ok).toBe(false);
    expect(messageService.send(buyer, dish.id, 'third-party', 'Третій', 'Привіт').ok).toBe(false);
  });

  it('розділяє коментарі двох заявок і сортує діалоги за останнім повідомленням', () => {
    const now = Date.now();
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, name: dish.seller.name, role: 'cook' };
    const first = bookingService.createBooking(buyer, dish.id, 1, { comment: 'Перша заявка' }).booking!;
    vi.setSystemTime(now + 1000);
    const second = bookingService.createBooking(buyer, dish.id, 1, { comment: 'Друга заявка' }).booking!;
    expect(first.id).not.toBe(second.id);
    expect(messageService.getThreads(buyer.id).map(thread => thread.booking?.id)).toEqual([second.id, first.id]);

    vi.setSystemTime(now + 2000);
    expect(messageService.sendForBooking(cook, first.id, 'Відповідь на першу').ok).toBe(true);
    expect(messageService.getThreads(buyer.id).map(thread => thread.booking?.id)).toEqual([first.id, second.id]);
    expect(messageService.getBookingThread(buyer.id, first.id)).toMatchObject([
      { text: 'Перша заявка', bookingId: first.id, dishId: dish.id, fromId: buyer.id, toId: cook.id },
      { text: 'Відповідь на першу', bookingId: first.id, dishId: dish.id, fromId: cook.id, toId: buyer.id },
    ]);
    expect(messageService.getBookingThread(cook.id, second.id)).toMatchObject([
      { text: 'Друга заявка', bookingId: second.id, dishId: dish.id, fromId: buyer.id, toId: cook.id },
    ]);
    expect(notificationService.getByUser(buyer.id)).toContainEqual(expect.objectContaining({ href: `/messages?bookingId=${first.id}`, title: 'Нове повідомлення' }));
    expect(messageService.getThread(buyer.id, cook.id, dish.id)).toEqual([]);
  });

  it('залишає старе повідомлення у діалозі про страву й показує окремий порожній діалог заявки', () => {
    const dish = dishService.getCatalogDishes()[0];
    const legacy = {
      id: 'legacy', dishId: dish.id, fromId: buyer.id, toId: dish.ownerId,
      fromName: buyer.name, toName: dish.seller.name, text: 'Старе запитання', createdAt: '2025-02-03T06:00:00.000Z',
    };
    const key = 'food_sharing_messages_v1';
    localStorage.setItem(key, JSON.stringify([legacy]));
    const booking = bookingService.createBooking(buyer, dish.id, 1).booking!;
    expect(messageService.getThreads(buyer.id).find(thread => thread.booking?.id === booking.id)?.last).toBeUndefined();
    expect(messageService.getBookingThread(buyer.id, booking.id)).toEqual([]);
    expect(messageService.sendForBooking(buyer, booking.id, 'Уточнення щодо заявки').ok).toBe(true);
    expect(messageService.getThread(buyer.id, dish.ownerId, dish.id)).toEqual([legacy]);
    expect(JSON.parse(localStorage.getItem(key)!)[0]).toEqual(legacy);
  });

  it('зберігає історію скасованої заявки та обмежує доступ її учасниками', () => {
    const dish = dishService.getCatalogDishes()[0];
    const booking = bookingService.createBooking(buyer, dish.id, 1, { comment: 'Коментар до скасування' }).booking!;
    const stranger = { ...buyer, id: 'stranger' };
    expect(bookingService.cancelBooking(buyer.id, booking.id).ok).toBe(true);
    expect(messageService.getBookingConversation(stranger.id, booking.id)).toBeUndefined();
    expect(messageService.getBookingThread(stranger.id, booking.id)).toEqual([]);
    expect(messageService.sendForBooking(stranger, booking.id, 'Стороннє повідомлення').ok).toBe(false);
    expect(messageService.getThreads(dish.ownerId)[0]?.booking?.status).toBe('cancelled');
    expect(messageService.getBookingThread(dish.ownerId, booking.id)).toMatchObject([{ text: 'Коментар до скасування' }]);
  });
});
