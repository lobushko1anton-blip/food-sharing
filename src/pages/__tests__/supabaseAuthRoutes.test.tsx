import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { App, AppRoutes } from '../../App';
import { useAuth } from '../../context/AuthContext';
import { ThemeProvider } from '../../context/ThemeContext';
import type { User, UserRole } from '../../types/user';
import { loginDestination } from '../../utils/authNavigation';

vi.mock('../../context/AuthContext', async importOriginal => ({
  ...await importOriginal<typeof import('../../context/AuthContext')>(),
  useAuth: vi.fn(),
}));

const account: User = {
  id: '00000000-0000-4000-8000-000000000001', name: 'Серверний профіль',
  email: 'server@example.test', role: 'buyer', district: '', bio: 'Текст сесії',
};
const actions = { mode: 'supabase', login: vi.fn(), logout: vi.fn(), register: vi.fn(), updateProfile: vi.fn(), retrySession: vi.fn(), logoutError: null } as const;
const getItem = vi.fn((key: string) => key === 'food_sharing_supabase_theme' ? JSON.stringify('light') : '[{"id":"legacy-private-row"}]');
const setItem = vi.fn();
const getMapSession = vi.fn();
const setMapSession = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubGlobal('localStorage', { getItem, setItem });
  vi.stubGlobal('sessionStorage', { getItem: getMapSession, setItem: setMapSession });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function render(path: string, auth: ReturnType<typeof useAuth>) {
  vi.mocked(useAuth).mockReturnValue(auth);
  return renderToStaticMarkup(<ThemeProvider mode="supabase"><StaticRouter location={path}><AppRoutes mode="supabase" /></StaticRouter></ThemeProvider>);
}

it('waits for restoration on a direct protected URL and does not display a cached account', () => {
  const html = render('/orders?bookingId=legacy-order', { ...actions, status: 'loading', user: null });
  expect(html).toContain('Перевіряємо сесію');
  expect(html).not.toMatch(/Розділ ще не підключено|legacy-private-row|href="\/login"/);
});

it('keeps a role or profile error out of the protected content', () => {
  const html = render('/profile', { ...actions, status: 'error', user: null, message: 'Не вдалося підтвердити роль' });
  expect(html).toContain('Повторити перевірку сесії');
  expect(html).not.toContain('Моє місцезнаходження');
});

it.each<[UserRole, string, string]>([
  ['buyer', '/my-bookings', '/moderation'],
  ['cook', '/orders', '/dishes/known-id/book'],
  ['moderator', '/moderation/known-id', '/orders'],
])('applies the verified role %s to direct URLs', (role, allowed, denied) => {
  const auth = { ...actions, status: 'authenticated', user: { ...account, role } } as const;
  expect(render(allowed, auth)).toContain(role === 'buyer' ? 'Завантажуємо бронювання…'
    : role === 'cook' ? 'Завантажуємо замовлення…' : 'Завантажуємо модерацію…');
  expect(render(denied, auth)).toContain('Доступ обмежено');
});

it.each(['buyer', 'cook', 'moderator'] as const)('links only connected server sections for %s', role => {
  const auth = { ...actions, status: 'authenticated', user: { ...account, role } } as const;
  const html = render('/', auth);
  expect(html).toContain('Каталог страв');
  expect(html).toContain('href="/map"');
  expect(html).toContain('href="/profile"');
  expect(html.includes('Мої оголошення')).toBe(role === 'cook');
  expect(html.includes('href="/my-bookings"')).toBe(role === 'buyer');
  expect(html.includes('href="/orders"')).toBe(role === 'cook');
  expect(html.includes('href="/moderation"')).toBe(role === 'moderator');
  expect(html).toContain('href="/messages"');
  expect(html).not.toMatch(/href="\/notifications"/);
  if (role !== 'cook') {
    for (const route of ['/my-dishes', '/my-dishes/new', '/my-dishes/known-id/edit']) {
      expect(render(route, auth)).toContain('Доступ обмежено');
    }
  }
});

it('isolates all server routes from local subject data and map session state', () => {
  const auth = { ...actions, status: 'authenticated', user: account } as const;
  for (const path of ['/', '/map', '/dishes/test', '/dishes/test/book', '/my-bookings', '/messages?peer=old',
    '/notifications', '/review/test', '/orders', '/moderation/test', '/my-dishes/new']) {
    expect(render(path, auth)).not.toMatch(/legacy-private-row|Текст сесії/);
  }
  const html = render('/profile', auth);
  expect(html).toContain(account.email);
  expect(html).toContain(account.bio);
  expect(html).toContain('Редагувати профіль');
  expect(html).toContain('Статистика');
  expect(html).toContain('Завантажуємо статистику');
  expect(html).toContain('Налаштування');
  expect(html).toContain('Картка користувача');
  expect(html).not.toMatch(/Мої страви|legacy-private-row/);
  expect(getItem.mock.calls.every(([key]) => key === 'food_sharing_supabase_theme')).toBe(true);
  expect(setItem).not.toHaveBeenCalled();
  expect(getMapSession).not.toHaveBeenCalled();
  expect(setMapSession).not.toHaveBeenCalled();
});

it.each([
  ['buyer', 'Активні бронювання', 'Мої страви'],
  ['cook', 'Мої страви', 'Залишені відгуки'],
  ['moderator', 'Усього перевірено', 'Останні відгуки'],
] as const)('uses the shared profile layout and the right activity labels for %s', (role, included, excluded) => {
  const html = render('/profile', { ...actions, status: 'authenticated', user: { ...account, role } });
  expect(html).toContain(included);
  expect(html).not.toContain(excluded);
  for (const section of ['Картка користувача', 'Налаштування', 'Статистика', 'Особиста інформація']) {
    expect(html).toContain(section);
  }
  expect(html).not.toMatch(/>0<|legacy-private-row/);
});

it('does not boot either data mode when VITE_DATA_MODE is invalid', () => {
  vi.stubEnv('VITE_DATA_MODE', 'legacy-typo');
  expect(renderToStaticMarkup(<App />)).toContain('Некоректна конфігурація VITE_DATA_MODE');
  expect(getItem).not.toHaveBeenCalled();
});

it('keeps internal destinations and rejects redirects outside the app or back to an auth entry point', () => {
  expect(loginDestination('/orders?bookingId=order-1', '/profile')).toBe('/orders?bookingId=order-1');
  for (const target of ['https://external.test', '//external.test', '/\\external.test', '/test/..//external.test',
    '/foo/../login', '/register/', '/auth/callback?error=expired', 'orders', null, '/\n/orders']) {
    expect(loginDestination(target, '/profile')).toBe('/profile');
  }
  expect(loginDestination('/profile#access_token=value', '/')).toBe('/profile');
});
