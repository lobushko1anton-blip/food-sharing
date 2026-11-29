import type { Dish } from '../types/dish';
import type { SupabaseDishWithPhotos } from './supabaseDishService';
import type { SupabaseSellerRating } from './supabaseReviewMapper';

export const publicCatalogLimit = 500;
const pageSize = 100;

export function toPublicDish(dish: SupabaseDishWithPhotos, seller?: Pick<SupabaseSellerRating, 'sellerDisplayName'>): Dish {
  const { deletedAt, moderationReason, photos, expiresAt, ...fields } = dish;
  return {
    ...fields,
    expiresAt: expiresAt ?? '',
    seller: { id: dish.ownerId, name: seller?.sellerDisplayName || 'Кухар' },
    imageUrl: '',
  };
}

export function publicDishPhotos(dish: SupabaseDishWithPhotos) {
  return dish.photos.filter(photo => photo.uploadedAt !== null && photo.removedAt === null)
    .sort((a, b) => a.position - b.position);
}

export async function loadPublicDishSellers(dishes: readonly SupabaseDishWithPhotos[], signal: AbortSignal) {
  const ownerIds = [...new Set(dishes.map(dish => dish.ownerId))];
  const sellers = new Map<string, SupabaseSellerRating>();
  if (ownerIds.length === 0) return sellers;
  const { supabaseReviewService } = await import('./supabaseReviewService');
  for (let offset = 0; offset < ownerIds.length; offset += pageSize) {
    signal.throwIfAborted();
    const batch = await supabaseReviewService.getSellerRatings(ownerIds.slice(offset, offset + pageSize), signal);
    for (const [id, seller] of batch) sellers.set(id, seller);
  }
  return sellers;
}

export async function loadPublicCatalog(signal: AbortSignal) {
  const { supabaseDishService } = await import('./supabaseDishService');
  const dishes = new Map<string, SupabaseDishWithPhotos>();
  let offset = 0;
  while (offset < publicCatalogLimit) {
    signal.throwIfAborted();
    const page = await supabaseDishService.listCatalog({ offset, limit: pageSize }, signal);
    for (const dish of page) dishes.set(dish.id, dish);
    if (page.length < pageSize) return { dishes: [...dishes.values()], limited: false };
    offset += pageSize;
  }
  signal.throwIfAborted();
  const next = await supabaseDishService.listCatalog({ offset, limit: 1 }, signal);
  return { dishes: [...dishes.values()], limited: next.length > 0 };
}
