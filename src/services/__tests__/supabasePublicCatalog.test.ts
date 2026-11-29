import { afterEach, expect, it, vi } from 'vitest';
import { emptyFilters, filterDishes } from '../../components/catalog/DishFilters';
import { coordinatesOf, filterByRadius } from '../../utils/dishGeo';
import { sortMapDishes } from '../../utils/dishSorting';
import { supabaseDishService, type SupabaseDishPhoto, type SupabaseDishWithPhotos } from '../supabaseDishService';
import { loadPublicCatalog, loadPublicDishSellers, publicCatalogLimit, publicDishPhotos, toPublicDish } from '../supabasePublicCatalog';
import { supabaseReviewService } from '../supabaseReviewService';

const now = Date.parse('2026-11-29T11:00:00Z');
const cook = '00000000-0000-4000-8000-000000000001';
const signal = new AbortController().signal;

function listing(id: string, fields: Partial<SupabaseDishWithPhotos> = {}): SupabaseDishWithPhotos {
  return {
    id, ownerId: cook, publicCode: 'FS-D-000042', title: 'Оголошення', description: '', category: 'Супи',
    ingredients: ['Картопля'], allergens: [], portionsAvailable: 4, price: 24.50, isFree: false, location: 'Харків',
    latitude: 50, longitude: 36, expiresAt: '2026-11-30T12:00:00Z', status: 'published',
    createdAt: '2026-11-28T09:00:00Z', updatedAt: '2026-11-29T09:00:00Z', deletedAt: null, moderationReason: null,
    photos: [], ...fields,
  };
}

afterEach(() => vi.restoreAllMocks());

it('keeps a genuinely empty catalog empty and skips the seller RPC', async () => {
  vi.spyOn(supabaseDishService, 'listCatalog').mockResolvedValue([]);
  const reviews = vi.spyOn(supabaseReviewService, 'getSellerRatings');
  const result = await loadPublicCatalog(signal);
  expect(result).toEqual({ dishes: [], limited: false });
  expect(await loadPublicDishSellers(result.dishes, signal)).toEqual(new Map());
  expect(reviews).not.toHaveBeenCalled();
});

it('applies search, category, allergen, radius and sort to records across pages', async () => {
  const firstPage = Array.from({ length: 100 }, (_, i) => listing(`page-1-${i}`, { category: 'Гарніри' }));
  const pageTwo = [
    listing('far', { latitude: 50.02, ingredients: ['Гарбуз'] }),
    listing('excluded', { latitude: 50.004, ingredients: ['Гарбуз'], allergens: ['Молочні'] }),
    listing('near', { latitude: 50.002, ingredients: ['Гарбуз'] }),
    listing('unlocated', { latitude: null, longitude: null, ingredients: ['Гарбуз'] }),
  ];
  const request = vi.spyOn(supabaseDishService, 'listCatalog').mockResolvedValueOnce(firstPage).mockResolvedValueOnce(pageTwo);
  const { dishes, limited } = await loadPublicCatalog(signal);
  expect(limited).toBe(false);
  expect(request.mock.calls).toEqual([[{ offset: 0, limit: 100 }, signal], [{ offset: 100, limit: 100 }, signal]]);
  const filtered = filterDishes(dishes.map(dish => toPublicDish(dish)),
    { ...emptyFilters, query: 'гарбуз', category: 'Супи', allergens: ['Молочні'] }, now);
  const origin = [50, 36] as const;
  expect(sortMapDishes(filterByRadius(filtered, [...origin], 3), [...origin], 'nearest').map(dish => dish.id)).toEqual(['near', 'far']);
  expect(filterByRadius(filtered, [...origin], 1).map(dish => dish.id)).toEqual(['near']);
  expect(coordinatesOf(filtered[2])).toBeNull();
});

it.each([false, true])('reports the catalog limit only when the boundary probe finds more records (%s)', async hasMore => {
  const rows = Array.from({ length: publicCatalogLimit + Number(hasMore) }, (_, index) => listing(String(index)));
  const calls = vi.spyOn(supabaseDishService, 'listCatalog').mockImplementation(async ({ offset = 0, limit = 100 } = {}) =>
    rows.slice(offset, offset + limit));
  const result = await loadPublicCatalog(signal);
  expect(result.limited).toBe(hasMore);
  expect(result.dishes).toHaveLength(publicCatalogLimit);
  expect(calls).toHaveBeenCalledTimes(6);
  expect(calls).toHaveBeenLastCalledWith({ offset: publicCatalogLimit, limit: 1 }, signal);
});

it('stops before the next page when the request scope ends', async () => {
  const controller = new AbortController();
  const request = vi.spyOn(supabaseDishService, 'listCatalog').mockImplementation(async () => {
    controller.abort();
    return Array.from({ length: 100 }, (_, index) => listing(String(index)));
  });
  await expect(loadPublicCatalog(controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(request).toHaveBeenCalledTimes(1);
});

it('batches distinct sellers and preserves the server display name, rating and dish fields', async () => {
  const seller = { sellerId: cook, sellerDisplayName: 'Серверний Кухар', rating: 4.5, count: 2 };
  const request = vi.spyOn(supabaseReviewService, 'getSellerRatings')
    .mockResolvedValueOnce(new Map([[cook, seller]])).mockResolvedValueOnce(new Map());
  const dishes = [listing('first'), listing('same cook'), ...Array.from({ length: 100 }, (_, index) =>
    listing(String(index), { ownerId: `00000000-0000-4000-8000-${String(index + 10).padStart(12, '0')}` }))];
  const ratings = await loadPublicDishSellers(dishes, signal);
  expect(request.mock.calls.map(([ids]) => ids.length)).toEqual([100, 1]);
  expect(ratings.get(cook)).toEqual(seller);
  expect(toPublicDish(dishes[0], ratings.get(cook))).toMatchObject({
    publicCode: 'FS-D-000042', seller: { id: cook, name: seller.sellerDisplayName }, portionsAvailable: 4, price: 24.5, imageUrl: '',
  });
});

it('keeps only available photo metadata in position order', () => {
  const photo = (position: number, fields: Partial<SupabaseDishPhoto> = {}): SupabaseDishPhoto => ({
    id: String(position), position, dishId: 'dish', storagePath: `owner/${position}`, uploadedAt: 'uploaded', createdAt: 'created',
    removedAt: null, ...fields,
  });
  const dish = listing('dish', { photos: [photo(4), photo(0, { uploadedAt: null }), photo(2), photo(1, { removedAt: 'removed' })] });
  expect(publicDishPhotos(dish).map(item => item.position)).toEqual([2, 4]);
  expect(dish.photos.map(item => item.position)).toEqual([4, 0, 2, 1]);
});
