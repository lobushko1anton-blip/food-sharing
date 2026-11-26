import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DishInput } from '../../types/dish';
import { User } from '../../types/user';
import { DISHES_STORAGE_KEY, dishService } from '../dishService';
import {
  MODERATION_DECISIONS_STORAGE_KEY,
  moderationService,
} from '../moderationService';
import { storageService } from '../storageService';

const MODERATOR: User = {
  id: 'user-mod-1',
  name: 'Андрій Мельник',
  email: 'moderator@foodsharing.local',
  role: 'moderator',
  district: 'Олексіївка',
};

const COOK: User = {
  id: 'user-cook-1',
  name: 'Марія Савченко',
  email: 'cook@foodsharing.local',
  role: 'cook',
  district: 'Павлове Поле',
};

const BUYER: User = {
  id: 'user-buyer-1',
  name: 'Олена Коваленко',
  email: 'buyer@foodsharing.local',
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

const buildDishInput = (hoursAhead = 12): DishInput => ({
  title: 'Домашній борщ',
  description: 'Свіжозварений борщ на овочевому бульйоні',
  category: 'Перші страви',
  ingredients: ['Буряк', 'Капуста', 'Картопля'],
  allergens: [],
  portionsAvailable: 4,
  price: 90,
  isFree: false,
  location: 'вул. Науки, 14',
  latitude: 50.010,
  longitude: 36.230,
  imageUrl: 'https://example.com/borsch.jpg',
  expiresAt: new Date(Date.now() + hoursAhead * 60 * 60 * 1000).toISOString(),
});

describe('moderationService', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  it('повертає оголошення зі статусом pending для модератора', () => {
    const created = dishService.createDish(COOK, buildDishInput(), 'pending');
    expect(created.ok).toBe(true);

    const pending = moderationService.getPendingDishes();
    expect(pending.some((item) => item.dish.id === created.dish!.id)).toBe(true);
  });

  it('схвалює pending-оголошення, переводить у published та зберігає метадані рішення', () => {
    const created = dishService.createDish(COOK, buildDishInput(), 'pending');
    const dishId = created.dish!.id;
    const nowMs = Date.now();

    const approved = moderationService.approveDish(MODERATOR, dishId, nowMs);

    expect(approved.ok).toBe(true);
    expect(approved.dish?.status).toBe('published');
    expect(approved.decision?.moderatorId).toBe(MODERATOR.id);
    expect(approved.decision?.decision).toBe('approved');
    expect(approved.decision?.decidedAt).toBe(new Date(nowMs).toISOString());

    expect(dishService.getById(dishId)?.status).toBe('published');
    expect(moderationService.getLatestDecision(dishId)?.moderatorId).toBe(MODERATOR.id);
  });

  it('відхиляє pending-оголошення лише за наявності обов’язкової причини', () => {
    const created = dishService.createDish(COOK, buildDishInput(), 'pending');
    const dishId = created.dish!.id;

    const emptyReason = moderationService.rejectDish(MODERATOR, dishId, '   ');
    expect(emptyReason.ok).toBe(false);
    expect(dishService.getById(dishId)?.status).toBe('pending');

    const rejected = moderationService.rejectDish(
      MODERATOR,
      dishId,
      'Додайте повний перелік алергенів',
    );
    expect(rejected.ok).toBe(true);
    expect(rejected.dish?.status).toBe('rejected');
    expect(rejected.decision?.reason).toBe('Додайте повний перелік алергенів');
    expect(rejected.decision?.moderatorId).toBe(MODERATOR.id);
    expect(dishService.getById(dishId)?.status).toBe('rejected');
  });

  it('забороняє покупцю, кухарю та неавторизованому користувачу виконувати модерацію', () => {
    const created = dishService.createDish(COOK, buildDishInput(), 'pending');
    const dishId = created.dish!.id;

    expect(moderationService.approveDish(null, dishId).ok).toBe(false);
    expect(moderationService.approveDish(BUYER, dishId).ok).toBe(false);
    expect(moderationService.approveDish(COOK, dishId).ok).toBe(false);
    expect(moderationService.rejectDish(BUYER, dishId, 'Причина').ok).toBe(false);
    expect(moderationService.rejectDish(COOK, dishId, 'Причина').ok).toBe(false);
    expect(dishService.getById(dishId)?.status).toBe('pending');
  });

  it('забороняє повторне рішення щодо вже обробленого оголошення', () => {
    const created = dishService.createDish(COOK, buildDishInput(), 'pending');
    const dishId = created.dish!.id;

    const first = moderationService.approveDish(MODERATOR, dishId);
    expect(first.ok).toBe(true);

    const secondApprove = moderationService.approveDish(MODERATOR, dishId);
    const secondReject = moderationService.rejectDish(MODERATOR, dishId, 'Запізно');

    expect(secondApprove.ok).toBe(false);
    expect(secondReject.ok).toBe(false);
    expect(dishService.getById(dishId)?.status).toBe('published');
  });

  it('забороняє схвалювати прострочене оголошення, але дозволяє його відхилити', () => {
    const created = dishService.createDish(COOK, buildDishInput(1), 'pending');
    const dishId = created.dish!.id;

    // Імітуємо момент часу через 2 години (строк придатності вже минув)
    const futureNowMs = Date.now() + 2 * 60 * 60 * 1000;

    const approveExpired = moderationService.approveDish(MODERATOR, dishId, futureNowMs);
    expect(approveExpired.ok).toBe(false);
    expect(dishService.getById(dishId)?.status).toBe('pending');

    const rejectExpired = moderationService.rejectDish(
      MODERATOR,
      dishId,
      'Строк придатності вже закінчився',
      futureNowMs,
    );
    expect(rejectExpired.ok).toBe(true);
    expect(dishService.getById(dishId)?.status).toBe('rejected');
  });

  it('дозволяє повторно надіслати відхилену страву після виправлення та знову її змодерувати', () => {
    const created = dishService.createDish(COOK, buildDishInput(), 'pending');
    const dishId = created.dish!.id;

    const rejected = moderationService.rejectDish(MODERATOR, dishId, 'Некоректний опис');
    expect(rejected.ok).toBe(true);
    expect(dishService.getById(dishId)?.status).toBe('rejected');

    // Кухар виправляє страву та повторно надсилає на модерацію
    const resubmitted = dishService.updateDish(
      COOK,
      dishId,
      { ...buildDishInput(), description: 'Оновлений детальний опис страви' },
      'pending',
    );
    expect(resubmitted.ok).toBe(true);
    expect(resubmitted.dish?.status).toBe('pending');

    // Модератор тепер може схвалити виправлене оголошення
    const approved = moderationService.approveDish(MODERATOR, dishId);
    expect(approved.ok).toBe(true);
    expect(approved.dish?.status).toBe('published');

    const history = moderationService.getDecisionHistory(dishId);
    expect(history).toHaveLength(2);
    expect(history[0].decision).toBe('approved');
    expect(history[1].decision).toBe('rejected');
    expect(history[1].reason).toBe('Некоректний опис');
  });

  it('відкочує статус страви, якщо не вдалося зберегти рішення модератора в LocalStorage', () => {
    const created = dishService.createDish(COOK, buildDishInput(), 'pending');
    const dishId = created.dish!.id;

    const realSet = storageService.set.bind(storageService);
    vi.spyOn(storageService, 'set').mockImplementation((key, value) => {
      if (key === MODERATION_DECISIONS_STORAGE_KEY) {
        return false;
      }
      return realSet(key, value);
    });

    const result = moderationService.approveDish(MODERATOR, dishId);
    expect(result.ok).toBe(false);
    expect(dishService.getById(dishId)?.status).toBe('pending');
    expect(localStorage.getItem(DISHES_STORAGE_KEY)).toBeTruthy();
  });
});