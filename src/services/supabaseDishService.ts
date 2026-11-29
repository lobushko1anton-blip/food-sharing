import type { SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';
import {
  fromDishPhotoRow, fromDishRow, fromDishWithPhotosRow, toDishDetails,
  type DishPhotoRow, type DishRow, type DishWithPhotosRow, type SupabaseDishInput, type SupabaseDishPhoto,
} from './supabaseDishMapper';

export type { SupabaseDish, SupabaseDishInput, SupabaseDishPhoto, SupabaseDishWithPhotos } from './supabaseDishMapper';

const bucket = 'dish-photos';
const photoTypes = new Set(['image/jpeg', 'image/png', 'image/webp']);
const dishSelection = '*,dish_photos(id,dish_id,position,storage_path,uploaded_at,created_at,removed_at)';

type DishStatusAction = 'submit' | 'pause' | 'resume' | 'approve' | 'reject';
type DishPage = { offset?: number; limit?: number };
type SignedRequest = { client: SupabaseClient; authorization: string; userId: string };

export class SupabaseDishServiceError extends Error {
  constructor(message: string, readonly cause?: unknown) {
    super(message);
    this.name = 'SupabaseDishServiceError';
  }
}

export class SupabaseDishPhotoError extends SupabaseDishServiceError {
  constructor(
    readonly phase: 'upload' | 'confirm' | 'delete',
    readonly photo: SupabaseDishPhoto,
    cause: unknown,
  ) {
    const messages = {
      upload: 'Не вдалося завантажити фото. Зарезервовану позицію можна видалити.',
      confirm: 'Не вдалося підтвердити фото. Спробуйте підтвердити його повторно.',
      delete: 'Фото від’єднано від оголошення. Спробуйте повторно видалити файл.',
    };
    super(messages[phase], cause);
    this.name = 'SupabaseDishPhotoError';
  }
}

function requireData<T>(result: { data: T | null; error: unknown }, message: string): T {
  if (result.error || result.data === null) throw new SupabaseDishServiceError(message, result.error);
  return result.data;
}

function pageRange({ offset = 0, limit = 50 }: DishPage): [number, number] {
  const last = offset + limit - 1;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100
    || !Number.isSafeInteger(last)) {
    throw new RangeError('Укажіть коректне зміщення та від 1 до 100 оголошень на сторінку.');
  }
  return [offset, last];
}

async function signedRequest(client: SupabaseClient): Promise<SignedRequest> {
  // Keep each mutation sequence on one session. PostgreSQL and Storage check its authority.
  const { data, error } = await client.auth.getSession();
  if (error || !data.session) throw new SupabaseDishServiceError('Увійдіть, щоб виконати цю дію.', error);
  return { client, authorization: `Bearer ${data.session.access_token}`, userId: data.session.user.id };
}

async function writeDish(
  { client, authorization }: SignedRequest,
  action: DishStatusAction | 'create' | 'save' | 'delete',
  args: { dish_id?: string; details?: Partial<DishRow>; rejection_reason?: string } = {},
) {
  const result = await client.rpc('write_dish', { action, ...args })
    .setHeader('Authorization', authorization).single<DishRow>();
  return fromDishRow(requireData(result, 'Не вдалося змінити оголошення.'));
}

async function writePhoto(
  { client, authorization }: SignedRequest,
  action: 'add' | 'confirm' | 'remove',
  dishId: string,
  args: { photo_id?: string; photo_position?: number },
) {
  const result = await client.rpc('write_dish_photo', { action, dish_id: dishId, ...args })
    .setHeader('Authorization', authorization).single<DishPhotoRow>();
  return fromDishPhotoRow(requireData(result, 'Не вдалося змінити фотографію.'));
}

async function deleteObject({ client, authorization }: SignedRequest, photo: SupabaseDishPhoto) {
  if (!photo.removedAt) throw new SupabaseDishServiceError('Спочатку від’єднайте фото від оголошення.');
  try {
    const result = await client.storage.from(bucket).setHeader('Authorization', authorization)
      .remove([photo.storagePath]);
    requireData(result, 'Не вдалося видалити файл.');
  } catch (error) {
    throw new SupabaseDishPhotoError('delete', photo, error);
  }
}

export function createSupabaseDishService(getClient: () => SupabaseClient = getSupabaseClient) {
  async function downloadPhoto(photo: Pick<SupabaseDishPhoto, 'storagePath'>, signal?: AbortSignal): Promise<Blob> {
    const result = await getClient().storage.from(bucket).download(photo.storagePath, {}, { cache: 'no-store', signal });
    return requireData(result, 'Не вдалося отримати фотографію.');
  }

  return {
    async listCatalog(page: DishPage = {}, signal?: AbortSignal) {
      const query = getClient().from('catalog_dishes').select(dishSelection)
        .order('created_at', { ascending: false }).order('id').order('position', { referencedTable: 'dish_photos' })
        .range(...pageRange(page));
      const result = await (signal ? query.abortSignal(signal) : query).overrideTypes<DishWithPhotosRow[], { merge: false }>();
      return requireData(result, 'Не вдалося отримати каталог.').map(fromDishWithPhotosRow);
    },

    async getPublicById(dishId: string, signal?: AbortSignal) {
      const query = getClient().from('catalog_dishes').select(dishSelection)
        .eq('id', dishId).order('position', { referencedTable: 'dish_photos' });
      const result = await (signal ? query.abortSignal(signal) : query).maybeSingle<DishWithPhotosRow>();
      if (result.error) throw new SupabaseDishServiceError('Не вдалося отримати оголошення.', result.error);
      return result.data ? fromDishWithPhotosRow(result.data) : null;
    },

    async getById(dishId: string) {
      const result = await getClient().from('dishes').select(dishSelection)
        .eq('id', dishId).order('position', { referencedTable: 'dish_photos' }).maybeSingle<DishWithPhotosRow>();
      if (result.error) throw new SupabaseDishServiceError('Не вдалося отримати оголошення.', result.error);
      return result.data ? fromDishWithPhotosRow(result.data) : null;
    },

    async listMine(page: DishPage = {}) {
      const { client, authorization, userId } = await signedRequest(getClient());
      const result = await client.from('dishes').select(dishSelection).eq('owner_id', userId)
        .order('created_at', { ascending: false }).order('id').order('position', { referencedTable: 'dish_photos' })
        .range(...pageRange(page)).setHeader('Authorization', authorization)
        .overrideTypes<DishWithPhotosRow[], { merge: false }>();
      return requireData(result, 'Не вдалося отримати ваші оголошення.').map(fromDishWithPhotosRow);
    },

    async createDraft(input: SupabaseDishInput = {}) {
      return writeDish(await signedRequest(getClient()), 'create', { details: toDishDetails(input) });
    },

    async saveDraft(dishId: string, input: SupabaseDishInput) {
      return writeDish(await signedRequest(getClient()), 'save', { dish_id: dishId, details: toDishDetails(input) });
    },

    async setStatus(dishId: string, action: DishStatusAction, rejectionReason?: string) {
      return writeDish(await signedRequest(getClient()), action, { dish_id: dishId, rejection_reason: rejectionReason });
    },

    async archive(dishId: string) {
      return writeDish(await signedRequest(getClient()), 'delete', { dish_id: dishId });
    },

    async uploadPhoto(dishId: string, position: number, file: Blob) {
      if (!Number.isInteger(position) || position < 0 || position >= 5) {
        throw new RangeError('Для оголошення доступно п’ять позицій фотографій.');
      }
      if (!photoTypes.has(file.type) || file.size < 1 || file.size > 1_000_000) {
        throw new TypeError('Оберіть фото JPEG, PNG або WebP розміром до 1 МБ.');
      }
      const request = await signedRequest(getClient());
      const reservation = await writePhoto(request, 'add', dishId, { photo_position: position });
      try {
        const uploaded = await request.client.storage.from(bucket).setHeader('Authorization', request.authorization)
          .upload(reservation.storagePath, file, { contentType: file.type, upsert: false, cacheControl: '0' });
        requireData(uploaded, 'Не вдалося завантажити файл.');
      } catch (error) {
        throw new SupabaseDishPhotoError('upload', reservation, error);
      }
      try {
        return await writePhoto(request, 'confirm', reservation.dishId, { photo_id: reservation.id });
      } catch (error) {
        throw new SupabaseDishPhotoError('confirm', reservation, error);
      }
    },

    async confirmPhoto(dishId: string, photoId: string) {
      return writePhoto(await signedRequest(getClient()), 'confirm', dishId, { photo_id: photoId });
    },

    downloadPhoto,

    async createPhotoUrl(photo: Pick<SupabaseDishPhoto, 'storagePath'>, signal?: AbortSignal) {
      const file = await downloadPhoto(photo, signal);
      signal?.throwIfAborted();
      const url = URL.createObjectURL(file);
      return { url, revoke: () => URL.revokeObjectURL(url) };
    },

    async deletePhoto(dishId: string, photoId: string) {
      const request = await signedRequest(getClient());
      const detached = await writePhoto(request, 'remove', dishId, { photo_id: photoId });
      await deleteObject(request, detached);
    },

    async deleteDetachedPhoto(photo: SupabaseDishPhoto) {
      await deleteObject(await signedRequest(getClient()), photo);
    },
  };
}

export const supabaseDishService = createSupabaseDishService();
