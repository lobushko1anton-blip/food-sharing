import type { Dish } from '../types/dish';
import { geoDistanceKm, type MapCenter } from './mapProjection';

export type GeoPoint = { latitude: number; longitude: number };
export type RadiusKm = 1 | 3 | 5 | 10 | null;

/** Координати в WGS84; null означає відсутність підтвердженого місця. */
export const isGeoPoint = (value: unknown): value is GeoPoint => {
  if (!value || typeof value !== 'object') return false;
  const point = value as Record<string, unknown>;
  return typeof point.latitude === 'number' && Number.isFinite(point.latitude) &&
    typeof point.longitude === 'number' && Number.isFinite(point.longitude) &&
    Math.abs(point.latitude) <= 90 && Math.abs(point.longitude) <= 180;
};

/**
 * Адреси початкових демонстраційних страв, перевірені за картографічними довідниками.
 * Зіставляємо ВОДНОЧАС id та адресу: змінений користувачем адресний рядок не може
 * успадкувати координати від старої адреси або випадкового оголошення.
 * Джерела: https://maps.visicom.ua/c/36.23654,50.00662,17/f/ADR3KEVMFWAYGCBQP0
 * https://adresy.locator.in.ua/kharkiv/nauky/18/b/114257/
 * https://maps.visicom.ua/c/36.2248,50.02696,17/f/ADR3KEVMFVZQMBTYY5
 * https://adresy.locator.in.ua/kharkiv/peremohy/64/b/81355/
 */
const verifiedDemoAddresses: Record<string, { key: string; point: GeoPoint }> = {
  'dish-1': { key: 'вул сумська 45', point: { latitude: 50.0066281559, longitude: 36.2365096288 } },
  'dish-2': { key: 'пр науки 18', point: { latitude: 50.010916, longitude: 36.227103 } },
  'dish-3': { key: 'вул отакара яроша 22', point: { latitude: 50.026949913, longitude: 36.2248234452 } },
  'dish-4': { key: 'пр перемоги 64', point: { latitude: 50.061256, longitude: 36.204548 } },
};

const normalizeAddress = (value: string): string => value
  .toLocaleLowerCase('uk-UA')
  .replace(/\([^)]*\)/g, '')
  .replace(/[.,;:]/g, ' ')
  .replace(/\s+/g, ' ').trim();

export const verifiedDemoPoint = (id: string, address: string): GeoPoint | null => {
  const entry = verifiedDemoAddresses[id];
  return entry && normalizeAddress(address) === entry.key ? { ...entry.point } : null;
};

export const coordinatesOf = (dish: Pick<Dish, 'latitude' | 'longitude'>): MapCenter | null => {
  const point = { latitude: dish.latitude, longitude: dish.longitude };
  return isGeoPoint(point) ? [point.latitude, point.longitude] : null;
};

export const distanceToDish = (origin: MapCenter | null, dish: Pick<Dish, 'latitude' | 'longitude'>): number | null => {
  const coords = coordinatesOf(dish);
  return origin && coords ? geoDistanceKm(origin, coords) : null;
};

/** Відсутність початкової точки ≠ мовчазний пошук від центра Харкова. */
export const filterByRadius = <T extends Pick<Dish, 'latitude' | 'longitude'>>(
  dishes: readonly T[], origin: MapCenter | null, radius: RadiusKm,
): T[] => radius === null ? [...dishes] : origin === null ? [] :
  dishes.filter(dish => {
    const distance = distanceToDish(origin, dish);
    return distance !== null && distance <= radius + 1e-9;
  });

/** Оголошення без координат не приховуємо у режимі «Усі»; переносимо в кінець. */
export const sortByDistance = <T extends Pick<Dish, 'latitude' | 'longitude'>>(
  dishes: readonly T[], origin: MapCenter | null,
): T[] => origin === null ? [...dishes] : [...dishes].sort((left, right) => {
  const a = distanceToDish(origin, left);
  const b = distanceToDish(origin, right);
  return (a ?? Infinity) - (b ?? Infinity);
});

export const formatDishDistance = (distance: number | null): string => {
  if (distance === null) return 'Місцезнаходження не визначено';
  if (distance < 0.1) return `${Math.round(distance * 1000)} м від вас`;
  return `${distance.toLocaleString('uk-UA', { minimumFractionDigits: 1, maximumFractionDigits: 1 })} км від вас`;
};
