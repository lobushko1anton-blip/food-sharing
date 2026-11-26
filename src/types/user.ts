import type { LocationFix } from '../utils/mapSession';

export type UserRole = 'buyer' | 'cook' | 'moderator';
export type RegisterableRole = 'buyer' | 'cook';

export interface User {
  id: string;
  name: string;
  email: string;
  role: UserRole;
  avatarUrl?: string;
  district: string;
  firstName?: string;
  lastName?: string;
  bio?: string;
  profileLocation?: ProfileLocation | null;
}

export type ProfileLocation = LocationFix & { address: NonNullable<LocationFix['address']> };

export type ProfileInput = {
  firstName: string;
  lastName: string;
  bio: string;
  profileLocation: ProfileLocation | null;
};

export interface StoredUser extends User {
  password: string;
}

export interface RegisterPayload {
  name: string;
  email: string;
  password: string;
  confirmPassword: string;
  role: RegisterableRole;
}

export interface AuthResult {
  ok: boolean;
  user?: User;
  error?: string;
}
