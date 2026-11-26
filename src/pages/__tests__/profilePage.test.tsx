import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { Route, Routes } from 'react-router-dom';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AuthProvider } from '../../context/AuthContext';
import { authService } from '../../services/authService';
import { dishService } from '../../services/dishService';
import type { User, UserRole } from '../../types/user';
import { DishFormPage } from '../DishFormPage';
import { DishDetailsPage } from '../DishDetailsPage';
import { ProfilePage } from '../ProfilePage';

const account: User = {
  id: 'profile-user', name: 'Олена Коваль', email: 'profile@example.test', role: 'buyer', district: 'Старий район',
  profileLocation: { latitude: 50.003, longitude: 36.239, source: 'manual', address: 'Сумська вулиця, 45, Харків' },
};

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
  });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function render(user: User | null, path = '/profile') {
  vi.spyOn(authService, 'getCurrentUser').mockReturnValue(user);
  return renderToStaticMarkup(<StaticRouter location={path}><AuthProvider>
    {path === '/profile' ? <ProfilePage/> : <DishFormPage/>}
  </AuthProvider></StaticRouter>);
}

describe('сторінка профілю', () => {
  it.each<[UserRole, string]>([
    ['buyer', 'Активні бронювання'],
    ['cook', 'Ще немає оцінок'],
    ['moderator', 'Усього перевірено'],
  ])('показує статистику й одну плашку про приватність для ролі %s', (role, metric) => {
    const html = render({ ...account, role });
    expect(html).toContain('Особиста інформація');
    expect(html).toContain(metric);
    expect(html).toContain('вул. Сумська, 45, Харків');
    expect(html).toContain('Інформацію про себе ще не додано.');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('Старий район');
    expect(html.match(/Особисті дані профілю доступні лише вам\./g)).toHaveLength(1);
    expect(html).toContain('Налаштування');
    expect(html).not.toContain('Швидкі переходи');
    expect(html).not.toContain('<nav');
  });

  it('показує точну адресу лише у власному профілі після входу', () => {
    const html = render(null);
    expect(html).toContain('Увійдіть, щоб переглянути профіль');
    expect(html).not.toContain('Сумська');
    expect(html).not.toContain('Особисті дані профілю доступні лише вам');
  });

  it('публічна сторінка страви показує ім’я продавця та адресу отримання без приватних полів профілю', () => {
    const dish = dishService.getCatalogDishes()[0];
    authService.updateProfile({ ...account, id: dish.ownerId, role: 'cook' }, {
      firstName: 'Марина', lastName: 'Коваль', bio: 'Приватний опис',
      profileLocation: { latitude: 50.003, longitude: 36.239, source: 'manual', address: 'вул. Приватна, 89, Харків' },
    });
    vi.spyOn(authService, 'getCurrentUser').mockReturnValue({ ...account, id: 'viewer', email: 'viewer@example.test' });
    const html = renderToStaticMarkup(<StaticRouter location={`/dishes/${dish.id}`}><AuthProvider><Routes>
      <Route path="/dishes/:id" element={<DishDetailsPage/>}/>
    </Routes></AuthProvider></StaticRouter>);
    expect(html).toContain('Марина Коваль');
    expect(html).toContain(dish.title);
    expect(html).not.toMatch(/Приватна|Приватний опис|profile@example\.test/);
  });

  it('пропонує адресу профілю як початкову точку нового оголошення для підтвердження', () => {
    const html = render({ ...account, role: 'cook' }, '/my-dishes/new');
    expect(html).toContain('value="вул. Сумська, 45, Харків"');
    expect(html).toContain('Потрібно підтвердити місцезнаходження');
    expect(html).toContain('Запропоновано адресу з профілю');
    expect(html).not.toContain('Місцезнаходження підтверджено');
  });
});
