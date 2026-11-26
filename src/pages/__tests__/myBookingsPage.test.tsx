import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../context/AuthContext';
import { authService } from '../../services/authService';
import { bookingService } from '../../services/bookingService';
import type { Booking, BookingStatus } from '../../types/booking';
import { MyBookingsPage } from '../MyBookingsPage';

const buyerId = 'buyer-bookings-history';
const sellerId = 'seller-bookings-history';
const storageKey = 'food_sharing_bookings_v1';
const createdAt = new Date(2025, 1, 3, 8, 5).toISOString();
const pickupAt = new Date(2025, 1, 3, 10, 20).toISOString();
const receivedAt = new Date(2025, 1, 3, 10, 27).toISOString();

const booking: Booking = {
  id: 'history-123', reference: 'FS-HISTORY123', status: 'active', userId: buyerId, sellerId,
  dishId: 'dish-1', dishTitle: 'Оладки', dishImageUrl: '/dish.jpg', sellerName: 'Кухар', location: 'Харків',
  portions: 1, unitPrice: 30, isFree: false, totalPrice: 30, createdAt, pickupAt,
};

describe('дати на сторінці моїх бронювань', () => {
  let storedBookings: string;
  const setItem = vi.fn();

  beforeEach(() => {
    storedBookings = '[]';
    setItem.mockClear();
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === storageKey ? storedBookings : null, setItem });
    vi.spyOn(authService, 'getCurrentUser').mockReturnValue({
      id: buyerId, role: 'buyer', name: 'Покупець', email: 'buyer@example.test', district: 'Центр',
    });
  });
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const renderHistory = (...bookings: Booking[]) => {
    storedBookings = JSON.stringify(bookings);
    return renderToStaticMarkup(<StaticRouter location="/my-bookings"><AuthProvider><MyBookingsPage/></AuthProvider></StaticRouter>);
  };

  it.each<[BookingStatus, Partial<Booking>, string, string, string, string]>([
    ['active', {}, 'Очікує отримання', 'Отримання', pickupAt, '03.02.2025, 10:20'],
    ['cancelled', { cancelledAt: receivedAt }, 'Скасоване', 'Було заплановано', pickupAt, '03.02.2025, 10:20'],
    ['received', { receivedAt }, 'Отримане', 'Отримано', receivedAt, '03.02.2025, 10:27'],
    ['received', {}, 'Отримане', 'Заплановане отримання', pickupAt, '03.02.2025, 10:20'],
    ['received', { receivedAt: 'некоректна дата' }, 'Отримане', 'Заплановане отримання', pickupAt, '03.02.2025, 10:20'],
  ])('показує час створення й відповідний час отримання для статусу %s (%#)', (status, fields, statusLabel, dateLabel, iso, date) => {
    const html = renderHistory({ ...booking, ...fields, status });
    expect(html).toContain('Номер заявки: FS-HISTORY123');
    expect(html).toContain(`>${statusLabel}<`);
    expect(html).toContain(`Створено: <time dateTime="${createdAt}">03.02.2025, 08:05</time>`);
    expect(html).toContain(`${dateLabel}: <time dateTime="${iso}">${date}</time>`);
  });

  it.each([undefined, null, 'некоректна дата', '2025-02-03'])('залишає стару заявку з невідомим часом створення (%s)', legacyDate => {
    const legacy = { ...booking, id: 'history-legacy', createdAt: legacyDate, status: 'cancelled' as const, cancelledAt: receivedAt };
    const html = renderHistory(legacy);
    expect(html).toContain('Дата створення невідома');
    expect(html).not.toContain('Створено:');
    expect(html).toContain(`Було заплановано: <time dateTime="${pickupAt}">03.02.2025, 10:20</time>`);
    expect(html).not.toContain('03.02.2025, 10:27');
    expect(setItem).not.toHaveBeenCalled();
  });

  it('зберігає стару заявку без жодної дати та впорядковує заявки з відомим часом першими', () => {
    const legacy = { ...booking, id: 'history-legacy', createdAt: undefined, pickupAt: undefined };
    const html = renderHistory(legacy, booking);
    expect(html).toContain('Отримання: час невідомий');
    expect(bookingService.getByUserId(buyerId).map(item => item.id)).toEqual([booking.id, legacy.id]);
    expect(bookingService.getAllBySellerId(sellerId).map(item => item.id)).toEqual([booking.id, legacy.id]);
    expect(setItem).not.toHaveBeenCalled();
  });
});
