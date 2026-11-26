import { useCallback, useEffect, useRef, useState } from 'react';
import { useMapSession } from '../context/MapSessionContext';
import { geocodingService, type GeocodingPlace } from '../services/geocodingService';
import type { PostalAddress } from '../types/address';
import { formatAddress, normalizeAddressQuery } from '../utils/address';
import type { GeoPoint } from '../utils/dishGeo';
import type { LocationFix } from '../utils/mapSession';

const ADDRESS_DEBOUNCE_MS = 650;

export function locationLabel(fix: LocationFix): string {
  if (fix.address === undefined) return 'Визначаємо адресу…';
  return (fix.address && formatAddress(fix.address)) ||
    (fix.source === 'gps' ? 'Координати визначено, адресу не знайдено' : 'Точка, вибрана на мапі');
}

function describeError(error: GeolocationPositionError): string {
  switch (error.code) {
    case 1: return 'Доступ до геолокації заборонено. Введіть адресу або виберіть точку на мапі.';
    case 2: return 'Не вдалося отримати координати пристрою. Спробуйте вказати адресу вручну.';
    case 3: return 'Час визначення геолокації минув. Спробуйте ще раз або вкажіть адресу вручну.';
    default: return 'Не вдалося визначити місцезнаходження. Скористайтеся ручним вибором.';
  }
}

type PickerOptions = {
  savedLocation?: LocationFix | null;
  startPicking?: boolean;
  confirmGps?: boolean;
  confirmationLabel?: string;
  search?: { query: string; enabled: boolean };
  onCandidate?: () => void;
  onPreview?: (point: GeoPoint) => void;
  onConfirm: (fix: LocationFix) => void;
  onSavedAddress?: (previous: LocationFix, resolved: LocationFix) => void;
};

export function useLocationPicker({ savedLocation, startPicking = false,
  confirmGps = false, confirmationLabel = 'Підтвердити місцезнаходження',
  search, onCandidate, onPreview, onConfirm, onSavedAddress }: PickerOptions) {
  const [candidate, setCandidate] = useState<LocationFix | null>(null);
  const [locating, setLocating] = useState(false);
  const [geoError, setGeoError] = useState('');
  const [manualOpen, setManualOpen] = useState(startPicking);
  const [pickOnMap, setPickOnMap] = useState(startPicking);
  const [localQuery, setAddressQuery] = useState('');
  const [searchResults, setSearchResults] = useState<GeocodingPlace[]>([]);
  const [searchBusy, setSearchBusy] = useState(false);
  const [searchMessage, setSearchMessage] = useState('');
  const geolocationRequestId = useRef(0);
  const searchRequest = useRef<AbortController | null>(null);

  useEffect(() => () => { geolocationRequestId.current += 1; }, []);

  const pendingAddress = candidate && candidate.address === undefined ? candidate
    : savedLocation?.address === undefined ? savedLocation : null;
  useEffect(() => {
    if (!pendingAddress) return;
    const controller = new AbortController();
    const applyAddress = (address: PostalAddress | null) => {
      if (controller.signal.aborted) return;
      const resolved = { ...pendingAddress, address };
      setCandidate(current => current === pendingAddress ? resolved : current);
      onSavedAddress?.(pendingAddress, resolved);
    };
    void geocodingService.reverse(pendingAddress, controller.signal).then(applyAddress, () => applyAddress(null));
    return () => controller.abort();
  }, [pendingAddress, onSavedAddress]);

  const addressQuery = search?.query ?? localQuery;
  const searchQuery = normalizeAddressQuery(addressQuery);
  const searchOpen = search?.enabled ?? manualOpen;
  useEffect(() => {
    if (!searchOpen || searchQuery.length < 3) return;
    const controller = new AbortController();
    searchRequest.current = controller;
    const timer = setTimeout(async () => {
      if (controller.signal.aborted) return;
      setSearchBusy(true);
      try {
        const results = await geocodingService.suggest(searchQuery, controller.signal);
        if (controller.signal.aborted) return;
        setSearchResults(results);
        if (!results.length) setSearchMessage('Адресу не знайдено. Уточніть запит або виберіть точку на мапі.');
      } catch (error) {
        if (!controller.signal.aborted) setSearchMessage(error instanceof Error ? error.message : 'Не вдалося виконати пошук. Спробуйте ще раз.');
      } finally {
        if (!controller.signal.aborted) setSearchBusy(false);
      }
    }, ADDRESS_DEBOUNCE_MS);
    return () => {
      clearTimeout(timer);
      controller.abort();
      if (searchRequest.current === controller) searchRequest.current = null;
    };
  }, [searchOpen, searchQuery]);

  const clearAddressResults = () => {
    searchRequest.current?.abort();
    setSearchResults([]);
    setSearchMessage('');
    setSearchBusy(false);
  };
  const updateAddressQuery = (query: string) => {
    if (!search) setAddressQuery(query);
    if (normalizeAddressQuery(query) !== searchQuery) clearAddressResults();
  };
  const toggleManual = () => {
    setManualOpen(!manualOpen);
    setGeoError('');
    if (manualOpen) {
      setAddressQuery('');
      clearAddressResults();
      setPickOnMap(false);
    }
  };
  const togglePointPicking = () => {
    setPickOnMap(value => !value);
    setSearchMessage('');
  };
  const choosePoint = (point: GeoPoint) => {
    cancelLocating();
    setCandidate({ ...point, source: 'manual' });
    onCandidate?.();
    setAddressQuery('');
    clearAddressResults();
    setSearchMessage(`Точку обрано. Натисніть «${confirmationLabel}».`);
    setPickOnMap(false);
    setManualOpen(true);
  };
  const chooseSearchResult = (place: GeocodingPlace) => {
    cancelLocating();
    setCandidate({ latitude: place.latitude, longitude: place.longitude, address: place.address, source: 'manual' });
    onCandidate?.();
    onPreview?.(place);
    setAddressQuery('');
    clearAddressResults();
    setPickOnMap(false);
    setSearchMessage(onPreview ? `Перевірте маркер і натисніть «${confirmationLabel}».` : 'Перевірте адресу та підтвердьте місцезнаходження.');
  };

  function cancelLocating() {
    geolocationRequestId.current += 1;
    setLocating(false);
    setGeoError('');
  }

  const discardCandidate = () => {
    setCandidate(null);
    cancelLocating();
    setPickOnMap(false);
  };
  const reset = () => {
    discardCandidate();
    setAddressQuery('');
    clearAddressResults();
    setManualOpen(false);
  };
  const useFix = (fix: LocationFix) => {
    onConfirm(fix);
    reset();
  };
  const locate = () => {
    if (locating) return;
    setGeoError('');
    if (!navigator.geolocation) {
      setGeoError('Цей браузер не підтримує геолокацію. Введіть адресу або виберіть точку на мапі.');
      setManualOpen(true);
      return;
    }
    setLocating(true);
    const requestId = ++geolocationRequestId.current;
    navigator.geolocation.getCurrentPosition(position => {
      if (geolocationRequestId.current !== requestId) return;
      const { latitude, longitude, accuracy } = position.coords;
      const fix: LocationFix = { latitude, longitude, accuracy, source: 'gps' };
      if (confirmGps) {
        useFix(fix);
      } else {
        setCandidate(fix);
        onCandidate?.();
        onPreview?.(fix);
        cancelLocating();
        setPickOnMap(false);
        setAddressQuery('');
        clearAddressResults();
      }
    }, error => {
      if (geolocationRequestId.current !== requestId) return;
      setLocating(false);
      setGeoError(describeError(error));
      setManualOpen(true);
    }, { enableHighAccuracy: true, timeout: 12_000, maximumAge: 60_000 });
  };
  const confirmLocation = () => {
    if (!candidate) return;
    useFix(candidate);
  };
  const startPointPicking = () => {
    cancelLocating();
    setManualOpen(true);
    setPickOnMap(true);
    setAddressQuery('');
    clearAddressResults();
  };

  return {
    candidate, locating, geoError, manualOpen, pickOnMap, locate, toggleManual, togglePointPicking, startPointPicking,
    choosePoint, addressQuery, searchQuery, updateAddressQuery, searchResults, searchBusy, searchMessage,
    chooseSearchResult, confirmLocation, discardCandidate, reset,
  };
}

export function useLocationSelection(onPreview?: (point: GeoPoint) => void, startPicking = false) {
  const [{ userLocation }, setSession] = useMapSession();
  const onSavedAddress = useCallback((previous: LocationFix, resolved: LocationFix) => {
    setSession(current => current.userLocation === previous ? { ...current, userLocation: resolved } : current);
  }, [setSession]);
  const selection = useLocationPicker({
    savedLocation: userLocation, onPreview, startPicking, confirmGps: true, onSavedAddress,
    onConfirm: fix => setSession(current => ({ ...current, userLocation: fix,
      camera: { center: [fix.latitude, fix.longitude], zoom: 15 } })),
  });
  return { ...selection, userLocation };
}
