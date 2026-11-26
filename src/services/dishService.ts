import { MOCK_DISHES } from '../data/mockDishes';
import { Dish, DishActionResult, DishInput, DishStatus } from '../types/dish';
import { User } from '../types/user';
import { getExpirationInfo } from '../utils/expiration';
import { storageService } from './storageService';
import { authService } from './authService';
import { isGeoPoint, verifiedDemoPoint } from '../utils/dishGeo';
import { isPostalAddress } from '../utils/address';
import { dishPublicCodeAllocator, isDishPublicCode } from '../utils/dishPublicCode';

export const DISHES_STORAGE_KEY = 'food_sharing_dishes_v1';

const VALID_STATUSES: DishStatus[] = ['draft', 'pending', 'published', 'paused', 'rejected'];

type StoredDish = Record<string, unknown> & { id: string; title: string };

function isStoredDish(raw: unknown): raw is StoredDish {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Record<string, unknown>;
  return typeof item.id === 'string' && typeof item.title === 'string';
}

const normalizeDish = (item: StoredDish, names: ReadonlyMap<string, string>): Dish => {
  const sellerObj = (item.seller && typeof item.seller === 'object'
    ? item.seller
    : {}) as Record<string, unknown>;

  const ownerId =
    typeof item.ownerId === 'string' && item.ownerId.trim()
      ? item.ownerId
      : typeof sellerObj.id === 'string' && sellerObj.id.trim()
        ? sellerObj.id
        : 'legacy-cook';

  const status: DishStatus =
    typeof item.status === 'string' && VALID_STATUSES.includes(item.status as DishStatus)
      ? (item.status as DishStatus)
      : 'published';

  // Лише для чотирьох відомих демозаписів зі старою адресою додаємо перевірені координати.
  const oldAddress = typeof item.location === 'string' ? item.location : '';
  const coordinates = isGeoPoint({ latitude: item.latitude, longitude: item.longitude })
    ? { latitude: item.latitude as number, longitude: item.longitude as number }
    : verifiedDemoPoint(item.id, oldAddress);

  return {
    id: item.id,
    publicCode: isDishPublicCode(item.publicCode) ? item.publicCode : undefined,
    ownerId,
    title: item.title,
    description: typeof item.description === 'string' ? item.description : '',
    category: typeof item.category === 'string' ? item.category : 'Інше',
    ingredients: Array.isArray(item.ingredients)
      ? item.ingredients.filter((x): x is string => typeof x === 'string')
      : [],
    allergens: Array.isArray(item.allergens)
      ? item.allergens.filter((x): x is string => typeof x === 'string')
      : [],
    portionsAvailable: typeof item.portionsAvailable === 'number' ? item.portionsAvailable : 0,
    price: typeof item.price === 'number' ? item.price : 0,
    isFree: Boolean(item.isFree),
    location: oldAddress,
    pickupAddress: isPostalAddress(item.pickupAddress) ? item.pickupAddress : undefined,
    latitude: coordinates?.latitude ?? null,
    longitude: coordinates?.longitude ?? null,
    imageUrl: typeof item.imageUrl === 'string' ? item.imageUrl : (Array.isArray(item.imageUrls) && typeof item.imageUrls[0] === 'string' ? item.imageUrls[0] : ''),
    imageUrls: Array.isArray(item.imageUrls)
      ? item.imageUrls.filter((x): x is string => typeof x === 'string')
      : (typeof item.imageUrl === 'string' && item.imageUrl.trim() ? [item.imageUrl] : []),
    expiresAt: typeof item.expiresAt === 'string' ? item.expiresAt : new Date().toISOString(),
    status,
    seller: {
      id: typeof sellerObj.id === 'string' ? sellerObj.id : ownerId,
      name: names.get(ownerId) ?? (typeof sellerObj.name === 'string' ? sellerObj.name : 'Кухар'),
      district: typeof sellerObj.district === 'string' ? sellerObj.district : undefined,
      rating: typeof sellerObj.rating === 'number' ? sellerObj.rating : undefined,
      reviewsCount: typeof sellerObj.reviewsCount === 'number' ? sellerObj.reviewsCount : undefined,
    },
    createdAt: typeof item.createdAt === 'string' ? item.createdAt : new Date().toISOString(),
    updatedAt: typeof item.updatedAt === 'string' ? item.updatedAt : undefined,
  };
};

const readAllDishes = (): Dish[] => {
  const names = authService.getPublicDisplayNames();
  const stored = storageService.get<unknown>(DISHES_STORAGE_KEY, null);
  const source: unknown[] = Array.isArray(stored) ? stored : MOCK_DISHES;
  const allocate = dishPublicCodeAllocator(source.filter(isStoredDish).map(item => item.publicCode));
  const claimed = new Set<string>();
  const changed = new Set<number>();
  const migrated = source.map((item, index) => {
    if (!isStoredDish(item)) return item;
    if (isDishPublicCode(item.publicCode) && !claimed.has(item.publicCode)) {
      claimed.add(item.publicCode);
      return item;
    }
    changed.add(index);
    return { ...item, publicCode: allocate() };
  });

  if (changed.size || !Array.isArray(stored)) {
    if (!storageService.set(DISHES_STORAGE_KEY, migrated)) {
      return source.flatMap((item, index) => isStoredDish(item)
        ? [normalizeDish(changed.has(index) ? { ...item, publicCode: undefined } : item, names)] : []);
    }
  }
  return migrated.filter(isStoredDish).map(item => normalizeDish(item, names));
};

const generateDishId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `dish-${crypto.randomUUID()}`;
  }
  return `dish-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
};

/** Єдина схема валідації для сервісу й підказок під полями у формах. */
export const getDishImages = (input: Pick<DishInput, 'imageUrl' | 'imageUrls'>): string[] =>
  input.imageUrls !== undefined ? input.imageUrls.filter(Boolean) : (input.imageUrl.trim() ? [input.imageUrl.trim()] : []);

export const hasDraftContent = (input: DishInput): boolean =>
  Boolean(input.title.trim() || input.description.trim() || input.category.trim() ||
    input.ingredients.length || input.allergens.length || input.location.trim() ||
    getDishImages(input).length || input.portionsAvailable > 0 || input.price > 0 ||
    input.isFree || input.expiresAt.trim() ||
    isGeoPoint({ latitude: input.latitude, longitude: input.longitude }));

export const getDishInputErrors = (
  input: DishInput,
  nowMs: number = Date.now(),
): Record<string, string> => {
  const errors: Record<string, string> = {};
  if (!input.title.trim()) errors.title = 'Вкажіть назву страви.';
  if (!input.description.trim()) errors.description = 'Додайте опис страви.';
  if (!input.category.trim()) errors.category = 'Оберіть категорію.';
  if (!input.ingredients.some(i => i.trim())) errors.ingredients = 'Вкажіть хоча б один інгредієнт.';
  if (!Number.isInteger(input.portionsAvailable) || input.portionsAvailable < 1) {
    errors.portionsAvailable = 'Кількість порцій має бути цілим числом не менше 1.';
  }
  if (!input.isFree && (!Number.isFinite(input.price) || input.price <= 0)) {
    errors.price = 'Для платної пропозиції ціна має бути більшою за нуль.';
  }
  if (!input.location.trim()) errors.location = 'Вкажіть адресу отримання.';
  else if (!isGeoPoint({ latitude: input.latitude, longitude: input.longitude })) {
    errors.location = 'Підтвердьте місцезнаходження на мапі, щоб опублікувати оголошення.';
  }
  const images = getDishImages(input);
  if (!images.length) errors.imageUrls = 'Додайте хоча б одну фотографію страви.';
  else if (images.length > 5) errors.imageUrls = 'Можна додати не більше 5 фотографій.';
  else for (const picture of images) {
    if (picture.startsWith('data:')) {
      if (!/^data:image\/(?:png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/i.test(picture) || picture.length > 1_500_000) {
        errors.imageUrls = 'Фотографія має бути JPG, PNG або WebP розміром до 1 МБ.';
        break;
      }
    } else {
      try {
        const parsedUrl = new URL(picture);
        if (!['http:', 'https:'].includes(parsedUrl.protocol)) throw Error('protocol');
      } catch { errors.imageUrls = 'Вкажіть коректне посилання на фотографію.'; break; }
    }
  }
  const expiresMs = new Date(input.expiresAt).getTime();
  if (!input.expiresAt || !Number.isFinite(expiresMs) || expiresMs <= nowMs) {
    errors.expiresAt = 'Вкажіть майбутню дату та час завершення терміну придатності.';
  }
  return errors;
};

export const validateDishInput = (
  input: DishInput,
  nowMs: number = Date.now(),
): string | null => Object.values(getDishInputErrors(input, nowMs))[0] ?? null;

export const dishService = {
  isExpired(expiresAt: string, nowMs: number = Date.now()): boolean {
    return getExpirationInfo(expiresAt, nowMs).isExpired;
  },

  isBookable(dish: Dish, nowMs: number = Date.now()): boolean {
    return (
      dish.status === 'published' &&
      dish.portionsAvailable > 0 &&
      !this.isExpired(dish.expiresAt, nowMs)
    );
  },

  getAll(): Dish[] {
    return readAllDishes();
  },

  /** Каталог для покупців: лише опубліковані, доступні та непрострочені страви */
  getCatalogDishes(nowMs: number = Date.now()): Dish[] {
    return readAllDishes().filter((dish) => this.isBookable(dish, nowMs));
  },

  getById(id: string): Dish | undefined {
    return readAllDishes().find((d) => d.id === id);
  },

  getByOwnerId(ownerId: string): Dish[] {
    return readAllDishes()
      .filter((d) => d.ownerId === ownerId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  },

  createDish(
    user: User | null,
    input: DishInput,
    targetStatus: 'draft' | 'pending' = 'pending',
    nowMs: number = Date.now(),
  ): DishActionResult {
    if (!user) {
      return { ok: false, error: 'Необхідно авторизуватися.' };
    }
    if (user.role !== 'cook') {
      return { ok: false, error: 'Створювати оголошення можуть лише користувачі з роллю «Кухар».' };
    }

    const validationError = targetStatus === 'draft'
      ? (hasDraftContent(input) ? null : 'Заповніть хоча б одне поле, щоб зберегти чернетку.')
      : validateDishInput(input, nowMs);
    if (validationError) {
      return { ok: false, error: validationError };
    }

    const nowIso = new Date(nowMs).toISOString();
    const dishes = readAllDishes();
    const allocate = dishPublicCodeAllocator(dishes.map(dish => dish.publicCode));
    const newDish: Dish = {
      id: generateDishId(),
      publicCode: allocate(),
      ownerId: user.id,
      title: input.title.trim(),
      description: input.description.trim(),
      category: input.category.trim(),
      ingredients: input.ingredients.map((i) => i.trim()).filter(Boolean),
      allergens: input.allergens.map((a) => a.trim()).filter(Boolean),
      portionsAvailable: input.portionsAvailable,
      price: input.isFree ? 0 : input.price,
      isFree: input.isFree,
      location: input.location.trim(),
      pickupAddress: input.pickupAddress,
      latitude: isGeoPoint({ latitude: input.latitude, longitude: input.longitude }) ? input.latitude! : null,
      longitude: isGeoPoint({ latitude: input.latitude, longitude: input.longitude }) ? input.longitude! : null,
      imageUrl: getDishImages(input)[0] || '',
      imageUrls: getDishImages(input),
      expiresAt: input.expiresAt && Number.isFinite(new Date(input.expiresAt).getTime())
        ? new Date(input.expiresAt).toISOString() : '',
      status: targetStatus,
      seller: {
        id: user.id,
        name: user.name,
        district: user.district,
      },
      createdAt: nowIso,
      updatedAt: nowIso,
    };

    const saved = storageService.set(DISHES_STORAGE_KEY, [newDish, ...dishes]);
    if (!saved) {
      return { ok: false, error: 'Не вдалося зберегти оголошення.' };
    }

    return { ok: true, dish: newDish };
  },

  updateDish(
    user: User | null,
    dishId: string,
    input: DishInput,
    targetStatus?: 'draft' | 'pending',
    nowMs: number = Date.now(),
  ): DishActionResult {
    if (!user) {
      return { ok: false, error: 'Необхідно авторизуватися.' };
    }
    if (user.role !== 'cook') {
      return { ok: false, error: 'Редагувати оголошення можуть лише користувачі з роллю «Кухар».' };
    }

    const dishes = readAllDishes();
    const index = dishes.findIndex((d) => d.id === dishId);
    if (index === -1) {
      return { ok: false, error: 'Оголошення не знайдено.' };
    }

    const existing = dishes[index];
    if (existing.ownerId !== user.id) {
      return { ok: false, error: 'Ви не можете редагувати чуже оголошення.' };
    }

    const validationError = targetStatus === 'draft'
      ? (hasDraftContent(input) ? null : 'Заповніть хоча б одне поле, щоб зберегти чернетку.')
      : validateDishInput(input, nowMs);
    if (validationError) {
      return { ok: false, error: validationError };
    }

    const updated: Dish = {
      ...existing,
      title: input.title.trim(),
      description: input.description.trim(),
      category: input.category.trim(),
      ingredients: input.ingredients.map((i) => i.trim()).filter(Boolean),
      allergens: input.allergens.map((a) => a.trim()).filter(Boolean),
      portionsAvailable: input.portionsAvailable,
      price: input.isFree ? 0 : input.price,
      isFree: input.isFree,
      location: input.location.trim(),
      pickupAddress: input.pickupAddress ?? (input.location.trim() === existing.location ? existing.pickupAddress : undefined),
      latitude: isGeoPoint({ latitude: input.latitude, longitude: input.longitude }) ? input.latitude! : null,
      longitude: isGeoPoint({ latitude: input.latitude, longitude: input.longitude }) ? input.longitude! : null,
      imageUrl: getDishImages(input)[0] || '',
      imageUrls: getDishImages(input),
      expiresAt: input.expiresAt && Number.isFinite(new Date(input.expiresAt).getTime())
        ? new Date(input.expiresAt).toISOString() : '',
      status: targetStatus ?? existing.status,
      updatedAt: new Date(nowMs).toISOString(),
    };

    const next = [...dishes];
    next[index] = updated;

    const saved = storageService.set(DISHES_STORAGE_KEY, next);
    if (!saved) {
      return { ok: false, error: 'Не вдалося зберегти зміни.' };
    }

    return { ok: true, dish: updated };
  },

  pauseDish(user: User | null, dishId: string): DishActionResult {
    return this.changeStatusByOwner(user, dishId, 'published', 'paused');
  },

  resumeDish(user: User | null, dishId: string): DishActionResult {
    return this.changeStatusByOwner(user, dishId, 'paused', 'published');
  },

  submitDraft(user: User | null, dishId: string): DishActionResult {
    return this.changeStatusByOwner(user, dishId, 'draft', 'pending');
  },

  changeStatusByOwner(
    user: User | null,
    dishId: string,
    expectedCurrentStatus: DishStatus,
    nextStatus: DishStatus,
  ): DishActionResult {
    if (!user) {
      return { ok: false, error: 'Необхідно авторизуватися.' };
    }
    if (user.role !== 'cook') {
      return { ok: false, error: 'Змінювати статус можуть лише користувачі з роллю «Кухар».' };
    }

    const dishes = readAllDishes();
    const index = dishes.findIndex((d) => d.id === dishId);
    if (index === -1) {
      return { ok: false, error: 'Оголошення не знайдено.' };
    }

    const target = dishes[index];
    if (target.ownerId !== user.id) {
      return { ok: false, error: 'У вас немає прав для зміни статусу чужого оголошення.' };
    }

    if (expectedCurrentStatus === 'draft' && nextStatus === 'pending') {
      const error = validateDishInput(target);
      if (error) return { ok: false, error: `Доповніть чернетку перед публікацією: ${error}` };
    }

    if (target.status !== expectedCurrentStatus) {
      return {
        ok: false,
        error: `Неможливо перевести оголошення зі статусу «${target.status}» у «${nextStatus}».`,
      };
    }

    const updated: Dish = {
      ...target,
      status: nextStatus,
      updatedAt: new Date().toISOString(),
    };

    const next = [...dishes];
    next[index] = updated;

    const saved = storageService.set(DISHES_STORAGE_KEY, next);
    if (!saved) {
      return { ok: false, error: 'Не вдалося оновити статус оголошення.' };
    }

    return { ok: true, dish: updated };
  },

  adjustPortions(dishId: string, delta: number): Dish | null {
    const dishes = readAllDishes();
    const index = dishes.findIndex((d) => d.id === dishId);
    if (index === -1) return null;

    const target = dishes[index];
    const nextPortions = target.portionsAvailable + delta;
    if (nextPortions < 0) return null;

    const updated: Dish = {
      ...target,
      portionsAvailable: nextPortions,
      updatedAt: new Date().toISOString(),
    };

    const next = [...dishes];
    next[index] = updated;

    const saved = storageService.set(DISHES_STORAGE_KEY, next);
    return saved ? updated : null;
  },
};
