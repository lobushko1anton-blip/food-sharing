import type { DishInput } from '../types/dish';
import { isGeoPoint } from '../utils/dishGeo';
import { SupabaseDishServiceError, type SupabaseDish, type SupabaseDishInput, type SupabaseDishPhoto } from './supabaseDishService';

export function canEditCookDish(dish: SupabaseDish) {
  return dish.status === 'draft' || dish.status === 'rejected';
}

export function cookDishFields(input: DishInput): SupabaseDishInput {
  return {
    title: input.title.trim(),
    description: input.description.trim(),
    category: input.category.trim(),
    ingredients: input.ingredients,
    allergens: input.allergens,
    portionsAvailable: input.portionsAvailable,
    price: input.price,
    isFree: input.isFree,
    location: input.location.trim(),
    pickupAddress: input.pickupAddress ?? null,
    latitude: input.latitude ?? null,
    longitude: input.longitude ?? null,
    expiresAt: input.expiresAt || null,
  };
}

export function cookDishBaseline(dish: SupabaseDish): SupabaseDishInput {
  const expiresAt = dish.expiresAt ? new Date(dish.expiresAt) : null;
  expiresAt?.setSeconds(0, 0);
  // Match the initial form representation so a no-op edit does not rewrite array elements.
  const displayed = (values: string[]) => values.join(', ').split(',').map(value => value.trim()).filter(Boolean);
  return cookDishFields({
    ...dish, ingredients: displayed(dish.ingredients), allergens: displayed(dish.allergens),
    expiresAt: expiresAt?.toISOString() ?? '', imageUrl: '',
  });
}

export function cookDishPatch(fields: SupabaseDishInput, baseline: SupabaseDishInput): SupabaseDishInput {
  return Object.fromEntries(Object.entries(fields).filter(([key, value]) =>
    JSON.stringify(value) !== JSON.stringify(baseline[key as keyof SupabaseDishInput])));
}

export function validateCookDish(input: DishInput, submit: boolean, readyPhotoCount: number, pendingPhotoCount: number, now = Date.now()) {
  const errors: Partial<Record<keyof DishInput, string>> = {};
  if (!Number.isInteger(input.portionsAvailable) || input.portionsAvailable < (submit ? 1 : 0) || input.portionsAvailable > 2_147_483_647) {
    errors.portionsAvailable = submit ? 'Вкажіть цілу кількість порцій від 1 до 2 147 483 647.' : 'Вкажіть цілу кількість порцій від 0 до 2 147 483 647.';
  }
  if (!input.isFree && (!Number.isFinite(input.price) || input.price < 0 || (submit && input.price === 0))) {
    errors.price = submit ? 'Для платної пропозиції ціна має бути більшою за нуль.' : 'Вкажіть коректну невід’ємну ціну.';
  }
  if (submit) {
    if (!input.title.trim()) errors.title = 'Вкажіть назву страви.';
    if (!input.description.trim()) errors.description = 'Додайте опис страви.';
    if (!input.category.trim()) errors.category = 'Оберіть категорію.';
    if (!input.ingredients.length) errors.ingredients = 'Вкажіть хоча б один інгредієнт.';
    if (!input.location.trim() || !isGeoPoint(input)) errors.location = 'Підтвердьте місцезнаходження на мапі.';
    if (!(Date.parse(input.expiresAt) > now)) errors.expiresAt = 'Вкажіть майбутню дату та час.';
    if (pendingPhotoCount || !readyPhotoCount) errors.imageUrls = pendingPhotoCount
      ? 'Завершіть підтвердження фото або приберіть незавершені завантаження.'
      : 'Додайте хоча б одну фотографію страви.';
  }
  const emptyDraft = !submit && !input.title.trim() && !input.category.trim() && !input.description.trim()
    && !input.ingredients.length && !input.allergens.length && !input.location.trim() && !input.expiresAt
    && !input.isFree && !input.price && !input.portionsAvailable && !readyPhotoCount && !pendingPhotoCount;
  return {
    errors,
    message: Object.keys(errors).length ? 'Перевірте позначені поля.' : emptyDraft ? 'Заповніть хоча б одне поле.' : undefined,
  };
}

export function nextDishPhotoPosition(photos: readonly SupabaseDishPhoto[]) {
  const taken = new Set(photos.filter(photo => !photo.removedAt).map(photo => photo.position));
  const last = Math.max(-1, ...taken);
  return last < 4 ? last + 1 : [0, 1, 2, 3, 4].find(position => !taken.has(position));
}

export function dishWriteOutcomeUnknown(error: unknown) {
  return error instanceof TypeError || (error instanceof SupabaseDishServiceError && error.status !== undefined
    && (error.status === 0 || error.status === 408 || error.status >= 500 || (error.status >= 200 && error.status < 300)));
}
