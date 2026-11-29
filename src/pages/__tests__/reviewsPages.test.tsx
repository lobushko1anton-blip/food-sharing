import { renderToStaticMarkup } from 'react-dom/server';
import { Route, Routes } from 'react-router-dom';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ReviewForm } from '../../components/reviews/ReviewForm';
import { AuthProvider } from '../../context/AuthContext';
import { MOCK_DISHES } from '../../data/mockDishes';
import { authService } from '../../services/authService';
import { DISHES_STORAGE_KEY } from '../../services/dishService';
import { REVIEWS_KEY, type Review } from '../../services/reviewService';
import type { User } from '../../types/user';
import { DishDetailsPage } from '../DishDetailsPage';
import { ProfilePage } from '../ProfilePage';

const buyer: User = { id: 'reviews-buyer', name: 'Назва покупця', email: 'buyer@example.test', role: 'buyer', district: '' };
const cook: User = { ...buyer, id: 'reviews-cook', role: 'cook' };
const base = { ...MOCK_DISHES[0], title: 'Однакова назва', ownerId: cook.id };
const first = { ...base, id: 'one' };
const second = { ...base, id: 'two' };
const empty = { ...base, id: 'empty' };
const foreign = { ...base, id: 'foreign', ownerId: 'other-cook' };
const review = (index: number, fields: Partial<Review> = {}): Review => ({
  id: `review-${index}`, dishId: first.id, bookingId: `booking-${index}`, buyerId: buyer.id, buyerName: buyer.name,
  quality: 5, freshness: 5, text: `Review number ${index}.`, createdAt: new Date(2026, 10, 25, 15, index).toISOString(),
  ...fields,
});
const render = (path: string, user = buyer) => {
  vi.spyOn(authService, 'getCurrentUser').mockReturnValue(user);
  return renderToStaticMarkup(<StaticRouter location={path}><AuthProvider><Routes>
    <Route path="/profile" element={<ProfilePage/>}/>
    <Route path="/dishes/:id" element={<DishDetailsPage/>}/>
  </Routes></AuthProvider></StaticRouter>);
};
const setReviews = (reviews: Review[]) => localStorage.setItem(REVIEWS_KEY, JSON.stringify(reviews));
const cards = (html: string) => html.match(/<article\b[\s\S]*?<\/article>/g) ?? [];

beforeEach(() => {
  const store = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => store.get(key) ?? null,
    setItem: (key: string, value: string) => { store.set(key, value); },
  });
  localStorage.setItem(DISHES_STORAGE_KEY, JSON.stringify([first, second, empty, foreign]));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('відгуки у профілі й деталях страви', () => {
  it('зберігає поля локальної форми й початкові оцінки', () => {
    const html = renderToStaticMarkup(<StaticRouter location="/review/one">
      <ReviewForm dishTitle={first.title} error="" onSubmit={vi.fn()} />
    </StaticRouter>);
    expect(html).toContain('← Мої бронювання');
    expect(html).toContain('Опублікувати відгук');
    expect(html).toMatch(/maxlength="1000"/i);
    expect(html).toContain('aria-label="Якість страви: 5 з 5" aria-pressed="true"');
    expect(html).toContain('aria-label="Свіжість страви: 5 з 5" aria-pressed="true"');
    expect(html).not.toContain('disabled=""');
  });

  it.each([0, 1, 6, 7, 120])('показує до шести відгуків із %i, зберігаючи загальну кількість', count => {
    const list = Array.from({ length: count }, (_, index) => review(index));
    setReviews(list);
    const detail = render('/dishes/one');
    const profile = render('/profile');
    expect(cards(detail)).toHaveLength(Math.min(count, 6));
    expect(cards(profile)).toHaveLength(Math.min(count, 6));
    expect(detail).toContain(`Відгуки покупців (${count})`);
    expect(detail.includes(`Показати всі відгуки (${count})`)).toBe(count > 6);
    expect(profile.includes('Показати всі відгуки')).toBe(count > 6);
    if (!count) expect(detail).toContain('Ще немає відгуків про цю страву.');
    else expect(cards(detail)[0]).toContain(`Review number ${count - 1}.`);
    expect(localStorage.getItem(REVIEWS_KEY)).toBe(JSON.stringify(list));
  });

  it('показує дату, стан без дати, довгий текст і точне посилання з профілю', () => {
    const text = 'Довгий текст\n' + 'Ї'.repeat(780);
    const dated = review(30, { text });
    const legacy = review(0, { createdAt: undefined, dishId: second.id });
    setReviews([legacy, dated]);
    const [newCard, oldCard] = cards(render('/profile'));
    expect(newCard).toContain(`dateTime="${dated.createdAt}">25.11.2026, 15:30</time>`);
    expect(newCard).toContain('line-clamp-4');
    expect(newCard).toContain('[overflow-wrap:anywhere]');
    expect(newCard).toContain(text);
    expect(newCard).toContain('href="/dishes/one#reviews"');
    expect(oldCard).toContain('Дата відгуку невідома');
    expect(oldCard).toContain('href="/dishes/two#reviews"');
  });

  it('показує лише відгуки відповідної ролі та зберігає рейтинг продавця на страві без відгуків', () => {
    setReviews([
      review(1, { text: 'Перший відгук покупця' }),
      review(2, { text: 'Інший покупець', buyerId: 'another-buyer', dishId: second.id, quality: 3, freshness: 3 }),
      review(3, { text: 'Інший продавець', dishId: foreign.id, quality: 1, freshness: 1 }),
    ]);
    const buyerCards = cards(render('/profile')).join('');
    const cookProfile = render('/profile', cook);
    const sellerCards = cards(cookProfile).join('');
    expect(buyerCards).toContain('Перший відгук покупця');
    expect(buyerCards).toContain('Інший продавець');
    expect(buyerCards).not.toContain('Інший покупець');
    expect(sellerCards).toContain('Інший покупець');
    expect(sellerCards).not.toContain('Інший продавець');
    expect(cookProfile).toContain('★ 4,0 · 2 відгуки');
    const one = render('/dishes/one');
    expect(one).toContain('★ 4,0 · 2 відгуки');
    expect(one).toContain('Рейтинг страви: ★ 5,0 · 1 відгук');
    const noReviews = render('/dishes/empty');
    expect(noReviews).toContain('★ 4,0 · 2 відгуки');
    expect(noReviews).toContain('Ще немає відгуків про цю страву.');
    expect(noReviews).not.toContain('Рейтинг страви');
    const anotherSeller = render('/dishes/foreign');
    expect(anotherSeller).toContain('★ 1,0 · 1 відгук');
    expect(anotherSeller).not.toContain('★ 4,0');
  });
});
