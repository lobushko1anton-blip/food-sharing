import { beforeEach, describe, expect, it, vi } from 'vitest';
import { bookingService } from '../bookingService';
import { dishService } from '../dishService';
import { storageService } from '../storageService';
import { messageService } from '../messageService';
import { User } from '../../types/user';

const BUYER: User = {
  id: 'buyer-test-1',
  name: 'Тестовий Покупець',
  email: 'buyer.test@foodsharing.local',
  role: 'buyer',
  district: 'Центр',
};

const createMemoryStorage = () => {
  const store = new Map<string, string>();
  return {
    getItem: (key: string) => (store.has(key) ? store.get(key)! : null),
    setItem: (key: string, value: string) => {
      store.set(key, value);
    },
    removeItem: (key: string) => {
      store.delete(key);
    },
    clear: () => {
      store.clear();
    },
  };
};

describe('bookingService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  it('успішно створює бронювання та зменшує кількість доступних порцій', () => {
    const initialDish = dishService.getAll()[0];
    const initialPortions = initialDish.portionsAvailable;

    const result = bookingService.createBooking(BUYER, initialDish.id, 1);

    expect(result.ok).toBe(true);
    expect(result.booking?.status).toBe('active');
    expect(result.booking?.portions).toBe(1);
    expect(dishService.getById(initialDish.id)?.portionsAvailable).toBe(initialPortions - 1);
    expect(bookingService.getByUserId(BUYER.id)).toHaveLength(1);
  });

  it('блокує час у минулому й час завершення терміну придатності до запису бронювання', () => {
    const dish = dishService.getAll()[0];
    const pickupAt = new Date(Date.now() - 60_000).toISOString();
    expect(bookingService.createBooking(BUYER, dish.id, 1, { pickupAt })).toMatchObject({ ok: false, pickupIssue: 'past' });
    expect(bookingService.createBooking(BUYER, dish.id, 1, { pickupAt: dish.expiresAt }))
      .toMatchObject({ ok: false, pickupIssue: 'at-or-after-expiration' });
    expect(bookingService.getByUserId(BUYER.id)).toEqual([]);
    expect(dishService.getById(dish.id)?.portionsAvailable).toBe(dish.portionsAvailable);
  });

  it('позначає помилки кількості порцій і довжини коментаря як помилки полів', () => {
    const dish = dishService.getAll()[0];
    expect(bookingService.createBooking(BUYER, dish.id, dish.portionsAvailable + 1))
      .toMatchObject({ ok: false, field: 'portions' });
    expect(bookingService.createBooking(BUYER, dish.id, 1, { comment: 'а'.repeat(1001) }))
      .toMatchObject({ ok: false, field: 'comment' });
    expect(bookingService.getByUserId(BUYER.id)).toEqual([]);
  });

  it('зберігає коментар у заявці й діалозі та рахує вартість кількох порцій', () => {
    const dish = dishService.getAll()[0];
    const pickupAt = new Date(Date.now() + 10 * 60_000).toISOString();
    const comment = 'Буду за десять хвилин.';
    const result = bookingService.createBooking(BUYER, dish.id, 2, { pickupAt, comment });
    expect(result).toMatchObject({ ok: true, booking: { sellerComment: comment, pickupAt, totalPrice: dish.price * 2 } });
    expect(result.booking?.reference).toMatch(/^FS-[A-Z0-9]+$/);
    expect(messageService.getBookingThread(dish.ownerId, result.booking!.id)).toMatchObject([{ text: comment }]);
    expect(messageService.getThread(dish.ownerId, BUYER.id, dish.id)).toEqual([]);
    expect(bookingService.getByUserId(BUYER.id)[0].sellerComment).toBe(comment);
  });

  it('успішно скасовує активне бронювання та повертає порції', () => {
    const dish = dishService.getAll()[0];
    const initialPortions = dish.portionsAvailable;

    const created = bookingService.createBooking(BUYER, dish.id, 1);
    expect(created.ok).toBe(true);
    expect(dishService.getById(dish.id)?.portionsAvailable).toBe(initialPortions - 1);

    const cancelled = bookingService.cancelBooking(BUYER.id, created.booking!.id);

    expect(cancelled.ok).toBe(true);
    expect(cancelled.booking?.status).toBe('cancelled');
    expect(dishService.getById(dish.id)?.portionsAvailable).toBe(initialPortions);
  });

  it('забороняє повторне скасування та не збільшує порції вдруге', () => {
    const dish = dishService.getAll()[0];
    const initialPortions = dish.portionsAvailable;

    const created = bookingService.createBooking(BUYER, dish.id, 1);
    const firstCancel = bookingService.cancelBooking(BUYER.id, created.booking!.id);
    const secondCancel = bookingService.cancelBooking(BUYER.id, created.booking!.id);

    expect(firstCancel.ok).toBe(true);
    expect(secondCancel.ok).toBe(false);
    expect(dishService.getById(dish.id)?.portionsAvailable).toBe(initialPortions);
  });

  it('не скасовує бронювання, якщо не вдалося записати оновлені порції в food_sharing_dishes_v1', () => {
    const dish = dishService.getAll()[0];
    const initialPortions = dish.portionsAvailable;

    const created = bookingService.createBooking(BUYER, dish.id, 1);
    expect(created.ok).toBe(true);

    const realSet = storageService.set.bind(storageService);
    vi.spyOn(storageService, 'set').mockImplementation((key, value) => {
      if (key === 'food_sharing_dishes_v1') {
        return false;
      }
      return realSet(key, value);
    });

    const cancelled = bookingService.cancelBooking(BUYER.id, created.booking!.id);

    expect(cancelled.ok).toBe(false);
    expect(dishService.getById(dish.id)?.portionsAvailable).toBe(initialPortions - 1);
    expect(bookingService.getByUserId(BUYER.id)[0].status).toBe('active');
  });

  it('відкочує порції в cancelBooking(), якщо не вдалося зберегти food_sharing_bookings_v1', () => {
    const dish = dishService.getAll()[0];
    const initialPortions = dish.portionsAvailable;

    const created = bookingService.createBooking(BUYER, dish.id, 1);
    expect(created.ok).toBe(true);

    const realSet = storageService.set.bind(storageService);
    vi.spyOn(storageService, 'set').mockImplementation((key, value) => {
      if (key === 'food_sharing_bookings_v1') {
        return false;
      }
      return realSet(key, value);
    });

    const cancelled = bookingService.cancelBooking(BUYER.id, created.booking!.id);

    expect(cancelled.ok).toBe(false);
    // Порції мають залишитися зменшеними (відкат після невдалого запису бронювань)
    expect(dishService.getById(dish.id)?.portionsAvailable).toBe(initialPortions - 1);
    expect(bookingService.getByUserId(BUYER.id)[0].status).toBe('active');
  });

  it('відкочує порції в createBooking(), якщо не вдалося зберегти food_sharing_bookings_v1', () => {
    const dish = dishService.getAll()[0];
    const initialPortions = dish.portionsAvailable;

    const realSet = storageService.set.bind(storageService);
    vi.spyOn(storageService, 'set').mockImplementation((key, value) => {
      if (key === 'food_sharing_bookings_v1') {
        return false;
      }
      return realSet(key, value);
    });

    const created = bookingService.createBooking(BUYER, dish.id, 1);

    expect(created.ok).toBe(false);
    expect(dishService.getById(dish.id)?.portionsAvailable).toBe(initialPortions);
    expect(bookingService.getByUserId(BUYER.id)).toHaveLength(0);
  });
});
