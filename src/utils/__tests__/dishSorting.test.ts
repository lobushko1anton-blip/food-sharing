import { describe, expect, it } from 'vitest';
import { geoDistanceKm } from '../mapProjection';
import { filterByRadius } from '../dishGeo';
import { defaultDishSort, sortMapDishes } from '../dishSorting';
import type { Dish } from '../../types/dish';

const origin: [number, number] = [50, 36];
const entry = (id: string, distanceNorthKm: number | null, price: number, ageHours: number, isFree = false) => ({
  id, latitude: distanceNorthKm === null ? null : 50 + distanceNorthKm / 111.195,
  longitude: distanceNorthKm === null ? null : 36, isFree, price,
  createdAt: new Date(Date.UTC(2026, 10, 23) - ageHours * 3_600_000).toISOString(),
});
const list = [entry('far', 8, 200, 2), entry('missing', null, 99, 0), entry('near', 0.5, 30, 1), entry('mid', 2, 0, 4, true)];
type SampleDish = typeof list[number];

// These functions use only the public properties they need from Dish.
const byRadius = (items: SampleDish[], point: [number, number] | null, radius: 1 | 3 | 5 | 10 | null) => filterByRadius(items as unknown as Dish[], point, radius) as unknown as SampleDish[];

describe('Сортування оголошень на мапі', () => {
  it('без геолокації спочатку показує найновіші, із геолокацією — найближчі', () => {
    expect(defaultDishSort(null)).toBe('newest');
    expect(defaultDishSort(origin)).toBe('nearest');
    expect(sortMapDishes(list, null, 'nearest').map(d => d.id)).toEqual(['missing', 'near', 'far', 'mid']);
  });

  it('сортує від найближчого до найдальшого та залишає невідомі координати в кінці', () => {
    expect(sortMapDishes(list, origin, 'nearest').map(d => d.id)).toEqual(['near', 'mid', 'far', 'missing']);
    expect(sortMapDishes(list, [50.072, 36], 'nearest')[0].id).toBe('far');
    expect(geoDistanceKm(origin, [50,36])).toBe(0);
  });

  it('сортує за часом і ціною', () => {
    expect(sortMapDishes(list, origin, 'newest').map(d => d.id)).toEqual(['missing', 'near', 'far', 'mid']);
    expect(sortMapDishes(list, origin, 'price-asc').map(d => d.id)).toEqual(['mid', 'near', 'missing', 'far']);
    expect(sortMapDishes(list, origin, 'price-desc').map(d => d.id)).toEqual(['far', 'missing', 'near', 'mid']);
  });

  it('поєднує фільтрацію за радіусом із сортуванням', () => {
    for (const [radius, expected] of [[1, 1], [3, 2], [5, 2], [10, 3]] as const) {
      expect(byRadius(list, origin, radius)).toHaveLength(expected);
    }
    expect(sortMapDishes(byRadius(list, origin, 3), origin, 'price-desc').map(d => d.id)).toEqual(['near', 'mid']);
    expect(byRadius(list, null, 3)).toEqual([]);
    expect(byRadius(list, null, null)).toHaveLength(4);
  });
});
