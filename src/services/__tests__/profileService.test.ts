import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEMO_USERS } from '../../data/mockUsers';
import type { ProfileInput, User } from '../../types/user';
import { MAX_BIO_LENGTH, profileName } from '../../utils/profile';
import { authService, PROFILE_OVERRIDES_KEY } from '../authService';
import { bookingService } from '../bookingService';
import { dishService } from '../dishService';
import { messageService } from '../messageService';
import { moderationService } from '../moderationService';
import { getProfileActivity } from '../profileService';
import { reviewService } from '../reviewService';

const buyer = DEMO_USERS.find(user => user.role === 'buyer')!;
const cook = DEMO_USERS.find(user => user.role === 'cook')!;
const moderator = DEMO_USERS.find(user => user.role === 'moderator')!;
const point = { latitude: 50.001, longitude: 36.231, source: 'manual' as const, address: 'вул. Сумська, 45, Харків' };
const input: ProfileInput = { firstName: 'Олена', lastName: '', bio: 'Перший рядок\nДругий рядок', profileLocation: point };
const authenticate = (user: typeof buyer) => authService.login(user.email, user.password)!;
const metrics = (user: User) => Object.fromEntries(getProfileActivity(user).metrics.map(metric => [metric.label, metric.value]));

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  });
});
afterEach(() => vi.unstubAllGlobals());

describe('профіль та старі облікові записи', () => {
  it('підтримує старе повне ім’я, попередній район і стабільний ID', () => {
    const historicalName = 'Марія  Савченко Гринь';
    localStorage.setItem(PROFILE_OVERRIDES_KEY, JSON.stringify({ [cook.id]: { name: historicalName, district: 'Старий район' } }));
    const user = authenticate(cook);
    expect(profileName(user)).toEqual({ firstName: 'Марія', lastName: 'Савченко Гринь' });
    const saved = authService.updateProfile(user, { ...profileName(user), bio: '', profileLocation: null });
    expect(saved).toMatchObject({ id: cook.id, role: cook.role, name: historicalName, district: 'Старий район' });
    expect(authService.getCurrentUser()?.name).toBe(historicalName);
  });

  it('зберігає рядки та приватну адресу лише у відповідному профілі, дозволяє очистити її', () => {
    expect(authService.updateProfile(authenticate(buyer), input)).toMatchObject({ ...input, id: buyer.id, name: 'Олена' });
    expect(authService.getCurrentUser()).toMatchObject(input);
    expect(authService.getPublicDisplayNames().get(buyer.id)).toBe('Олена');
    expect(JSON.stringify([...authService.getPublicDisplayNames()])).not.toContain(point.address);
    expect(authenticate(cook).profileLocation).toBeUndefined();
    expect(authenticate(buyer).profileLocation).toEqual(point);
    expect(authService.updateProfile(authService.getCurrentUser()!, { ...input, profileLocation: null })?.profileLocation).toBeNull();
    expect(authenticate(buyer).profileLocation).toBeNull();
  });

  it('перевіряє обов’язкове ім’я, довжину опису й координати до запису', () => {
    const user = authenticate(buyer);
    expect(authService.updateProfile(user, { ...input, firstName: '  ' })).toBeNull();
    expect(authService.updateProfile(user, { ...input, bio: 'а'.repeat(MAX_BIO_LENGTH + 1) })).toBeNull();
    expect(authService.updateProfile(user, { ...input, profileLocation: { ...point, latitude: 94 } })).toBeNull();
    expect(localStorage.getItem(PROFILE_OVERRIDES_KEY)).toBeNull();
    expect(authService.updateProfile(user, { ...input, bio: 'а'.repeat(MAX_BIO_LENGTH) })?.bio?.length).toBe(MAX_BIO_LENGTH);
  });

  it('оновлює видиме ім’я в наявних стравах, заявках, повідомленнях і відгуках', () => {
    const dish = dishService.getByOwnerId(cook.id)[0];
    const booking = bookingService.createBooking(buyer, dish.id, 1, { comment: 'Перевірка імені' }).booking!;
    expect(bookingService.confirmReceived(cook, booking.id).ok).toBe(true);
    expect(reviewService.create(buyer, booking.id, 5, 4, 'Дякую!').ok).toBe(true);
    authService.updateProfile(authenticate(buyer), { ...input, firstName: 'Зоряна' });
    authService.updateProfile(authenticate(cook), { ...input, firstName: 'Марія', lastName: 'Коваль' });
    expect(dishService.getById(dish.id)).toMatchObject({ seller: { name: 'Марія Коваль' }, latitude: dish.latitude, longitude: dish.longitude });
    expect(bookingService.getByUserId(buyer.id)[0]).toMatchObject({ id: booking.id, buyerName: 'Зоряна', sellerName: 'Марія Коваль' });
    expect(messageService.getThreads(cook.id)[0].peerName).toBe('Зоряна');
    expect(reviewService.getByDish(dish.id)[0].buyerName).toBe('Зоряна');
  });
});

describe('показники профілю', () => {
  it('розрізняє активні, отримані та скасовані заявки й обчислює рейтинг за відгуком', () => {
    const dish = dishService.getByOwnerId(cook.id)[0];
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    bookingService.createBooking(buyer, dish.id, 1);
    const cancelled = bookingService.createBooking(buyer, dish.id, 1).booking!;
    expect(bookingService.cancelBooking(buyer.id, cancelled.id).ok).toBe(true);
    expect(bookingService.confirmReceived(cook, first.id).ok).toBe(true);
    expect(metrics(cook)['Рейтинг']).toBe('Ще немає оцінок');
    expect(reviewService.create(buyer, first.id, 5, 4, 'Добра страва').ok).toBe(true);
    expect(metrics(buyer)).toEqual({
      'Усі бронювання': 3, 'Активні бронювання': 1, 'Отримані замовлення': 1, 'Залишені відгуки': 1,
    });
    expect(metrics(cook)).toEqual({ 'Мої страви': 2, 'Активні замовлення': 1, 'Завершені замовлення': 1, 'Рейтинг': '★ 4,5' });
    expect(getProfileActivity(cook).reviews).toHaveLength(1);
  });

  it('зіставляє чергу й фактичні рішення за ID модератора', () => {
    const source = dishService.getByOwnerId(cook.id)[0];
    const dish = dishService.createDish(cook, source).dish!;
    const rejected = dishService.createDish(cook, source).dish!;
    const another = dishService.createDish(cook, source).dish!;
    dishService.createDish(cook, source);
    expect(moderationService.approveDish(moderator, dish.id).ok).toBe(true);
    expect(moderationService.rejectDish(moderator, rejected.id, 'Потрібен точніший склад.').ok).toBe(true);
    expect(moderationService.approveDish({ ...moderator, id: 'another-mod' }, another.id).ok).toBe(true);
    expect(metrics(moderator)).toEqual({
      'Очікують модерації': 1, 'Схвалено оголошень': 1, 'Відхилено оголошень': 1, 'Усього перевірено': 2,
    });
  });
});
