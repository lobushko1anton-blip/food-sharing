import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DISHES_STORAGE_KEY, dishService, getDishImages, getDishInputErrors } from '../dishService';
import { DishInput } from '../../types/dish';
import { User } from '../../types/user';
import { bookingService } from '../bookingService';
import { moderationService } from '../moderationService';

const COOK_A: User = {
  id: 'cook-a',
  name: 'Кухар А',
  email: 'a@foodsharing.local',
  role: 'cook',
  district: 'Центр',
};

const COOK_B: User = {
  id: 'cook-b',
  name: 'Кухар Б',
  email: 'b@foodsharing.local',
  role: 'cook',
  district: 'Салтівка',
};

const BUYER: User = {
  id: 'buyer-1',
  name: 'Покупець',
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

const validInput = (hoursAhead = 15): DishInput => ({
  title: 'Домашній пиріг',
  description: 'Свіжий яблучний пиріг',
  category: 'Випічка',
  ingredients: ['Борошно', 'Яблука'],
  allergens: ['Глютен'],
  portionsAvailable: 5,
  price: 120,
  isFree: false,
  location: 'вул. Сумська, 10',
  latitude: 50.002,
  longitude: 36.232,
  imageUrl: 'https://example.com/pie.jpg',
  expiresAt: new Date(Date.now() + hoursAhead * 60 * 60 * 1000).toISOString(),
});

describe('dishService (кабінет кухаря)', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  it('дозволяє кухарю створити чернетку або надіслати на модерацію', () => {
    const draft = dishService.createDish(COOK_A, validInput(), 'draft');
    const pending = dishService.createDish(COOK_A, validInput(), 'pending');

    expect(draft.ok).toBe(true);
    expect(draft.dish?.status).toBe('draft');
    expect(pending.ok).toBe(true);
    expect(pending.dish?.status).toBe('pending');
  });

  it('відхиляє створення страви покупцем або з некоректними даними', () => {
    expect(dishService.createDish(BUYER, validInput(), 'pending').ok).toBe(false);
    expect(dishService.createDish(COOK_A, { ...validInput(), price: -10 }, 'pending').ok).toBe(false);
    expect(dishService.createDish(COOK_A, { ...validInput(), portionsAvailable: 0 }, 'pending').ok).toBe(false);
    expect(dishService.createDish(COOK_A, validInput(-2), 'pending').ok).toBe(false);
  });

  it('перевіряє власника при редагуванні та зміні статусу в сервісному шарі', () => {
    const created = dishService.createDish(COOK_A, validInput(), 'draft');
    const dishId = created.dish!.id;

    // Чужий кухар не може редагувати або змінювати статус
    expect(dishService.updateDish(COOK_B, dishId, { ...validInput(), title: 'Злам' }).ok).toBe(false);
    expect(dishService.submitDraft(COOK_B, dishId).ok).toBe(false);

    // Власник може редагувати і переводити чернетку на модерацію
    const edited = dishService.updateDish(COOK_A, dishId, { ...validInput(), title: 'Оновлений пиріг' });
    expect(edited.ok).toBe(true);
    expect(edited.dish?.title).toBe('Оновлений пиріг');

    const submitted = dishService.submitDraft(COOK_A, dishId);
    expect(submitted.ok).toBe(true);
    expect(submitted.dish?.status).toBe('pending');
  });

  it('дозволяє призупинити опубліковану страву та відновити її', () => {
    // Беремо демонстраційну опубліковану страву власника cook-demo-1
    const demoDish = dishService.getAll()[0];
    const demoCook: User = { ...COOK_A, id: demoDish.ownerId };

    const paused = dishService.pauseDish(demoCook, demoDish.id);
    expect(paused.ok).toBe(true);
    expect(paused.dish?.status).toBe('paused');
    expect(dishService.getCatalogDishes().some((d) => d.id === demoDish.id)).toBe(false);

    const resumed = dishService.resumeDish(demoCook, demoDish.id);
    expect(resumed.ok).toBe(true);
    expect(resumed.dish?.status).toBe('published');
    expect(dishService.getCatalogDishes().some((d) => d.id === demoDish.id)).toBe(true);
  });

  it('підтримує сумісність зі старими даними без поля status і фільтрує каталог', () => {
    const legacyDishes = [
      {
        id: 'legacy-1',
        title: 'Стара страва',
        description: 'Без status',
        category: 'Інше',
        ingredients: [],
        allergens: [],
        portionsAvailable: 2,
        price: 50,
        isFree: false,
        location: 'Харків',
        imageUrl: 'https://example.com/old.jpg',
        expiresAt: new Date(Date.now() + 5 * 60 * 60 * 1000).toISOString(),
        seller: { id: 'cook-a', name: 'Кухар А' },
        createdAt: new Date().toISOString(),
      },
    ];
    localStorage.setItem(DISHES_STORAGE_KEY, JSON.stringify(legacyDishes));

    const catalog = dishService.getCatalogDishes();
    expect(catalog).toHaveLength(1);
    expect(catalog[0].status).toBe('published');
    expect(catalog[0].ownerId).toBe('cook-a');
  });

  it('одноразово мігрує записи, зберігає чинні коди та усуває конфлікти', () => {
    const source = [
      { id: 'legacy-no-code', title: 'Пиріг', extensions: { keep: true } },
      { id: 'legacy-with-code', title: 'Пиріг', publicCode: 'FS-D-000009' },
      { id: 'legacy-duplicate', title: 'Пиріг', publicCode: 'FS-D-000009' },
      { id: 'legacy-invalid-code', title: 'Пиріг', publicCode: 'FS-D-000000' },
      { unknownRecord: true },
    ];
    localStorage.setItem(DISHES_STORAGE_KEY, JSON.stringify(source));
    const write = vi.spyOn(localStorage, 'setItem');
    const migrated = dishService.getAll();
    expect(migrated.map(dish => [dish.id, dish.publicCode])).toEqual([
      ['legacy-no-code', 'FS-D-000010'],
      ['legacy-with-code', 'FS-D-000009'],
      ['legacy-duplicate', 'FS-D-000011'],
      ['legacy-invalid-code', 'FS-D-000012'],
    ]);
    const saved = JSON.parse(localStorage.getItem(DISHES_STORAGE_KEY)!);
    expect(saved[0]).toEqual({ ...source[0], publicCode: 'FS-D-000010' });
    expect(saved[4]).toEqual(source[4]);
    expect(saved).toHaveLength(source.length);
    expect(dishService.getById('legacy-no-code')?.publicCode).toBe('FS-D-000010');
    expect(write).toHaveBeenCalledTimes(1);
    expect(dishService.createDish(COOK_A, validInput(), 'draft').dish?.publicCode).toBe('FS-D-000013');
  });

  it('розрізняє однойменні страви й зберігає код після редагування, модерації та бронювання', () => {
    const input = validInput();
    const first = dishService.createDish(COOK_A, input, 'pending').dish!;
    const second = dishService.createDish(COOK_A, input, 'pending').dish!;
    expect(first.publicCode).toMatch(/^FS-D-\d{6,}$/);
    expect(second.publicCode).not.toBe(first.publicCode);
    expect(first.id).not.toBe(second.id);
    expect(dishService.updateDish(COOK_A, first.id, { ...input, title: 'Інша назва' }).dish?.publicCode).toBe(first.publicCode);
    const moderator: User = { ...COOK_B, role: 'moderator' };
    expect(moderationService.approveDish(moderator, first.id).dish?.publicCode).toBe(first.publicCode);
    expect(moderationService.rejectDish(moderator, second.id, 'Уточніть інгредієнти').dish?.publicCode).toBe(second.publicCode);
    expect(bookingService.createBooking(BUYER, first.id, 1).booking?.dishId).toBe(first.id);
    expect(dishService.getById(first.id)?.publicCode).toBe(first.publicCode);
    expect(dishService.getById(second.id)?.publicCode).toBe(second.publicCode);
    const codes = dishService.getAll().map(dish => dish.publicCode);
    expect(new Set(codes).size).toBe(codes.length);
  });

  it('показує мігрований код лише після успішного запису в сховище', () => {
    const source = [{ id: 'legacy-retry', title: 'Страва' }];
    localStorage.setItem(DISHES_STORAGE_KEY, JSON.stringify(source));
    const write = vi.spyOn(localStorage, 'setItem').mockImplementationOnce(() => { throw Error('quota'); });
    expect(dishService.getById('legacy-retry')?.publicCode).toBeUndefined();
    expect(JSON.parse(localStorage.getItem(DISHES_STORAGE_KEY)!)).toEqual(source);
    expect(dishService.getById('legacy-retry')?.publicCode).toBe('FS-D-000001');
    expect(write).toHaveBeenCalledTimes(2);
  });
});

describe('допрацювання ЛР5: часткові чернетки й до 5 фото', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.stubGlobal('localStorage', createMemoryStorage());
  });

  it('дозволяє зберігати неповну чернетку, але блокує її подання на модерацію', () => {
    const partial: DishInput = { ...validInput(), title: 'Пиріг — чернетка', description: '', ingredients: [], imageUrl: '', imageUrls: [], expiresAt: '', portionsAvailable: 0 };
    const saved = dishService.createDish(COOK_A, partial, 'draft');
    expect(saved.ok).toBe(true);
    expect(saved.dish?.status).toBe('draft');
    expect(saved.dish?.expiresAt).toBe('');
    expect(saved.dish?.imageUrls).toEqual([]);
    expect(dishService.submitDraft(COOK_A, saved.dish!.id).ok).toBe(false);
    expect(dishService.getById(saved.dish!.id)?.status).toBe('draft');
    expect(dishService.updateDish(COOK_A, saved.dish!.id, validInput(), 'draft').ok).toBe(true);
    expect(dishService.submitDraft(COOK_A, saved.dish!.id).ok).toBe(true);
  });

  it('забороняє чернетку без жодного заповненого поля', () => {
    const empty: DishInput = { title: '', description: '', category: '', ingredients: [], allergens: [], portionsAvailable: 0, price: 0, isFree: false, location: '', imageUrl: '', imageUrls: [], expiresAt: '' };
    const result = dishService.createDish(COOK_A, empty, 'draft');
    expect(result.ok).toBe(false);
    expect(result.error).toContain('хоча б одне поле');
  });

  it('зберігає п’ять фотографій, використовує першу як головну, відхиляє шосту', () => {
    const urls = Array.from({ length: 5 }, (_, i) => `https://example.com/photo-${i}.jpg`);
    const input: DishInput = { ...validInput(), imageUrl: urls[0], imageUrls: urls };
    const result = dishService.createDish(COOK_A, input, 'pending');
    expect(result.ok).toBe(true);
    expect(result.dish?.imageUrl).toBe(urls[0]);
    expect(getDishImages(result.dish!)).toEqual(urls);
    const tooMany = { ...input, imageUrls: [...urls, 'https://example.com/extra.jpg'] };
    expect(getDishInputErrors(tooMany).imageUrls).toMatch(/5/);
    expect(dishService.createDish(COOK_A, tooMany, 'pending').ok).toBe(false);
  });
});
