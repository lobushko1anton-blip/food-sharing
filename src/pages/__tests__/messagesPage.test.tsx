import { renderToStaticMarkup } from 'react-dom/server';
import { Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../context/AuthContext';
import { authService } from '../../services/authService';
import { bookingReference, bookingService } from '../../services/bookingService';
import { dishService } from '../../services/dishService';
import { messageService } from '../../services/messageService';
import type { User } from '../../types/user';
import { bookingDetailsLink, messageLink } from '../../utils/messageLinks';
import { DishDetailsPage } from '../DishDetailsPage';
import { MessagesPage } from '../MessagesPage';
import { MyBookingsPage } from '../MyBookingsPage';
import { OrdersPage } from '../OrdersPage';

const buyer: User = { id: 'booking-chat-buyer', role: 'buyer', email: 'buyer@example.test', name: 'Покупець', district: 'Центр' };

function renderPath(path: string, user = buyer) {
  vi.spyOn(authService, 'getCurrentUser').mockReturnValue(user);
  return renderToStaticMarkup(<StaticRouter location={path}><AuthProvider><Routes>
    <Route path="/messages" element={<MessagesPage/>}/>
    <Route path="/my-bookings" element={<MyBookingsPage/>}/>
    <Route path="/orders" element={<OrdersPage/>}/>
    <Route path="/dishes/:id" element={<DishDetailsPage/>}/>
  </Routes></AuthProvider></StaticRouter>);
}

const messageLog = (html: string) => html.split('role="log"')[1]?.split('<form')[0] ?? '';
const dialogLink = (html: string, link: string) => html.match(/<a\b[^>]*>/g)?.find(tag => tag.includes(`href="${link}"`));

describe('діалоги та переходи до заявок', () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => stored.get(key) ?? null,
      setItem: (key: string, value: string) => stored.set(key, value),
    });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  it('перемикає дві заявки однієї страви й загальний діалог окремо', () => {
    const dish = dishService.getCatalogDishes()[0];
    const general = { dishId: dish.id, peerId: dish.ownerId };
    messageService.send(buyer, dish.id, dish.ownerId, dish.seller.name, 'Загальне запитання');
    const first = bookingService.createBooking(buyer, dish.id, 1, { comment: 'Коментар першої заявки' }).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 2, {
      pickupAt: new Date(Date.now() + 600_000).toISOString(), comment: 'Коментар другої заявки',
    }).booking!;
    const secondChat = renderPath(messageLink({ bookingId: second.id }));
    expect(secondChat).toContain(`Заявка ${bookingReference(second)}`);
    expect(secondChat).toContain('2 порц. · Очікує отримання');
    expect(secondChat).toContain(`Заплановане отримання: <time dateTime="${second.pickupAt}">`);
    expect(secondChat).toContain(`href="${messageLink({ bookingId: first.id })}"`);
    expect(messageLog(secondChat)).toContain('Коментар другої заявки');
    expect(messageLog(secondChat)).not.toContain('Коментар першої заявки');
    expect(messageLog(secondChat)).not.toContain('Загальне запитання');

    const firstLog = messageLog(renderPath(messageLink({ bookingId: first.id })));
    expect(firstLog).toContain('Коментар першої заявки');
    expect(firstLog).not.toContain('Коментар другої заявки');
    const generalLog = messageLog(renderPath(messageLink(general)));
    expect(generalLog).toContain('Загальне запитання');
    expect(generalLog).not.toContain('Коментар першої заявки');
    expect(renderPath(`/dishes/${dish.id}`)).toContain(`href="${messageLink(general).replace('&', '&amp;')}"`);
  });

  it('відкриває саме вибрану заявку в історії покупця та замовленнях кухаря', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook', name: dish.seller.name };
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const chat = messageLink({ bookingId: second.id });
    for (const user of [buyer, cook]) {
      const details = bookingDetailsLink(second.id, user.role === 'cook');
      const html = renderPath(details, user);
      expect(renderPath(chat, user)).toContain(`href="${details}">Заявка ${bookingReference(second)}`);
      expect(html).toContain(`Номер заявки: ${bookingReference(second)}`);
      expect(html).toContain('scroll-mt-24 ring-2 ring-brand-500');
      expect(html).not.toContain(bookingReference(first));
      expect(html).toContain(`href="${chat}"`);
    }
  });

  it('показує скасований статус та історію лише учасникам заявки', () => {
    const dish = dishService.getCatalogDishes()[0];
    const booking = bookingService.createBooking(buyer, dish.id, 1, { comment: 'Розмова перед скасуванням' }).booking!;
    bookingService.cancelBooking(buyer.id, booking.id);
    const chat = messageLink({ bookingId: booking.id });
    const html = renderPath(chat);
    expect(html).toContain('1 порц. · Скасоване');
    expect(messageLog(html)).toContain('Розмова перед скасуванням');
    const stranger = { ...buyer, id: 'different-buyer' };
    expect(renderPath(chat, stranger)).toContain('Діалог цієї заявки недоступний');
    expect(renderPath(bookingDetailsLink(booking.id, false), stranger)).toContain('Заявку не знайдено');
  });

  it('показує фото страви й вирівнює репліки за ролями для обох учасників', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook', name: dish.seller.name };
    const booking = bookingService.createBooking(buyer, dish.id, 1, { comment: 'Репліка покупця' }).booking!;
    messageService.sendForBooking(cook, booking.id, 'Репліка продавця');
    const chat = messageLink({ bookingId: booking.id });
    for (const user of [buyer, cook]) {
      const html = renderPath(chat, user);
      expect(html).toMatch(new RegExp(`<header[^>]*>[\\s\\S]*?<img[^>]*alt="${dish.title}"`));
      const log = messageLog(html);
      expect(log).toMatch(/self-end[^>]*><p[^>]*>Репліка покупця/);
      expect(log).toMatch(/self-start[^>]*><p[^>]*>Репліка продавця/);
    }
  });

  it('розгортає групу потрібного продавця за посиланням на заявку', () => {
    const dishes = dishService.getCatalogDishes();
    const [dish] = dishes;
    const otherDish = dishes.find(item => item.ownerId !== dish.ownerId)!;
    messageService.send(buyer, dish.id, dish.ownerId, dish.seller.name, 'Запитання про страву');
    const booking = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const other = bookingService.createBooking(buyer, otherDish.id, 1).booking!;
    const link = messageLink({ bookingId: booking.id });
    const html = renderPath(link);
    expect(html).toContain('aria-expanded="true"');
    expect(html).toContain('aria-expanded="false"');
    expect(html).toContain('Загальні питання');
    expect(html.split('</aside>')[0]).toContain('loading="lazy"');
    expect(dialogLink(html, link)).toContain('aria-current="page"');
    expect(html).not.toContain(`href="${messageLink({ bookingId: other.id })}"`);
  });

  it('групує різних покупців з однаковим ім’ям у кабінеті кухаря', () => {
    const dish = dishService.getCatalogDishes()[0];
    const cook: User = { ...buyer, id: dish.ownerId, role: 'cook', name: dish.seller.name };
    const otherBuyer = { ...buyer, id: 'another-buyer-with-same-name' };
    const first = bookingService.createBooking(buyer, dish.id, 1).booking!;
    const second = bookingService.createBooking(otherBuyer, dish.id, 1).booking!;
    const chat = renderPath(messageLink({ bookingId: first.id }), cook);
    expect(chat.match(/<button[^>]*aria-expanded=/g)).toHaveLength(2);
    expect(dialogLink(chat, messageLink({ bookingId: first.id }))).toContain('aria-current="page"');
    expect(chat).not.toContain(`href="${messageLink({ bookingId: second.id })}"`);
  });
});
