import { describe, expect, it } from 'vitest';
import type { DishInput } from '../../types/dish';
import { cookDishBaseline, cookDishFields, cookDishPatch, dishWriteOutcomeUnknown, nextDishPhotoPosition, validateCookDish } from '../supabaseCookDishEditor';
import { isDishPhotoFile, SupabaseDishServiceError, type SupabaseDish, type SupabaseDishPhoto } from '../supabaseDishService';

const input: DishInput = {
  title: 'Борщ', category: 'Перші страви', description: 'Борщ з буряком', ingredients: ['Буряк'], allergens: [],
  price: 42, isFree: false, portionsAvailable: 5, location: 'Харків', latitude: 50, longitude: 36,
  expiresAt: '2035-01-01T10:15:00.000Z', imageUrl: '',
};
const now = Date.parse('2035-01-01T09:00:00Z');

describe('cook dish editor', () => {
  it('sends only edited fields and preserves the latest server portions when editing the title', () => {
    const original: SupabaseDish = {
      ...input, id: 'dish', publicCode: 'FS-D-1', ownerId: 'owner', status: 'draft', deletedAt: null,
      createdAt: 'created', updatedAt: 'updated', expiresAt: '2035-01-01T10:15:43Z', moderationReason: null,
    };
    const baseline = cookDishBaseline(original);
    expect(cookDishPatch(cookDishFields({ ...input, title: ' Новий борщ ' }), baseline)).toEqual({ title: 'Новий борщ' });
    expect(cookDishPatch(cookDishFields({ ...input, portionsAvailable: 2 }), baseline)).toEqual({ portionsAvailable: 2 });
  });

  it('allows incomplete drafts, requires coordinates and confirmed photos for submission', () => {
    const incomplete = { ...input, latitude: null, longitude: null, expiresAt: '' };
    expect(validateCookDish(incomplete, false, 0, 0, now).errors).toEqual({});
    expect(validateCookDish(incomplete, true, 1, 1, now).errors).toMatchObject({
      location: expect.any(String), imageUrls: expect.any(String), expiresAt: expect.any(String),
    });
    expect(validateCookDish(input, true, 1, 0, now).errors).toEqual({});
  });

  it('rejects values that cannot be represented by PostgreSQL and enforces file size and type', () => {
    expect(validateCookDish({ ...input, portionsAvailable: 2 ** 31, price: Number.POSITIVE_INFINITY }, false, 0, 0, now).errors)
      .toMatchObject({ portionsAvailable: expect.any(String), price: expect.any(String) });
    expect(isDishPhotoFile(new Blob([new Uint8Array(1_000_000)], { type: 'image/webp' }))).toBe(true);
    expect(isDishPhotoFile(new Blob([new Uint8Array(1_000_001)], { type: 'image/png' }))).toBe(false);
    expect(isDishPhotoFile(new Blob(['x'], { type: 'image/gif' }))).toBe(false);
    expect(isDishPhotoFile(new Blob([], { type: 'image/jpeg' }))).toBe(false);
  });

  it('accounts for reserved photo positions and fills gaps only when needed', () => {
    const photos = [0, 1, 4].map(position => ({ position, removedAt: null } as SupabaseDishPhoto));
    expect(nextDishPhotoPosition(photos)).toBe(2);
    expect(nextDishPhotoPosition(photos.slice(0, 1))).toBe(1);
    expect(nextDishPhotoPosition([...photos, ...[2, 3].map(position => ({ position } as SupabaseDishPhoto))])).toBeUndefined();
  });

  it('distinguishes uncertain writes from definite validation errors', () => {
    expect(dishWriteOutcomeUnknown(new SupabaseDishServiceError('unknown', null, 502))).toBe(true);
    expect(dishWriteOutcomeUnknown(new SupabaseDishServiceError('unknown', null, 0))).toBe(true);
    expect(dishWriteOutcomeUnknown(new SupabaseDishServiceError('validation', null, 400))).toBe(false);
  });
});
