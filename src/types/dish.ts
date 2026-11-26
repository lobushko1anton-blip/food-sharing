import type { PostalAddress } from './address';

export type DishStatus = 'draft' | 'pending' | 'published' | 'paused' | 'rejected';

export interface DishSeller {
  id: string;
  name: string;
  district?: string;
  rating?: number;
  reviewsCount?: number;
}

export interface Dish {
  id: string;
  publicCode?: string;
  ownerId: string;
  title: string;
  description: string;
  category: string;
  ingredients: string[];
  allergens: string[];
  portionsAvailable: number;
  price: number;
  isFree: boolean;
  location: string;
  pickupAddress?: PostalAddress;
  latitude?: number | null;
  longitude?: number | null;
  imageUrl: string;
  imageUrls?: string[];
  expiresAt: string;
  status: DishStatus;
  seller: DishSeller;
  createdAt: string;
  updatedAt?: string;
}

export interface DishInput {
  title: string;
  description: string;
  category: string;
  ingredients: string[];
  allergens: string[];
  portionsAvailable: number;
  price: number;
  isFree: boolean;
  location: string;
  pickupAddress?: PostalAddress;
  latitude?: number | null;
  longitude?: number | null;
  imageUrl: string;
  imageUrls?: string[];
  expiresAt: string;
}

export interface DishActionResult {
  ok: boolean;
  dish?: Dish;
  error?: string;
}
