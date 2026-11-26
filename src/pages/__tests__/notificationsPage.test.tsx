import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../context/AuthContext';
import { authService } from '../../services/authService';
import { bookingReference, bookingService } from '../../services/bookingService';
import { BOOKINGS_STORAGE_KEY } from '../../services/bookingStorage';
import { dishService } from '../../services/dishService';
import { messageService } from '../../services/messageService';
import { moderationService } from '../../services/moderationService';
import { NOTIFICATIONS_KEY, notificationService, type Notice } from '../../services/notificationService';
import { reviewService } from '../../services/reviewService';
import type { User } from '../../types/user';
import { bookingDetailsLink, messageLink } from '../../utils/messageLinks';
import { NotificationsPage } from '../NotificationsPage';

const buyer: User = { id: 'notice-page-buyer', role: 'buyer', name: 'Покупець', email: 'buyer@example.test', district: 'Центр' };
const moderator: User = { ...buyer, id: 'notice-page-moderator', role: 'moderator' };

const articles = (html: string) => html.match(/<article\b[\s\S]*?<\/article>/g) ?? [];

const renderPage = (user: User) => {
  vi.spyOn(authService, 'getCurrentUser').mockReturnValue(user);
  return renderToStaticMarkup(<StaticRouter location="/notifications"><AuthProvider><NotificationsPage/></AuthProvider></StaticRouter>);
};

describe('сторінка сповіщень', () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: (key: string, value: string) => stored.set(key, value) });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('показує контекст, точні посилання та обидва стани без зміни прочитаності під час відкриття', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook' };
    const booking = bookingService.createBooking(buyer, dish.id, 1, { comment: 'Коментар до заявки' }).booking!;
    messageService.send(buyer, dish.id, dish.ownerId, dish.seller.name, 'Загальне запитання');
    const read = notificationService.getByUser(cook.id).find(notice => notice.bookingId === booking.id && notice.type === 'booking')!;
    notificationService.markRead(cook.id, read.id);

    const html = renderPage(cook);
    expect(html).toContain(`Заявка ${bookingReference(booking)}`);
    expect(html).toContain(`href="${bookingDetailsLink(booking.id, true)}">Перейти до заявки`);
    expect(html).toContain(`href="${messageLink({ bookingId: booking.id })}">Відкрити діалог`);
    expect(html).toContain(`${dish.title} · Загальні питання`);
    expect(articles(html).find(card => card.includes('Загальні питання'))).toContain(`>${dish.publicCode}</span>`);
    expect(html).toContain('>Прочитано</span>');
    expect(html).toContain('>Нове</span>');
    expect(notificationService.getByUser(cook.id).filter(notice => notice.read).map(notice => notice.id)).toEqual([read.id]);
  });

  it('показує правильний номер на кожній новій картці для покупця й продавця', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook' };
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    expect(bookingService.cancelBooking(buyer.id, first.id).ok).toBe(true);
    expect(bookingService.confirmReceived(cook, second.id).ok).toBe(true);

    for (const user of [buyer, cook]) {
      const cards = articles(renderPage(user));
      const notices = notificationService.getByUser(user.id);
      expect(notices).toHaveLength(3);
      expect(cards).toHaveLength(3);
      for (const [index, notice] of notices.entries()) {
        const booking = notice.bookingId === first.id ? first : second;
        expect(cards[index]).toContain(notice.title);
        expect(cards[index]).toContain(`Заявка ${bookingReference(booking)}`);
        expect(cards[index]).toContain(`href="${bookingDetailsLink(booking.id, user.role === 'cook')}"`);
      }
    }
  });

  it('розрізняє однойменні оголошення в рішеннях модератора, нагадуванні та відгуку', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook' };
    const now = Date.now();
    const fields = { ...dish, title: 'Фокачча з розмарином', expiresAt: new Date(now + 600_000).toISOString() };
    const first = dishService.createDish(cook, fields, 'pending').dish!;
    const second = dishService.createDish(cook, fields, 'pending').dish!;
    expect(first.id).not.toBe(second.id);
    expect(moderationService.approveDish(moderator, first.id).ok).toBe(true);
    expect(moderationService.rejectDish(moderator, second.id, 'Уточніть склад').ok).toBe(true);
    notificationService.warnExpiring(cook.id, [first], now);
    const booking = bookingService.createBooking(buyer, first.id, 1).booking!;
    expect(bookingService.confirmReceived(cook, booking.id).ok).toBe(true);
    expect(reviewService.create(buyer, booking.id, 5, 5, 'Дякую!').ok).toBe(true);
    const cards = articles(renderPage(cook));
    for (const [title, expected] of [
      ['Оголошення схвалено', first], ['Оголошення відхилено', second],
      ['Термін придатності', first], ['Новий відгук', first],
    ] as const) {
      const card = cards.find(item => item.includes(`>${title}</h2>`));
      expect(card).toContain('Код оголошення:');
      expect(card).toContain(`>${expected.publicCode}</span>`);
      expect(card).not.toContain(`>${expected.id}</span>`);
      expect(card).not.toContain(`>${expected.id === first.id ? second.publicCode : first.publicCode}</span>`);
      if (title !== 'Новий відгук') expect(card).toContain(`href="/my-dishes/${expected.id}/edit">Переглянути страву`);
    }
    const reviewCard = cards.find(card => card.includes('Новий відгук'));
    expect(reviewCard).toContain(`Заявка ${bookingReference(booking)}`);
    expect(reviewCard).toContain(`href="${bookingDetailsLink(booking.id, true)}">Перейти до заявки`);
    expect(reviewCard).toContain(`href="/dishes/${first.id}">Переглянути страву`);
    expect(articles(renderPage(moderator))).toHaveLength(0);
  });

  it('відновлює старі зв’язки за ключем події або однозначним номером заявки', () => {
    const dish = dishService.getCatalogDishes()[0];
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const third = { ...second, id: 'legacy-colliding-booking' };
    const legacy: Notice = {
      id: 'legacy', userId: buyer.id, title: 'Бронювання створено', message: 'Стара подія',
      href: '/my-bookings', createdAt: '2026-11-25T05:48:31.000Z', read: false,
    };
    const saved = [
      { ...legacy, id: 'legacy-event', message: 'Точний ключ', eventKey: `booking:${second.id}:created` },
      { ...legacy, id: 'legacy-reference', message: 'Точний номер', reference: bookingReference(first) },
      { ...legacy, id: 'legacy-ambiguous', message: 'Неоднозначний номер', reference: bookingReference(second) },
    ];
    localStorage.setItem(BOOKINGS_STORAGE_KEY, JSON.stringify([first, second, third]));
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(saved));

    const cards = articles(renderPage(buyer));
    expect(cards.find(card => card.includes('Точний ключ'))).toContain(bookingDetailsLink(second.id, false));
    expect(cards.find(card => card.includes('Точний номер'))).toContain(bookingDetailsLink(first.id, false));
    const ambiguous = cards.find(card => card.includes('Неоднозначний номер'));
    expect(ambiguous).toContain('href="/my-bookings"');
    expect(ambiguous).toContain('У сповіщенні бракує даних, щоб відкрити конкретну заявку.');
    expect(ambiguous).not.toContain('Заявка FS-');
    expect(JSON.parse(localStorage.getItem(NOTIFICATIONS_KEY)!)).toEqual(saved);
  });

  it('відновлює заявку старого відгуку за ID відгуку й код оголошення за точним маршрутом', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook' };
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    expect(bookingService.confirmReceived(cook, second.id).ok).toBe(true);
    expect(reviewService.create(buyer, second.id, 5, 5, 'Дякую!').ok).toBe(true);
    const reviewNotice = notificationService.getByUser(cook.id).find(notice => notice.type === 'review')!;
    const legacy = { ...reviewNotice, bookingId: undefined, reference: undefined, dishId: undefined };
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify([legacy]));

    const [card] = articles(renderPage(cook));
    expect(card).toContain(`Заявка ${bookingReference(second)}`);
    expect(card).not.toContain(bookingReference(first));
    expect(card).toContain(`>${dish.publicCode}</span>`);
    expect(card).toContain(`href="${bookingDetailsLink(second.id, true)}">Перейти до заявки`);
    expect(card).toContain(`href="/dishes/${dish.id}"`);
  });

  it('відновлює код старої модерації за рішенням і пропускає сповіщення лише з назвою', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook' };
    const pending = dishService.createDish(cook, dish, 'pending').dish!;
    expect(moderationService.approveDish(moderator, pending.id).ok).toBe(true);
    const current = notificationService.getByUser(cook.id)[0];
    const preserved = [
      { ...current, href: '/my-dishes', dishId: undefined },
      { ...current, id: 'legacy-title-only', eventKey: undefined, message: `Старий запис «${pending.title}»`,
        dishId: undefined, href: '/my-dishes' },
    ];
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(preserved));
    const [linked, unknown] = articles(renderPage(cook));
    expect(linked).toContain(`>${pending.publicCode}</span>`);
    expect(linked).toContain(`href="/my-dishes/${pending.id}/edit">Переглянути страву`);
    expect(unknown).not.toContain('Код оголошення:');
    expect(unknown).toContain('href="/my-dishes">До моїх страв');
  });

  it('зберігає загальний перехід старої події й відновлює зв’язок лише за явним ID', () => {
    const dish = dishService.getCatalogDishes()[0];
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    bookingService.createBooking(buyer, dish.id, 1);
    const createdAt = new Date(2026, 10, 25, 5, 48, 31).toISOString();
    const legacy: Notice = {
      id: 'legacy-no-id', title: 'Бронювання створено', message: 'Стара подія без ID заявки', userId: buyer.id,
      href: '/my-bookings', createdAt, read: false,
    };
    const legacyReceived = { ...legacy, id: 'legacy-received', title: 'Страву передано', href: `/review/${first.id}` };
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify([legacy, legacyReceived]));

    const html = renderPage(buyer);
    expect(html).toContain('>25.11.2026, 05:48</time>');
    expect(html).not.toContain('25.11.2026, 05:48:31');
    expect(html).toContain('href="/my-bookings">Усі бронювання');
    expect(html).toContain('У сповіщенні бракує даних, щоб відкрити конкретну заявку.');
    expect(html).toContain(`href="${bookingDetailsLink(first.id, false)}">Перейти до заявки`);
    expect(html.split('Заявка FS-')).toHaveLength(2);
    expect(JSON.parse(localStorage.getItem(NOTIFICATIONS_KEY)!)).toEqual([legacy, legacyReceived]);
  });

  it('відкриває заявку незалежно від заголовка, старого маршруту й назви події', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook' };
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const base: Notice = {
      id: 'old', title: 'Статус змінився', message: 'Підтверджено', createdAt: first.createdAt!, read: false, userId: buyer.id,
    };
    const link = bookingDetailsLink(second.id, false).replace('?', '/?');
    const saved = [
      { ...base, id: 'metadata', bookingId: first.id, href: '/orders' },
      { ...base, id: 'link', href: link },
      { ...base, id: 'event', userId: cook.id, eventKey: `booking:${first.id}:status-changed` },
      { ...base, id: 'empty', userId: cook.id, href: '/orders' },
    ];
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(saved));
    const buyerCards = articles(renderPage(buyer));
    expect(buyerCards[0]).toContain(`href="${bookingDetailsLink(first.id, false)}">Перейти до заявки`);
    expect(buyerCards[1]).toContain(`href="${bookingDetailsLink(second.id, false)}">Перейти до заявки`);
    const sellerCards = articles(renderPage(cook));
    expect(sellerCards[0]).toContain(`href="${bookingDetailsLink(first.id, true)}">Перейти до заявки`);
    expect(sellerCards[1]).toContain('href="/orders">Усі замовлення');
    expect(sellerCards[1]).toContain('У сповіщенні бракує даних');
    expect(JSON.parse(localStorage.getItem(NOTIFICATIONS_KEY)!)).toEqual(saved);
  });

  it('залишає загальний перехід, якщо збережені посилання містять суперечливі ID', () => {
    const dish = dishService.getCatalogDishes()[0];
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const base = {
      title: 'Бронювання створено', message: 'Страва заброньована', createdAt: first.createdAt!, read: false, userId: buyer.id,
    };
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify([
      { ...base, id: 'conflicting-query', href: `${bookingDetailsLink(first.id, false)}&bookingId=${second.id}` },
      { ...base, id: 'conflicting-event', href: bookingDetailsLink(first.id, false), eventKey: `booking:${second.id}:created` },
    ]));
    for (const card of articles(renderPage(buyer))) {
      expect(card).toContain('href="/my-bookings">Усі бронювання');
      expect(card).toContain('У сповіщенні бракує даних');
      expect(card).not.toContain('Перейти до заявки');
    }
  });

  it('відновлює номер із тексту старого сповіщення, якщо він однозначний', () => {
    const dish = dishService.getCatalogDishes()[0];
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const base = {
      title: 'Бронювання створено', href: '/my-bookings', createdAt: first.createdAt!, read: false, userId: buyer.id,
    };
    const saved = [
      { ...base, id: 'body-reference', message: `Страву заброньовано.\nНомер заявки: ${bookingReference(second)}` },
      { ...base, id: 'conflicting-reference', reference: bookingReference(second), message: `Заявка ${bookingReference(first)}` },
    ];
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(saved));
    const [matched, conflicting] = articles(renderPage(buyer));
    expect(matched).toContain(`href="${bookingDetailsLink(second.id, false)}">Перейти до заявки`);
    expect(matched).toContain(`Заявка ${bookingReference(second)}`);
    expect(conflicting).toContain('href="/my-bookings">Усі бронювання');
    expect(JSON.parse(localStorage.getItem(NOTIFICATIONS_KEY)!)).toEqual(saved);
  });

  it('відновлює старе створення й скасування за точною подією, часом та ID страви', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook' };
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const createdAt = '2026-11-25T05:48:31.123Z';
    const cancelledAt = '2026-11-25T05:49:31.123Z';
    localStorage.setItem(BOOKINGS_STORAGE_KEY, JSON.stringify([
      { ...first, createdAt, status: 'cancelled', cancelledAt },
      { ...second, createdAt: '2026-11-25T05:48:31.124Z' },
    ]));
    const createdMessage = `Страву «${dish.title}» заброньовано.`;
    const base = {
      title: 'Бронювання створено', href: '/my-bookings', createdAt, read: false, userId: buyer.id,
      dishId: dish.id, message: createdMessage,
    };
    const saved = [
      { ...base, id: 'exact-create' },
      { ...base, id: 'seller-create', userId: cook.id, title: 'Нове бронювання', href: '/orders',
        message: `Для «${dish.title}» заброньовано 1 порц.` },
      { ...base, id: 'exact-cancel', userId: cook.id, title: 'Бронювання скасовано', href: '/orders', createdAt: cancelledAt,
        message: `Замовлення «${dish.title}» скасовано.` },
      { ...base, id: 'nearest-is-irrelevant', createdAt: '2026-11-25T05:48:31.125Z' },
      { ...base, id: 'title-only', dishId: undefined },
    ];
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify(saved));
    const buyerCards = articles(renderPage(buyer));
    expect(buyerCards.filter(card => card.includes('Перейти до заявки'))).toEqual([
      expect.stringContaining(bookingDetailsLink(first.id, false)),
    ]);
    expect(buyerCards.filter(card => card.includes('Усі бронювання'))).toHaveLength(2);
    const sellerCards = articles(renderPage(cook));
    expect(sellerCards).toHaveLength(2);
    for (const card of sellerCards) expect(card).toContain(`href="${bookingDetailsLink(first.id, true)}">Перейти до заявки`);
    expect(JSON.parse(localStorage.getItem(NOTIFICATIONS_KEY)!)).toEqual(JSON.parse(JSON.stringify(saved)));
  });

  it('не вгадує заявку за спільним часом і не відкриває заявку іншого покупця', () => {
    const dish = dishService.getCatalogDishes()[0];
    const otherBuyer = { ...buyer, id: 'other-buyer' };
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const foreign = { ...first, id: 'foreign-booking', userId: otherBuyer.id };
    const createdAt = '2026-11-25T05:48:31.123Z';
    localStorage.setItem(BOOKINGS_STORAGE_KEY, JSON.stringify([{ ...first, createdAt }, { ...second, createdAt }, foreign]));
    const base = {
      title: 'Бронювання створено', href: '/my-bookings', read: false, userId: buyer.id, createdAt,
      dishId: dish.id, message: `Страву «${dish.title}» заброньовано.`,
    };
    localStorage.setItem(NOTIFICATIONS_KEY, JSON.stringify([
      { ...base, id: 'same-event-time' },
      { ...base, id: 'foreign-booking-id', bookingId: foreign.id, href: bookingDetailsLink(foreign.id, false) },
    ]));
    const cards = articles(renderPage(buyer));
    expect(cards).toHaveLength(2);
    for (const card of cards) {
      expect(card).toContain('href="/my-bookings">Усі бронювання');
      expect(card).not.toContain('Перейти до заявки');
    }
  });
});
