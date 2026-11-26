import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MOCK_DISHES } from '../../data/mockDishes';
import { BOOKINGS_STORAGE_KEY } from '../bookingStorage';
import { bookingService } from '../bookingService';
import { DISHES_STORAGE_KEY, dishService } from '../dishService';
import { REVIEWS_KEY, reviewService } from '../reviewService';
import type { User } from '../../types/user';
import { formatReviewDate, summarizeRatings } from '../../utils/reviews';

const buyer: User = { id: 'buyer-test', name: 'Тестовий покупець', email: 'buyer@example.test', role: 'buyer', district: 'Центр' };
const memory = () => {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => { values.set(key, value); },
    removeItem: (key: string) => { values.delete(key); },
    clear: () => values.clear(),
  };
};

describe('reviewService: критерії 4.1', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('localStorage', memory());
  });
  afterEach(() => vi.unstubAllGlobals());

  it('забороняє відгук до підтвердження отримання страви', () => {
    const dish = dishService.getCatalogDishes()[0];
    const booked = bookingService.createBooking(buyer, dish.id, 1);
    expect(booked.ok).toBe(true);
    const result = reviewService.create(buyer, booked.booking!.id, 5, 4, 'Смачно');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('після отримання');
  });

  it('приймає оцінки 1–5 після видачі й блокує повторний відгук', () => {
    const dish = dishService.getCatalogDishes()[0];
    const booked = bookingService.createBooking(buyer, dish.id, 1);
    const cook: User = { id: dish.ownerId, name: 'Кухар', email: 'cook@example.test', role: 'cook', district: 'Центр' };
    expect(bookingService.confirmReceived(cook, booked.booking!.id).ok).toBe(true);
    expect(reviewService.create(buyer, booked.booking!.id, 0, 4, 'Смачно').ok).toBe(false);
    expect(reviewService.create(buyer, booked.booking!.id, 5, 6, 'Смачно').ok).toBe(false);
    expect(reviewService.create(buyer, booked.booking!.id, 5, 4, 'Смачно').ok).toBe(true);
    expect(reviewService.create(buyer, booked.booking!.id, 5, 4, 'Другий').ok).toBe(false);
    expect(reviewService.getByDish(dish.id)).toHaveLength(1);
  });

  it('відокремлює оцінки за ID продавця та страви попри однакові назви', () => {
    const base = { ...MOCK_DISHES[0], title: 'Однаковий заголовок' };
    const first = { ...base, id: 'dish-a', ownerId: 'seller-a' };
    const second = { ...base, id: 'dish-b', ownerId: first.ownerId };
    const empty = { ...base, id: 'dish-empty', ownerId: first.ownerId };
    const foreign = { ...base, id: 'dish-foreign', ownerId: 'seller-b' };
    localStorage.setItem(DISHES_STORAGE_KEY, JSON.stringify([first, second, empty, foreign]));
    const scored = [
      { id: 'first-1', dishId: first.id, quality: 5, freshness: 5 },
      { id: 'first-2', dishId: first.id, quality: 5, freshness: 3 },
      { id: 'second-1', dishId: second.id, quality: 2, freshness: 3 },
      { id: 'foreign-1', dishId: foreign.id, quality: 1, freshness: 2 },
    ].map(review => ({ ...review, buyerId: buyer.id, bookingId: `booking-${review.id}` }));
    localStorage.setItem(REVIEWS_KEY, JSON.stringify(scored));
    expect(summarizeRatings(reviewService.getByDish(first.id))).toEqual({ rating: 4.5, count: 2 });
    expect(summarizeRatings(reviewService.getByDish(second.id))).toEqual({ rating: 2.5, count: 1 });
    expect(summarizeRatings(reviewService.getByDish(empty.id))).toEqual({ rating: null, count: 0 });
    expect(reviewService.getSellerRatings().get(empty.ownerId)).toEqual({ rating: 23 / 6, count: 3 });
    expect(reviewService.getSellerRatings().get(foreign.ownerId)).toEqual({ rating: 1.5, count: 1 });
    expect(reviewService.getBySeller(first.ownerId).map(review => review.id)).toEqual(['first-1', 'first-2', 'second-1']);
    expect(localStorage.getItem(REVIEWS_KEY)).toBe(JSON.stringify(scored));
  });

  it('пов’язує архівний відгук через бронювання й не змішує записи з несумісними ID', () => {
    const booking = {
      id: 'archived-booking', userId: buyer.id, sellerId: 'saved-seller', status: 'received',
      dishId: 'archived-dish', dishTitle: 'Страва', portions: 1,
    };
    localStorage.setItem(BOOKINGS_STORAGE_KEY, JSON.stringify([booking]));
    const first = { id: 'good', bookingId: booking.id, dishId: booking.dishId, buyerId: buyer.id, quality: 5, freshness: 5 };
    const conflict = { ...first, id: 'conflict', dishId: 'dish-1' };
    localStorage.setItem(REVIEWS_KEY, JSON.stringify([first, conflict]));
    expect(reviewService.getSellerRatings().get(booking.sellerId)).toEqual({ rating: 5, count: 1 });
    expect(reviewService.getBySeller(booking.sellerId).map(review => review.id)).toEqual(['good']);
    expect(reviewService.getAll()).toHaveLength(2);
  });

  it('сортує за фактичним часом, а старі відгуки без достовірної дати ставить останніми', () => {
    const seed = [
      { id: 'missing' },
      { id: 'older-offset', createdAt: '2026-11-25T15:40:00+03:00' },
      { id: 'invalid', createdAt: '2026-02-31T08:10:00Z' },
      { id: 'newer-utc', createdAt: '2026-11-25T13:30:00Z' },
      { id: 'day-only', createdAt: '2026-11-26' },
    ].map(review => ({ ...review, dishId: 'dish-1', buyerId: buyer.id, bookingId: `booking-${review.id}` }));
    localStorage.setItem(REVIEWS_KEY, JSON.stringify(seed));
    const expected = ['newer-utc', 'older-offset', 'missing', 'invalid', 'day-only'];
    expect(reviewService.getByDish('dish-1').map(review => review.id)).toEqual(expected);
    expect(reviewService.getByUser(buyer.id).map(review => review.id)).toEqual(expected);
    expect(formatReviewDate(seed[2].createdAt)).toBeNull();
    expect(formatReviewDate(seed[4].createdAt)).toBeNull();
    expect(formatReviewDate(new Date(2026, 10, 25, 15, 30).toISOString())).toBe('25.11.2026, 15:30');
  });
});
