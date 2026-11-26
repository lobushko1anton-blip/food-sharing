import type { PostalAddress } from '../types/address';
import { formatAddress, normalizeAddressQuery } from '../utils/address';
import { isGeoPoint, type GeoPoint } from '../utils/dishGeo';
import { geoDistanceKm } from '../utils/mapProjection';

export type GeocodingPlace = {
  id: string;
  address: PostalAddress;
  label: string;
  latitude: number;
  longitude: number;
};

type NominatimItem = {
  place_id: number;
  display_name: string;
  lat: string;
  lon: string;
  address?: {
    road?: string; pedestrian?: string; living_street?: string; house_number?: string;
    city?: string; town?: string; village?: string; hamlet?: string;
  };
};

type PhotonFeature = {
  geometry: { coordinates: [number, number] };
  properties: {
    name?: string; type?: string; osm_key?: string; osm_value?: string;
    street?: string; housenumber?: string; city?: string; town?: string; village?: string; hamlet?: string;
    district?: string; county?: string; state?: string; country?: string; postcode?: string;
    extent?: [number, number, number, number];
  };
};
type PhotonResponse = { features: PhotonFeature[] };

const cache = new Map<string, unknown>();
const MAX_CACHE_ENTRIES = 40;
const MIN_REQUEST_INTERVAL_MS = 1_100;
let lastRequestAt = 0;
// Серіалізуємо запити навіть за одночасного використання сервісу в різних компонентах.
let requestQueue: Promise<void> = Promise.resolve();

const wait = (milliseconds: number) => new Promise<void>(resolve => setTimeout(resolve, milliseconds));

async function fetchJson<T>(url: URL, signal?: AbortSignal): Promise<T> {
  // Браузер сам передає Referer; не змінюємо його та не відключаємо HTTP-кеш.
  const controller = new AbortController();
  const cancel = () => controller.abort();
  signal?.addEventListener('abort', cancel, { once: true });
  const timeout = setTimeout(() => controller.abort(), 12_000);
  try {
    const response = await fetch(url.toString(), {
      headers: { Accept: 'application/json' }, signal: controller.signal,
    });
    if (!response.ok) {
      throw new Error(response.status === 429
        ? 'Сервіс пошуку адрес тимчасово обмежив запити. Спробуйте пізніше.'
        : 'Сервіс пошуку адрес зараз недоступний. Спробуйте пізніше або виберіть точку на мапі.');
    }
    return await response.json() as T;
  } catch (error) {
    if (error instanceof Error && (error.message.startsWith('Сервіс пошуку'))) throw error;
    throw new Error('Не вдалося отримати адресу. Перевірте інтернет або виберіть точку на мапі.');
  } finally {
    clearTimeout(timeout);
    signal?.removeEventListener('abort', cancel);
  }
}

async function cachedRequest<T>(url: URL, signal?: AbortSignal): Promise<T> {
  const query = url.searchParams.get('q');
  const key = query === null ? url.toString() : `${url.origin}${url.pathname}:${query.toLocaleLowerCase('uk-UA')}`;
  signal?.throwIfAborted();
  if (cache.has(key)) return cache.get(key) as T;

  const result = requestQueue.then(async () => {
    signal?.throwIfAborted();
    if (cache.has(key)) return cache.get(key) as T;
    const remaining = lastRequestAt + MIN_REQUEST_INTERVAL_MS - Date.now();
    if (remaining > 0) await wait(remaining);
    signal?.throwIfAborted();
    lastRequestAt = Date.now();
    const data = await fetchJson<T>(url, signal);
    if (cache.size >= MAX_CACHE_ENTRIES) cache.delete(cache.keys().next().value!);
    cache.set(key, data);
    return data;
  });
  requestQueue = result.then(() => undefined, () => undefined);
  return result;
}

function photonAddress(properties: PhotonFeature['properties']): PostalAddress {
  const { street, housenumber, city, town, village, hamlet, name, type, osm_key, osm_value } = properties;
  const road = street || (type === 'street' || osm_key === 'highway' ? name : undefined);
  const isSettlement = osm_key === 'place' && ['city', 'town', 'village', 'hamlet'].includes(osm_value ?? '');
  const locality = (isSettlement ? name : undefined) || city || town || village || hamlet;
  const fullAddress = [...new Set([name, road, housenumber, locality, properties.district, properties.county,
    properties.state, properties.postcode, properties.country].filter(Boolean))].join(', ');
  return { street: road, houseNumber: housenumber, locality, fullAddress };
}

function matchesExtent(point: GeoPoint, extent: PhotonFeature['properties']['extent']): boolean {
  if (!extent || extent.length !== 4) return false;
  const [x1, y1, x2, y2] = extent;
  return x1 !== x2 && y1 !== y2 &&
    point.longitude >= Math.min(x1, x2) && point.longitude <= Math.max(x1, x2) &&
    point.latitude >= Math.min(y1, y2) && point.latitude <= Math.max(y1, y2);
}

function selectReverseAddress(features: PhotonFeature[], point: GeoPoint): PostalAddress | null {
  const candidates = features.flatMap(({ geometry, properties }) => {
    const [longitude, latitude] = geometry.coordinates;
    if (!isGeoPoint({ latitude, longitude })) return [];
    const address = photonAddress(properties);
    const meters = geoDistanceKm([point.latitude, point.longitude], [latitude, longitude]) * 1000;
    const withinExtent = matchesExtent(point, properties.extent);
    const street = meters <= 35 || (withinExtent && meters <= 80) ? address.street : undefined;
    // Обмежувальний прямокутник сам по собі не підтверджує номер сусідньої будівлі.
    const numberMatches = meters <= 3 || (meters <= 8 && withinExtent);
    const houseNumber = numberMatches && (street || !address.street) ? address.houseNumber : undefined;
    return [{ ...address, street, houseNumber }];
  }).filter(address => formatAddress(address));

  const numbered = candidates.filter(address => address.houseNumber);
  if (numbered.length && numbered.every(address => formatAddress(address) === formatAddress(numbered[0]))) return numbered[0];

  const withStreet = candidates.filter(address => address.street);
  const streetNames = new Set(withStreet.map(address => formatAddress({ street: address.street })));
  if (streetNames.size === 1) {
    const address = withStreet.find(candidate => candidate.locality) ?? withStreet[0];
    return { ...address, houseNumber: undefined };
  }
  const settlements = candidates.filter(address => address.locality);
  const settlementNames = new Set(settlements.map(address => formatAddress({ locality: address.locality })));
  if (settlementNames.size !== 1) return null;
  return { locality: settlements[0].locality, fullAddress: settlements[0].fullAddress };
}

export const geocodingService = {
  // Явний пошук через Nominatim. Для автоматичних підказок використовується suggest через Photon.
  async search(rawQuery: string): Promise<GeocodingPlace[]> {
    const query = normalizeAddressQuery(rawQuery);
    if (query.length < 3) throw new Error('Введіть щонайменше 3 символи для пошуку адреси.');
    const url = new URL('https://nominatim.openstreetmap.org/search');
    url.search = new URLSearchParams({ q: query, format: 'jsonv2', limit: '5', addressdetails: '1', 'accept-language': 'uk' }).toString();
    const items = await cachedRequest<NominatimItem[]>(url);
    return items.flatMap(item => {
      const latitude = Number(item.lat);
      const longitude = Number(item.lon);
      const parts = item.address;
      const address = {
        street: parts?.road || parts?.pedestrian || parts?.living_street,
        houseNumber: parts?.house_number,
        locality: parts?.city || parts?.town || parts?.village || parts?.hamlet,
        fullAddress: item.display_name,
      };
      const label = formatAddress(address) || (!parts ? formatAddress(item.display_name) : '');
      return label && isGeoPoint({ latitude, longitude }) ? [{ id: String(item.place_id), address, label, latitude, longitude }] : [];
    });
  },

  async suggest(rawQuery: string, signal?: AbortSignal): Promise<GeocodingPlace[]> {
    const query = normalizeAddressQuery(rawQuery);
    if (query.length < 3) return [];
    const url = new URL('https://photon.komoot.io/api');
    // Публічний Photon бере локальні імена OSM з lang=default. Явний lang=uk на ньому недоступний.
    url.search = new URLSearchParams({ q: query, limit: '5', lang: 'default' }).toString();
    const { features } = await cachedRequest<PhotonResponse>(url, signal);
    return features.flatMap(({ geometry, properties }, index) => {
      const [longitude, latitude] = geometry.coordinates;
      const address = photonAddress(properties);
      const label = formatAddress(address);
      return label && isGeoPoint({ latitude, longitude }) ? [{ id: String(index), address, label, latitude, longitude }] : [];
    });
  },

  async reverse(point: GeoPoint, signal?: AbortSignal): Promise<PostalAddress | null> {
    if (!isGeoPoint(point)) return null;
    const url = new URL('https://photon.komoot.io/reverse');
    url.search = new URLSearchParams({ lat: point.latitude.toFixed(6), lon: point.longitude.toFixed(6), limit: '5', radius: '0.15', lang: 'default' }).toString();
    const { features } = await cachedRequest<PhotonResponse>(url, signal);
    const primary = selectReverseAddress(features, point);
    if (!features.length || (primary?.street && primary.locality)) return primary;

    for (const layer of ['street', 'city', 'locality']) url.searchParams.append('layer', layer);
    try {
      const fallback = selectReverseAddress((await cachedRequest<PhotonResponse>(url, signal)).features, point);
      if (!fallback) return primary;
      if (!primary?.street) {
        return { ...fallback, houseNumber: undefined, locality: fallback.locality ?? primary?.locality };
      }
      if (!fallback.street || formatAddress({ street: primary.street }) === formatAddress({ street: fallback.street })) {
        return { ...primary, locality: primary.locality ?? fallback.locality };
      }
      return primary;
    } catch {
      signal?.throwIfAborted();
      return primary;
    }
  },
};
