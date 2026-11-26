import { useState } from 'react';
import type { Dish } from '../types/dish';
import type { PostalAddress } from '../types/address';
import type { ProfileLocation } from '../types/user';
import { isGeoPoint, type GeoPoint } from '../utils/dishGeo';
import type { LocationFix } from '../utils/mapSession';
import { editablePickupAddress, pickupAddressForPoint } from '../utils/pickupLocation';
import { useLocationPicker } from './useLocationSelection';

type PickupData = Pick<Dish, 'location' | 'pickupAddress' | 'latitude' | 'longitude'> & Partial<Pick<LocationFix, 'source' | 'accuracy'>>;
type SavedPickup = { location: string; pickupAddress?: PostalAddress; point: Omit<LocationFix, 'address'> | null };

export function useDishPickup(dish?: PickupData, suggested?: ProfileLocation | null) {
  const [saved, setSaved] = useState<SavedPickup>(() => ({
    location: dish?.location ?? '',
    pickupAddress: dish?.pickupAddress,
    point: dish?.location.trim() && isGeoPoint(dish)
      ? { latitude: dish.latitude, longitude: dish.longitude, source: dish.source ?? 'manual', accuracy: dish.accuracy } : null,
  }));
  const [draft, setDraft] = useState<{ text: string; search: boolean } | null>(null);
  const [open, setOpen] = useState(false);
  const [validationAttempt, setValidationAttempt] = useState(0);
  const [previewPoint, setPreviewPoint] = useState<GeoPoint | null>(null);
  const savePoint = (fix: LocationFix, fallback: string) => {
    const address = pickupAddressForPoint(fix.address, fallback);
    if (!address) return;
    const { latitude, longitude, source, accuracy } = fix;
    setSaved({ ...address, point: { latitude, longitude, source, accuracy } });
    setDraft(null);
    setPreviewPoint(null);
    setOpen(false);
  };
  const selection = useLocationPicker({
    search: { enabled: open && draft?.search === true, query: draft?.text ?? '' },
    confirmationLabel: 'Підтвердити точку',
    onCandidate: () => setDraft(current => ({ text: detectedAddress ? '' : current?.text ?? '', search: false })),
    onPreview: setPreviewPoint,
    onConfirm: fix => savePoint(fix, draft?.text ?? ''),
  });
  const { candidate } = selection;
  const offeredPoint = !draft && !saved.location ? suggested ?? null : null;
  const pendingPoint = candidate ?? offeredPoint;
  const offeredAddress = offeredPoint && pickupAddressForPoint(offeredPoint.address, '');
  const detectedAddress = candidate ? pickupAddressForPoint(candidate.address, '') : null;
  const needsAddress = Boolean(candidate && candidate.address !== undefined && !detectedAddress);
  const addressText = draft ? detectedAddress?.location ?? draft.text
    : offeredAddress?.location ?? editablePickupAddress(saved.location, saved.pickupAddress);
  const confirmedPoint = draft ? null : saved.point;

  const editAddress = (text: string) => {
    if (text === addressText) return;
    selection.updateAddressQuery(text);
    // Під час ручного введення адреси для точки без результату геокодування зберігаємо її маркер.
    if (!needsAddress) selection.discardCandidate();
    setDraft({ text, search: true });
    setOpen(true);
  };
  const cancel = () => {
    selection.reset();
    setDraft(null);
    setPreviewPoint(null);
    setOpen(false);
  };
  const clear = () => {
    cancel();
    setSaved({ location: '', point: null });
  };
  const startPicking = () => {
    if (selection.pickOnMap) {
      selection.togglePointPicking();
      return;
    }
    setDraft(current => current && { ...current, search: false });
    selection.startPointPicking();
  };
  const canConfirm = !selection.locating && !selection.pickOnMap
    && Boolean(confirmedPoint || offeredAddress || (candidate && pickupAddressForPoint(candidate.address, draft?.text ?? '')));
  const confirmationError = pendingPoint
    ? needsAddress && !canConfirm
      ? 'Введіть адресу вибраної точки, потім натисніть «Підтвердити точку».'
      : 'Натисніть «Підтвердити точку», щоб зберегти місцезнаходження.'
    : 'Виберіть адресу з підказок або позначте точку на мапі, потім підтвердьте її.';
  const requestConfirmation = () => {
    setOpen(true);
    setValidationAttempt(attempt => attempt + 1);
  };
  const confirm = () => {
    if (!canConfirm) return;
    if (candidate) selection.confirmLocation();
    else if (offeredPoint) {
      savePoint(offeredPoint, '');
      selection.reset();
    }
    else cancel();
  };

  return {
    selection, addressText, editAddress, open, openPicker: () => setOpen(true), cancel, clear, confirm, canConfirm, startPicking,
    confirmedPoint, offeredPoint, pendingPoint, needsConfirmation: Boolean(draft || offeredPoint),
    confirmationError, requestConfirmation, validationAttempt,
    confirmedLocation: confirmedPoint ? { ...confirmedPoint, address: saved.pickupAddress ?? saved.location } : null,
    initialPoint: saved.point ?? offeredPoint, previewPoint, needsAddress,
    payload: {
      location: draft ? addressText : saved.location,
      pickupAddress: draft ? undefined : saved.pickupAddress,
      latitude: confirmedPoint?.latitude ?? null,
      longitude: confirmedPoint?.longitude ?? null,
    },
  };
}
