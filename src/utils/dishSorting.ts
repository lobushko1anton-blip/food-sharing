import type { Dish } from '../types/dish';
import { distanceToDish } from './dishGeo';
import type { MapCenter } from './mapProjection';

export type DishSortMode = 'nearest' | 'newest' | 'price-asc' | 'price-desc';

export const defaultDishSort = (origin: MapCenter | null): DishSortMode => origin ? 'nearest' : 'newest';

const priceOf = (dish: Pick<Dish, 'isFree' | 'price'>): number => dish.isFree ? 0 : dish.price;
const timeOf = (dish: Pick<Dish, 'createdAt'>): number => {
  const time = Date.parse(dish.createdAt);
  return Number.isFinite(time) ? time : 0;
};

/** Pure, stable ordering. A missing origin never stands for the map's visual center. */
export function sortMapDishes<T extends Pick<Dish, 'id' | 'latitude' | 'longitude' | 'isFree' | 'price' | 'createdAt'>>(
  dishes: readonly T[], origin: MapCenter | null, requestedMode: DishSortMode,
): T[] {
  const mode = requestedMode === 'nearest' && !origin ? 'newest' : requestedMode;
  return dishes.map((dish, index) => ({ dish, index })).sort((a, b) => {
    const left = a.dish;
    const right = b.dish;
    let result = 0;
    if (mode === 'nearest' && origin) {
      const aDistance = distanceToDish(origin, left);
      const bDistance = distanceToDish(origin, right);
      if (aDistance === null || bDistance === null) {
        if (aDistance === null && bDistance !== null) return 1;
        if (aDistance !== null && bDistance === null) return -1;
      } else {
        result = aDistance - bDistance;
      }
    } else if (mode === 'newest') {
      result = timeOf(right) - timeOf(left);
    } else {
      result = mode === 'price-asc' ? priceOf(left) - priceOf(right) : priceOf(right) - priceOf(left);
    }
    // Deterministic tie-breaking for records with equal distance, time or price.
    return result || timeOf(right) - timeOf(left) || a.index - b.index;
  }).map(item => item.dish);
}
