import type { Dish } from '../types/dish';

const normalizeDishText = (text: string): string => text.normalize('NFC')
  .toLocaleLowerCase('uk-UA')
  .replace(/['’ʼ‘ʻ`´]/g, '')
  .replace(/[-‐‑‒–—−]/g, ' ')
  .replace(/\s+/g, ' ')
  .trim();

export function createDishSearch(query: string): (dish: Pick<Dish, 'title' | 'ingredients'>) => boolean {
  const term = normalizeDishText(query);
  return dish => !term || normalizeDishText(dish.title).includes(term)
    || dish.ingredients.some(ingredient => normalizeDishText(ingredient).includes(term));
}

export function createMapDishSearch(query: string): (dish: Dish) => boolean {
  const term = query.trim().toLocaleLowerCase('uk-UA');
  return dish => !term || [dish.title, dish.description, dish.category, dish.location, ...dish.ingredients]
    .join(' ').toLocaleLowerCase('uk-UA').includes(term);
}
