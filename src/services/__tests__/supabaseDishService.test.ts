import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { DishPhotoRow, DishRow } from '../supabaseDishMapper';
import { createSupabaseDishService, SupabaseDishPhotoError } from '../supabaseDishService';

const dish: DishRow = {
  id: 'dish-old-key', public_code: 'FS-D-000013', owner_id: 'cook-id', title: 'Суп', description: 'Домашній',
  category: 'Перші страви', ingredients: ['Картопля'], allergens: ['Молоко'], portions_available: 3, price: 12.5,
  is_free: false, location: 'Харків, Сумська', pickup_address: { street: 'Сумська', houseNumber: '10', locality: 'Харків' },
  latitude: 50, longitude: 36, expires_at: '2026-11-28T10:00:00Z', status: 'published', moderation_reason: null,
  created_at: '2026-11-27T10:00:00Z', updated_at: '2026-11-27T12:00:00Z', deleted_at: null,
};
const reservation: DishPhotoRow = {
  id: 'photo-id', dish_id: dish.id, position: 0, storage_path: 'cook-id/photo-id', uploaded_at: null,
  created_at: dish.created_at, removed_at: null,
};
const ready = { ...reservation, uploaded_at: dish.updated_at };
const detached = { ...ready, removed_at: dish.updated_at };
const png = new Blob(['test bytes'], { type: 'image/png' });
const denied = { code: '42501', message: 'Forbidden' };

function query<T>(data: T, error: unknown = null) {
  return {
    select: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(), setHeader: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(),
    maybeSingle: vi.fn().mockResolvedValue({ data, error }), single: vi.fn().mockResolvedValue({ data, error }),
    overrideTypes: vi.fn().mockResolvedValue({ data, error }),
  };
}

const storage = {
  setHeader: vi.fn().mockReturnThis(),
  upload: vi.fn(),
  remove: vi.fn(),
  download: vi.fn(),
};
const client = { from: vi.fn(), rpc: vi.fn(), auth: { getSession: vi.fn() }, storage: { from: vi.fn() } };
const getClient = vi.fn(() => client as unknown as SupabaseClient);
const service = createSupabaseDishService(getClient);

beforeEach(() => {
  vi.clearAllMocks();
  client.auth.getSession.mockResolvedValue({ data: { session: { access_token: 'jwt', user: { id: dish.owner_id } } }, error: null });
  client.storage.from.mockReturnValue(storage);
  storage.upload.mockResolvedValue({ data: { path: reservation.storage_path }, error: null });
  storage.remove.mockResolvedValue({ data: [], error: null });
  storage.download.mockResolvedValue({ data: png, error: null });
});

describe('supabaseDishService', () => {
  it('reads public catalog and maps all server fields and ordered photos', async () => {
    const db = query([{ ...dish, dish_photos: [ready] }]);
    client.from.mockReturnValue(db);
    const [result] = await service.listCatalog({ offset: 50, limit: 25 });
    expect(client.from).toHaveBeenCalledWith('catalog_dishes');
    expect(client.auth.getSession).not.toHaveBeenCalled();
    expect(db.range).toHaveBeenCalledWith(50, 74);
    expect(db.order).toHaveBeenCalledWith('position', { referencedTable: 'dish_photos' });
    expect(result).toEqual({
      id: dish.id, publicCode: dish.public_code, ownerId: dish.owner_id, title: dish.title, description: dish.description,
      category: dish.category, ingredients: dish.ingredients, allergens: dish.allergens, portionsAvailable: 3, price: 12.5,
      isFree: false, location: dish.location, pickupAddress: dish.pickup_address, latitude: 50, longitude: 36,
      expiresAt: dish.expires_at, status: 'published', moderationReason: null, createdAt: dish.created_at,
      updatedAt: dish.updated_at, deletedAt: null,
      photos: [{ id: ready.id, dishId: dish.id, position: 0, storagePath: ready.storage_path,
        uploadedAt: ready.uploaded_at, createdAt: ready.created_at, removedAt: null }],
    });
  });

  it('rejects invalid pagination before sending the query', async () => {
    const db = query([]);
    client.from.mockReturnValue(db);
    await expect(service.listCatalog({ limit: 101 })).rejects.toBeInstanceOf(RangeError);
    expect(db.overrideTypes).not.toHaveBeenCalled();
  });

  it('returns null for a dish hidden by RLS, and surfaces transport errors separately', async () => {
    const hidden = query(null);
    client.from.mockReturnValueOnce(hidden).mockReturnValueOnce(query(null, { code: '503' }));
    await expect(service.getById(dish.id)).resolves.toBeNull();
    expect(hidden.eq).toHaveBeenCalledWith('id', dish.id);
    await expect(service.getById(dish.id)).rejects.toMatchObject({ cause: { code: '503' } });
  });

  it('reads public details only through the catalog view and supports cancellation', async () => {
    const signal = new AbortController().signal;
    const available = query({ ...dish, dish_photos: [ready] });
    const unavailable = query(null);
    client.from.mockReturnValueOnce(available).mockReturnValueOnce(unavailable);
    await expect(service.getPublicById(dish.id, signal)).resolves.toMatchObject({ id: dish.id });
    await expect(service.getPublicById('known-draft-id', signal)).resolves.toBeNull();
    expect(client.from.mock.calls).toEqual([['catalog_dishes'], ['catalog_dishes']]);
    expect(available.eq).toHaveBeenCalledWith('id', dish.id);
    expect(unavailable.eq).toHaveBeenCalledWith('id', 'known-draft-id');
    expect(available.abortSignal).toHaveBeenCalledWith(signal);
  });

  it('lists drafts for the session owner and pins the bearer token', async () => {
    const db = query([{ ...dish, status: 'draft', expires_at: null, dish_photos: [] }]);
    client.from.mockReturnValue(db);
    await expect(service.listMine()).resolves.toMatchObject([{ status: 'draft', expiresAt: null, photos: [] }]);
    expect(db.eq).toHaveBeenCalledWith('owner_id', dish.owner_id);
    expect(db.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer jwt');
  });

  it('queries owned details by both ID and owner, even when the dish is public', async () => {
    const hidden = query(null);
    client.from.mockReturnValue(hidden);
    await expect(service.getMine('other-cooks-dish', dish.owner_id)).resolves.toBeNull();
    expect(hidden.eq.mock.calls).toEqual([['id', 'other-cooks-dish'], ['owner_id', dish.owner_id]]);
    expect(hidden.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer jwt');
  });

  it('does not send an owner read or draft write after the account changes', async () => {
    await expect(service.getMine(dish.id, 'previous-account')).rejects.toThrow('Обліковий запис змінився');
    await expect(service.createDraft({ title: 'Old draft' }, 'previous-account')).rejects.toThrow('Обліковий запис змінився');
    await expect(service.saveDraft(dish.id, { title: 'Old draft' }, 'previous-account')).rejects.toThrow('Обліковий запис змінився');
    expect(client.rpc).not.toHaveBeenCalled();
    expect(client.from).not.toHaveBeenCalled();
  });

  it('blocks private operations without a session without sending a query', async () => {
    client.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(service.listMine()).rejects.toThrow('Увійдіть');
    await expect(service.createDraft()).rejects.toThrow('Увійдіть');
    expect(client.from).not.toHaveBeenCalled();
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('creates a draft using only editable DTO fields', async () => {
    const db = query({ ...dish, status: 'draft', deleted_at: null });
    client.rpc.mockReturnValue(db);
    await expect(service.createDraft({
      portionsAvailable: 3, price: 0, isFree: true, allergens: [], ingredients: ['Картопля'],
      pickupAddress: { locality: 'Харків' }, latitude: 50, longitude: 36, expiresAt: dish.expires_at,
    })).resolves.toMatchObject({ id: dish.id, publicCode: dish.public_code, status: 'draft' });
    expect(client.rpc).toHaveBeenCalledWith('write_dish', { action: 'create', details: {
      portions_available: 3, price: 0, is_free: true, allergens: [], ingredients: ['Картопля'],
      pickup_address: { locality: 'Харків' }, latitude: 50, longitude: 36, expires_at: dish.expires_at,
    } });
    expect(db.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer jwt');
  });

  it('distinguishes a field omitted on save from explicit clearing', async () => {
    client.rpc.mockReturnValue(query(dish));
    await service.saveDraft(dish.id, { pickupAddress: null, latitude: null, longitude: null, expiresAt: '' });
    expect(client.rpc).toHaveBeenCalledWith('write_dish', { action: 'save', dish_id: dish.id, details: {
      pickup_address: null, latitude: null, longitude: null, expires_at: null,
    } });
  });

  it('rejects the old inline photo fields instead of silently dropping them', async () => {
    const legacyInput = { title: 'Soup', imageUrl: 'https://example.test/image.png' };
    await expect(service.createDraft(legacyInput)).rejects.toThrow('фотографії окремо');
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('uses server status actions, preserves the rejection reason, and surfaces permission errors', async () => {
    client.rpc.mockReturnValueOnce(query({ ...dish, status: 'rejected', moderation_reason: 'Недостатньо даних' }))
      .mockReturnValueOnce(query(null, denied));
    await expect(service.setStatus(dish.id, 'reject', 'Недостатньо даних'))
      .resolves.toMatchObject({ status: 'rejected', moderationReason: 'Недостатньо даних' });
    expect(client.rpc).toHaveBeenCalledWith('write_dish', { action: 'reject', dish_id: dish.id, rejection_reason: 'Недостатньо даних' });
    await expect(service.setStatus(dish.id, 'approve')).rejects.toMatchObject({ cause: denied });
  });

  it('archives through the RPC and returns the archive timestamp', async () => {
    client.rpc.mockReturnValue(query({ ...dish, deleted_at: dish.updated_at }));
    await expect(service.archive(dish.id)).resolves.toMatchObject({ deletedAt: dish.updated_at });
    expect(client.rpc).toHaveBeenCalledWith('write_dish', { action: 'delete', dish_id: dish.id });
    expect(client.from).not.toHaveBeenCalled();
  });

  it.each([
    [5, png],
    [0, new Blob(['bad type'], { type: 'image/gif' })],
    [0, new Blob([], { type: 'image/png' })],
    [0, new Blob([new Uint8Array(1_000_001)], { type: 'image/webp' })],
  ])('does not reserve an invalid upload (position %s)', async (position, file) => {
    await expect(service.uploadPhoto(dish.id, position, file)).rejects.toThrow();
    expect(client.rpc).not.toHaveBeenCalled();
    expect(storage.upload).not.toHaveBeenCalled();
  });

  it('reserves using the RPC, uploads to its exact path, then confirms using the same session', async () => {
    const reserve = query(reservation);
    const confirm = query(ready);
    client.rpc.mockReturnValueOnce(reserve).mockReturnValueOnce(confirm);
    await expect(service.uploadPhoto(dish.id, 0, png)).resolves.toMatchObject({ uploadedAt: ready.uploaded_at });
    expect(client.rpc).toHaveBeenNthCalledWith(1, 'write_dish_photo', { action: 'add', dish_id: dish.id, photo_position: 0 });
    expect(storage.upload).toHaveBeenCalledWith(reservation.storage_path, png, { upsert: false, cacheControl: '0', contentType: 'image/png' });
    expect(client.rpc).toHaveBeenNthCalledWith(2, 'write_dish_photo', { action: 'confirm', dish_id: dish.id, photo_id: reservation.id });
    expect(storage.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer jwt');
    expect(confirm.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer jwt');
    expect(client.auth.getSession).toHaveBeenCalledTimes(1);
  });

  it('returns the reservation when upload fails and does not confirm it', async () => {
    client.rpc.mockReturnValueOnce(query(reservation));
    storage.upload.mockResolvedValueOnce({ data: null, error: denied });
    await expect(service.uploadPhoto(dish.id, 0, png)).rejects.toMatchObject({
      phase: 'upload', photo: { id: reservation.id, storagePath: reservation.storage_path },
    });
    expect(client.rpc).toHaveBeenCalledTimes(1);
  });

  it('can retry confirmation after a photo was uploaded', async () => {
    client.rpc.mockReturnValueOnce(query(reservation)).mockReturnValueOnce(query(null, denied)).mockReturnValueOnce(query(ready));
    await expect(service.uploadPhoto(dish.id, 0, png)).rejects.toMatchObject({ phase: 'confirm', photo: { id: reservation.id } });
    await expect(service.confirmPhoto(dish.id, reservation.id)).resolves.toMatchObject({ uploadedAt: ready.uploaded_at });
    expect(storage.upload).toHaveBeenCalledTimes(1);
  });

  it('creates a revocable Blob URL through private download with browser caching disabled', async () => {
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:preview');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    try {
      const signal = new AbortController().signal;
      const handle = await service.createPhotoUrl({ storagePath: ready.storage_path }, signal);
      expect(handle.url).toBe('blob:preview');
      expect(storage.download).toHaveBeenCalledWith(ready.storage_path, {}, { cache: 'no-store', signal });
      expect(create).toHaveBeenCalledWith(png);
      handle.revoke();
      expect(revoke).toHaveBeenCalledWith(handle.url);
    } finally {
      create.mockRestore();
      revoke.mockRestore();
    }
  });

  it('does not delete a file if the server did not authorize detaching it', async () => {
    client.rpc.mockReturnValueOnce(query(null, denied));
    await expect(service.deletePhoto(dish.id, ready.id)).rejects.toMatchObject({ cause: denied });
    expect(storage.remove).not.toHaveBeenCalled();
  });

  it('does not allocate a Blob URL after the preview connection was cancelled', async () => {
    const controller = new AbortController();
    const create = vi.spyOn(URL, 'createObjectURL');
    try {
      const launch = service.createPhotoUrl({ storagePath: ready.storage_path }, controller.signal);
      controller.abort();
      await expect(launch).rejects.toMatchObject({ name: 'AbortError' });
      expect(create).not.toHaveBeenCalled();
    } finally {
      create.mockRestore();
    }
  });

  it('can retry Storage cleanup after a successful RPC detach without detaching twice', async () => {
    client.rpc.mockReturnValueOnce(query(detached));
    storage.remove.mockResolvedValueOnce({ data: null, error: denied });
    const error: unknown = await service.deletePhoto(dish.id, ready.id).catch((failure: unknown) => failure);
    expect(error).toBeInstanceOf(SupabaseDishPhotoError);
    if (!(error instanceof SupabaseDishPhotoError)) throw error;
    expect(error.phase).toBe('delete');
    await service.deleteDetachedPhoto(error.photo);
    expect(client.rpc).toHaveBeenCalledTimes(1);
    expect(storage.remove).toHaveBeenCalledTimes(2);
    expect(storage.remove).toHaveBeenCalledWith([ready.storage_path]);
  });
});
