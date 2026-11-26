import type { PostalAddress } from '../types/address';
import { formatAddress } from './address';
import type { LocationFix } from './mapSession';

export function editablePickupAddress(location: string, pickupAddress?: PostalAddress): string {
  return (pickupAddress && formatAddress(pickupAddress)) || formatAddress(location) || location;
}

export function pickupAddressForPoint(address: LocationFix['address'], fallback: string): {
  location: string;
  pickupAddress?: PostalAddress;
} | null {
  if (address === undefined) return null;
  const short = address ? formatAddress(address) : '';
  if (short) return { location: short, pickupAddress: typeof address === 'object' ? address ?? undefined : undefined };
  return fallback.trim() ? { location: fallback.trim() } : null;
}
