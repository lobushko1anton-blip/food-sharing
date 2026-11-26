import type { Filters } from '../components/catalog/DishFilters';
import type { PostalAddress } from '../types/address';
import { isPostalAddress } from './address';
import { isGeoPoint, type GeoPoint, type RadiusKm } from './dishGeo';
import type { DishSortMode } from './dishSorting';
import { MAX_MAP_ZOOM, MIN_MAP_ZOOM, type MapCenter } from './mapProjection';

export type LocationFix = GeoPoint & {
  // Відсутнє поле означає, що пошук адреси ще не завершився.
  address?: PostalAddress | string | null;
  source: 'gps' | 'manual';
  accuracy?: number;
};

export type Camera = { center: MapCenter; zoom: number };
// Початкова камера без визначеного місцезнаходження користувача.
export const defaultMapCamera: Camera = { center: [50.005, 36.228], zoom: 12 };
export type MapSession = {
  userLocation: LocationFix | null;
  camera: Camera;
  filters: Filters;
  radius: RadiusKm;
  sortOverride: DishSortMode | null;
};
type StoredMapSession = Omit<MapSession, 'filters'> & {
  filters: Omit<Filters, 'allergens'> & { allergens?: unknown; allergen?: unknown };
};

const storageKey = 'food_sharing_map_session_v1';

function accountSessionKey(userId?: string): string {
  return userId ? `${storageKey}:${encodeURIComponent(userId)}` : storageKey;
}

export function readMapSession(userId?: string): MapSession | null {
  try {
    const saved = JSON.parse(sessionStorage.getItem(accountSessionKey(userId)) ?? 'null') as StoredMapSession | null;
    if (!saved) return null;
    const { userLocation, camera, filters, radius, sortOverride } = saved;
    if (userLocation !== null && (!isGeoPoint(userLocation) ||
      (userLocation.source !== 'gps' && userLocation.source !== 'manual') ||
      (userLocation.address != null && typeof userLocation.address !== 'string' && !isPostalAddress(userLocation.address)) ||
      (userLocation.accuracy !== undefined && !Number.isFinite(userLocation.accuracy)))) return null;
    if (!Array.isArray(camera?.center) || camera.center.length !== 2 ||
      !isGeoPoint({ latitude: camera.center[0], longitude: camera.center[1] }) ||
      !Number.isFinite(camera.zoom) || camera.zoom < MIN_MAP_ZOOM || camera.zoom > MAX_MAP_ZOOM) return null;
    if (!filters || [filters.query, filters.district, filters.category, filters.expiry]
      .some(value => typeof value !== 'string')) return null;
    if (![null, 1, 3, 5, 10].includes(radius) ||
      ![null, 'nearest', 'newest', 'price-asc', 'price-desc'].includes(sortOverride)) return null;
    const { query, district, category, expiry, allergen } = filters;
    const allergens = Array.isArray(filters.allergens) && filters.allergens.every(value => typeof value === 'string')
      ? [...new Set(filters.allergens.map(value => value.trim()).filter(Boolean))]
      : typeof allergen === 'string' && allergen.trim() ? [allergen.trim()] : [];
    return { ...saved, filters: { query, district, category, expiry, allergens } };
  } catch {
    return null;
  }
}

export function saveMapSession(state: MapSession, userId?: string): void {
  try {
    sessionStorage.setItem(accountSessionKey(userId), JSON.stringify(state));
  } catch {
    // Мапа залишається доступною, коли браузер вимикає сховище вкладки.
  }
}
