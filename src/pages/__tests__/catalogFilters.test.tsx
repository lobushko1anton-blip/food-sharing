import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyFilters, filterDishes } from '../../components/catalog/DishFilters';
import { AuthProvider } from '../../context/AuthContext';
import { MapSessionProvider } from '../../context/MapSessionContext';
import { MOCK_DISHES } from '../../data/mockDishes';
import { authService } from '../../services/authService';
import { DISHES_STORAGE_KEY } from '../../services/dishService';
import type { User } from '../../types/user';
import { filterByRadius } from '../../utils/dishGeo';
import { defaultMapCamera, saveMapSession } from '../../utils/mapSession';
import { CatalogPage } from '../CatalogPage';
import { MapPage } from '../MapPage';

const now = Date.UTC(2026, 0, 1);
const expiresAt = (hours: number) => new Date(now + hours * 3_600_000).toISOString();
const origin: [number, number] = [50, 36];

describe('фільтри каталогу', () => {
  it('поєднує відстань, пошук, категорію, термін і виключення кількох алергенів', () => {
    const base = {
      ...MOCK_DISHES[0], title: 'Сирні оладки', description: '', category: 'Сніданки', allergens: [],
      latitude: origin[0], longitude: origin[1], expiresAt: expiresAt(30),
    };
    const dishes = [
      { ...base, id: 'near' },
      { ...base, id: 'two-km', latitude: 50.018 },
      { ...base, id: 'four-km', latitude: 50.036 },
      { ...base, id: 'eight-km', latitude: 50.072 },
      { ...base, id: 'outside', latitude: 50.12 },
      { ...base, id: 'no-point', latitude: null, longitude: null },
      { ...base, id: 'gluten', allergens: ['ГЛЮТЕН'] },
      { ...base, id: 'milk', allergens: ['Молочні продукти'] },
      { ...base, id: 'other-category', category: 'Десерти' },
      { ...base, id: 'short-expiration', expiresAt: expiresAt(2) },
      { ...base, id: 'other-search-result', title: 'Каша', ingredients: ['Рис'] },
    ];
    const matching = filterDishes(dishes, {
      ...emptyFilters, query: '  СИРНІ   оладки ', category: 'Сніданки', expiry: 'green', allergens: ['Молочні', 'Глютен'],
    }, now);
    expect(filterByRadius(matching, origin, 1).map(dish => dish.id)).toEqual(['near']);
    expect(filterByRadius(matching, origin, 3).map(dish => dish.id)).toEqual(['near', 'two-km']);
    expect(filterByRadius(matching, origin, 5).map(dish => dish.id)).toEqual(['near', 'two-km', 'four-km']);
    expect(filterByRadius(matching, origin, 10).map(dish => dish.id)).toEqual(['near', 'two-km', 'four-km', 'eight-km']);
    expect(filterByRadius(matching, null, 5)).toEqual([]);
    expect(filterByRadius(matching, null, null).map(dish => dish.id))
      .toEqual(['near', 'two-km', 'four-km', 'eight-km', 'outside', 'no-point']);
  });
});

describe('спільне місцезнаходження каталогу та мапи', () => {
  beforeEach(() => {
    const stored = new Map<string, string>();
    vi.stubGlobal('sessionStorage', { getItem: (key: string) => stored.get(key) ?? null, setItem: stored.set.bind(stored) });
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === DISHES_STORAGE_KEY ? JSON.stringify(MOCK_DISHES) : null });
  });
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

  const renderPages = () => renderToStaticMarkup(<StaticRouter location="/">
    <AuthProvider><MapSessionProvider>
      <CatalogPage />
      <MapPage />
    </MapSessionProvider></AuthProvider>
  </StaticRouter>);

  it('показує всі оголошення без точки й пропонує ручний вибір або GPS', () => {
    const html = renderPages();
    expect(html).toContain('4 пропозицій');
    expect(html).toContain('Знайти мене');
    expect(html).toContain('Вказати місце вручну');
    expect(html).toContain('Алергени: Усі');
    expect(html).toContain('Алергени: не зазначено');
    expect(html).not.toContain('Місце: Усі райони');
    expect(html).not.toContain('км від вас');
  });

  it.each(['gps', 'manual'] as const)('і каталог, і мапа використовують точку з сесії (%s)', source => {
    const point = { latitude: 50.0066, longitude: 36.2365, source, address: 'вул. Прикладова, 50, Харків' };
    saveMapSession({ userLocation: point, camera: defaultMapCamera, filters: emptyFilters, radius: null, sortOverride: null });
    const html = renderPages();
    expect(html.match(/вул\. Прикладова, 50, Харків/g)?.length).toBeGreaterThanOrEqual(2);
    expect(html).toContain(source === 'gps' ? '>GPS<' : '>Вибрано вручну<');
    expect(html).toContain('м від вас');
  });

  it('застосовує пріоритет точки цієї сесії та ізолює місцезнаходження облікових записів', () => {
    const profile = { latitude: 50.001, longitude: 36.222, source: 'manual' as const, address: 'вул. Приватна, 6, Харків' };
    const explicit = { ...profile, latitude: 50.006, address: 'вул. Тимчасова, 7, Харків' };
    const guest = { ...profile, latitude: 48, address: 'вул. Гостьова, 8, Харків' };
    const buyer: User = { id: 'account-a', name: 'Олена', email: 'a@example.test', role: 'buyer', district: '', profileLocation: profile };
    const signIn = vi.spyOn(authService, 'getCurrentUser').mockReturnValue(buyer);
    const state = { userLocation: guest, camera: defaultMapCamera, filters: emptyFilters, radius: null, sortOverride: null };
    saveMapSession(state);
    expect(renderPages().match(/вул\. Приватна, 6, Харків/g)?.length).toBeGreaterThanOrEqual(2);
    expect(renderPages()).not.toContain('Гостьова');
    saveMapSession({ ...state, userLocation: explicit }, buyer.id);
    expect(renderPages().match(/вул\. Тимчасова, 7, Харків/g)?.length).toBeGreaterThanOrEqual(2);
    expect(renderPages()).not.toContain('Приватна');
    signIn.mockReturnValue({ ...buyer, id: 'account-b', profileLocation: null });
    expect(renderPages()).not.toMatch(/Приватна|Тимчасова|Гостьова/);
  });
});
