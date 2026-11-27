import type { PostalAddress } from '../types/address';
import type { Dish, DishInput, DishStatus } from '../types/dish';

// Seller profiles and ratings are separate from the dish schema. Private photos use explicit Storage reads.
export type SupabaseDish = Omit<Dish, 'seller' | 'imageUrl' | 'imageUrls' | 'publicCode' | 'expiresAt' | 'updatedAt'> & {
  publicCode: string;
  expiresAt: string | null;
  updatedAt: string;
  deletedAt: string | null;
  moderationReason: string | null;
};

export interface SupabaseDishPhoto {
  id: string;
  dishId: string;
  position: number;
  storagePath: string;
  uploadedAt: string | null;
  createdAt: string;
  removedAt: string | null;
}

export type SupabaseDishWithPhotos = SupabaseDish & { photos: SupabaseDishPhoto[] };

// A missing field keeps its value on save. Explicit nulls clear optional server fields.
export type SupabaseDishInput = Partial<Omit<DishInput, 'imageUrl' | 'imageUrls' | 'pickupAddress' | 'expiresAt'>> & {
  pickupAddress?: PostalAddress | null;
  expiresAt?: string | null;
};

export interface DishRow {
  id: string;
  public_code: string;
  owner_id: string;
  title: string;
  description: string;
  category: string;
  ingredients: string[];
  allergens: string[];
  portions_available: number;
  price: number;
  is_free: boolean;
  location: string;
  pickup_address: PostalAddress | null;
  latitude: number | null;
  longitude: number | null;
  expires_at: string | null;
  status: DishStatus;
  moderation_reason: string | null;
  created_at: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface DishPhotoRow {
  id: string;
  dish_id: string;
  position: number;
  storage_path: string;
  uploaded_at: string | null;
  created_at: string;
  removed_at: string | null;
}

export type DishWithPhotosRow = DishRow & { dish_photos: DishPhotoRow[] };

export function fromDishRow(row: DishRow): SupabaseDish {
  return {
    id: row.id,
    publicCode: row.public_code,
    ownerId: row.owner_id,
    title: row.title,
    description: row.description,
    category: row.category,
    ingredients: row.ingredients,
    allergens: row.allergens,
    portionsAvailable: row.portions_available,
    price: row.price,
    isFree: row.is_free,
    location: row.location,
    pickupAddress: row.pickup_address ?? undefined,
    latitude: row.latitude,
    longitude: row.longitude,
    expiresAt: row.expires_at,
    status: row.status,
    moderationReason: row.moderation_reason,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    deletedAt: row.deleted_at,
  };
}

export function fromDishPhotoRow(row: DishPhotoRow): SupabaseDishPhoto {
  return {
    id: row.id,
    dishId: row.dish_id,
    position: row.position,
    storagePath: row.storage_path,
    uploadedAt: row.uploaded_at,
    createdAt: row.created_at,
    removedAt: row.removed_at,
  };
}

export function fromDishWithPhotosRow(row: DishWithPhotosRow): SupabaseDishWithPhotos {
  return { ...fromDishRow(row), photos: row.dish_photos.map(fromDishPhotoRow) };
}

export function toDishDetails(input: SupabaseDishInput): Partial<DishRow> {
  if ('imageUrl' in input || 'imageUrls' in input) {
    throw new TypeError('Передавайте фотографії окремо через Supabase Storage.');
  }
  const details = {
    title: input.title,
    description: input.description,
    category: input.category,
    ingredients: input.ingredients,
    allergens: input.allergens,
    portions_available: input.portionsAvailable,
    price: input.price,
    is_free: input.isFree,
    location: input.location,
    pickup_address: input.pickupAddress,
    latitude: input.latitude,
    longitude: input.longitude,
    expires_at: input.expiresAt === '' ? null : input.expiresAt,
  };
  return Object.fromEntries(Object.entries(details).filter(([, value]) => value !== undefined));
}
