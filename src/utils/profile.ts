import type { ProfileInput, ProfileLocation, User } from '../types/user';
import { formatAddress, isPostalAddress } from './address';
import { isGeoPoint } from './dishGeo';

export const MAX_BIO_LENGTH = 1024;

export function profileName(user: Pick<User, 'name' | 'firstName' | 'lastName'>) {
  if (user.firstName?.trim()) return { firstName: user.firstName, lastName: user.lastName ?? '' };
  const [firstName = '', ...surname] = user.name.trim().split(/\s+/);
  return { firstName, lastName: surname.join(' ') };
}

export function isProfileLocation(value: unknown): value is ProfileLocation {
  if (!isGeoPoint(value)) return false;
  const { address, source, accuracy } = value as Partial<ProfileLocation>;
  return (source === 'manual' || source === 'gps') &&
    (accuracy === undefined || (Number.isFinite(accuracy) && accuracy >= 0)) &&
    (typeof address === 'string' ? Boolean(address.trim()) : isPostalAddress(address) && Boolean(formatAddress(address)));
}

export function getProfileErrors(input: ProfileInput) {
  return {
    firstName: input.firstName.trim() ? undefined : 'Вкажіть ім’я.',
    bio: input.bio.length > MAX_BIO_LENGTH ? `Скоротіть опис до ${MAX_BIO_LENGTH} символів.` : undefined,
    location: input.profileLocation === null || isProfileLocation(input.profileLocation)
      ? undefined : 'Підтвердьте місцезнаходження.',
  };
}
