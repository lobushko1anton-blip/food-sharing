import { renderToStaticMarkup } from 'react-dom/server';
import { Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../context/AuthContext';
import { MOCK_DISHES } from '../../data/mockDishes';
import { authService } from '../../services/authService';
import { dishService } from '../../services/dishService';
import { BookingPage } from '../BookingPage';

describe('сторінка бронювання', () => {
  beforeEach(() => {
    vi.spyOn(authService, 'getCurrentUser').mockReturnValue({
      id: 'buyer-booking-page', role: 'buyer', name: 'Покупець', email: 'buyer@example.test', district: 'Центр',
    });
  });
  afterEach(() => vi.restoreAllMocks());

  const renderBooking = (dish: typeof MOCK_DISHES[number]) => {
    vi.spyOn(dishService, 'getById').mockReturnValue(dish);
    return renderToStaticMarkup(<StaticRouter location={`/dishes/${dish.id}/book`}>
      <AuthProvider><Routes><Route path="/dishes/:id/book" element={<BookingPage/>}/></Routes></AuthProvider>
    </StaticRouter>);
  };

  it('відкриває форму без позначки й помилок, навіть коли типовий час пізніший за термін', () => {
    const html = renderBooking({ ...MOCK_DISHES[0], expiresAt: new Date(Date.now() + 60_000).toISOString() });
    const checkbox = html.match(/<input[^>]*id="confirm-ingredients"[^>]*>/)?.[0];
    expect(checkbox).toContain('type="checkbox"');
    expect(checkbox).toContain('required');
    expect(checkbox).not.toContain('checked');
    expect(html).toMatch(/<form[^>]*\bnovalidate=""/i);
    expect(html).not.toContain('aria-invalid="true"');
    expect(html).not.toContain('role="alert"');
  });

  it('показує безкоштовну страву без суми та умов оплати', () => {
    const html = renderBooking(MOCK_DISHES[1]);
    expect(html).toContain('<span>Разом</span><span>Безкоштовно</span>');
    expect(html).not.toContain('0 грн');
    expect(html).not.toContain('Оплата при отриманні');
  });

  it('показує ціну платної страви й оплату при отриманні', () => {
    const html = renderBooking(MOCK_DISHES[0]);
    expect(html).toContain('<span>Разом</span><span>85 грн</span>');
    expect(html).toContain('Оплата при отриманні');
  });
});
