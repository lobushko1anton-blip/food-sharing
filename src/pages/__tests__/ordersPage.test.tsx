import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { filterBookings } from '../../components/bookings/BookingStatusFilters';
import { AuthProvider } from '../../context/AuthContext';
import { authService } from '../../services/authService';
import type { Booking } from '../../types/booking';
import { OrdersPage } from '../OrdersPage';

const sellerId = 'orders-cook';
const createdAt = new Date(2025, 1, 3, 8, 5).toISOString();
const pickupAt = new Date(2025, 1, 3, 10, 20).toISOString();
const receivedAt = new Date(2025, 1, 3, 10, 30).toISOString();
const active: Booking = {
  id: 'order-one', reference: 'FS-ORDERONE', sellerId, userId: 'buyer-1', buyerName: 'Марія',
  dishId: 'dish-1', dishTitle: 'Оладки', dishImageUrl: '/dish.jpg', sellerName: 'Кухар', location: 'Харків',
  portions: 2, unitPrice: 30, isFree: false, totalPrice: 60, createdAt, pickupAt, status: 'active',
};
const cancelled: Booking = {
  ...active, id: 'order-two', reference: 'FS-ORDERTWO', userId: 'buyer-2', buyerName: 'Андрій',
  portions: 1, unitPrice: 0, totalPrice: 0, isFree: true, status: 'cancelled',
};
const received: Booking = { ...active, id: 'order-three', reference: 'FS-ORDERTHREE', status: 'received', receivedAt };
const legacy: Booking = {
  ...cancelled, id: 'order-legacy', reference: 'FS-ORDERLEGACY', buyerName: undefined, createdAt: null, pickupAt: undefined,
};
const foreign: Booking = { ...active, id: 'order-foreign', reference: 'FS-ORDERFOREIGN', sellerId: 'another-cook' };

describe('замовлення продавця', () => {
  const setItem = vi.fn();
  const renderOrders = (search = '') => renderToStaticMarkup(
    <StaticRouter location={`/orders${search}`}><AuthProvider><OrdersPage/></AuthProvider></StaticRouter>,
  );

  beforeEach(() => {
    setItem.mockClear();
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => key === 'food_sharing_bookings_v1'
        ? JSON.stringify([active, cancelled, received, legacy, foreign]) : null,
      setItem,
    });
    vi.spyOn(authService, 'getCurrentUser').mockReturnValue({
      id: sellerId, role: 'cook', name: 'Кухар', email: 'cook@example.test', district: 'Центр',
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('показує окремі заявки на ту саму страву, дані покупців і підрахунки статусів', () => {
    const html = renderOrders();
    for (const value of ['FS-ORDERONE', 'FS-ORDERTWO', 'Покупець: Марія', 'Покупець: Андрій', '60 грн', 'Безкоштовно',
      '2 порції', '1 порція', 'Усі (4)', 'Активні (1)', 'Передані (1)', 'Скасовані (2)']) expect(html).toContain(value);
    expect(html).toContain('src="/dish.jpg"');
    expect(html).toContain('href="/orders?bookingId=order-two"');
    expect(html.match(/Підтвердити видачу/g)).toHaveLength(1);
    expect(html).not.toContain('FS-ORDERFOREIGN');
  });

  it('відкриває точну скасовану заявку й діалог за її ID', () => {
    const html = renderOrders('?bookingId=order-two');
    expect(html).toContain('aria-label="Заявка FS-ORDERTWO"');
    expect(html).toContain('ring-2 ring-brand-500');
    expect(html).toContain('href="/messages?bookingId=order-two"');
    expect(html).toContain('Створено: <time dateTime="' + createdAt + '">03.02.2025, 08:05</time>');
    expect(html).toContain('Було заплановано: <time dateTime="' + pickupAt + '">03.02.2025, 10:20</time>');
    expect(html).not.toContain('FS-ORDERONE');
    expect(html).not.toContain('Підтвердити видачу');
  });

  it('показує заплановане отримання й після підтвердження видачі', () => {
    const html = renderOrders('?bookingId=order-three');
    expect(html).toContain('Передано');
    expect(html).toContain(`Заплановане отримання: <time dateTime="${pickupAt}">`);
    expect(html).not.toContain(receivedAt);
  });

  it('показує доступні дані старої заявки без запису в сховище', () => {
    const html = renderOrders('?bookingId=order-legacy');
    expect(html).toContain('Дата створення невідома');
    expect(html).toContain('Час отримання невідомий');
    expect(html).not.toContain('Було заплановано');
    expect(setItem).not.toHaveBeenCalled();
  });

  it.each(['missing', 'order-foreign'])('пояснює, що заявка %s недоступна', id => {
    const html = renderOrders(`?bookingId=${id}`);
    expect(html).toContain('Заявку не знайдено');
    expect(html).not.toContain('<article');
  });

  it('застосовує фільтри статусу та враховує пряме посилання незалежно від фільтра', () => {
    const bookings = [active, cancelled, received, legacy];
    expect(filterBookings(bookings, 'all', null)).toEqual(bookings);
    expect(filterBookings(bookings, 'active', null)).toEqual([active]);
    expect(filterBookings(bookings, 'received', null)).toEqual([received]);
    expect(filterBookings(bookings, 'cancelled', null)).toEqual([cancelled, legacy]);
    expect(filterBookings(bookings, 'active', cancelled.id)).toEqual([cancelled]);
  });
});
