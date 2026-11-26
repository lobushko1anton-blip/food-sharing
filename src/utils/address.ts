import type { PostalAddress } from '../types/address';
import { verifiedDemoPoint } from './dishGeo';

export const normalizeAddressQuery = (query: string) => query.trim().replace(/\s+/g, ' ');

const streetType = '(вул\\.?|вулиця|street|st\\.|пр\\.|просп\\.?|проспект|avenue|ave\\.|пров\\.?|провулок|lane|бул\\.?|бульвар|boulevard|пл\\.?|площа|square|наб\\.?|набережна|шосе|узвіз|тупик|алея|проїзд|майдан|road)';
const streetPrefix = new RegExp(`^${streetType}\\s+(.+)$`, 'iu');
const streetSuffix = new RegExp(`^(.+?)\\s+${streetType}$`, 'iu');
const shortTypes: Record<string, string> = {
  вул: 'вул.', вулиця: 'вул.', street: 'вул.', st: 'вул.',
  пр: 'просп.', просп: 'просп.', проспект: 'просп.', avenue: 'просп.', ave: 'просп.',
  пров: 'пров.', провулок: 'пров.', lane: 'пров.', бул: 'бул.', бульвар: 'бул.', boulevard: 'бул.',
  пл: 'пл.', площа: 'пл.', square: 'пл.', наб: 'наб.', набережна: 'наб.',
};

// Відомі варіанти зі старих адрес Харкова. Інші назви зберігаємо як у джерелі.
const kharkivStreets: Record<string, string> = {
  sumska: 'Сумська', sumskaya: 'Сумська', сумская: 'Сумська', myronosytska: 'Мироносицька',
  мироносицкая: 'Мироносицька',
};
const administrativePart = /(?:^\d{4,6}$|^(?:Україна|Ukraine|Польща|Poland)$|(?:^|\s)(?:область|обл\.?|район|р-н|громада|ОТГ|oblast|district|region|county)(?:\s|$))/iu;
const poiPart = /^(?:ЖК|ЖМ|житловий комплекс|житловий масив|ТРЦ|ТЦ|готель|ресторан|магазин|кафе)(?:\s|$)/iu;
const housePart = /^(?:буд\.?\s*)?(\d{1,4}\p{L}?(?:[\s/-]+\d+\p{L}?)?)$/iu;
const settlementPrefix = /^(?:м\.|с\.|смт\.?)\s*/iu;

function formatLocality(value?: string): string {
  const locality = value?.trim().replace(settlementPrefix, '') ?? '';
  if (/^(?:Kharkiv|Kharkov|Харьков)$/iu.test(locality)) return 'Харків';
  return locality && !administrativePart.test(locality) && !poiPart.test(locality) ? locality : '';
}

function formatStreet(value: string, locality: string): string {
  const street = value.trim();
  if (!street || poiPart.test(street)) return '';
  const prefix = street.match(streetPrefix);
  const suffix = street.match(streetSuffix);
  const type = prefix?.[1] ?? suffix?.[2];
  const name = prefix?.[2] ?? suffix?.[1] ?? street;
  const localized = locality === 'Харків' ? kharkivStreets[name.toLocaleLowerCase('uk-UA')] : undefined;
  const abbreviation = type && (shortTypes[type.toLocaleLowerCase('uk-UA').replace('.', '')] || type);
  return [abbreviation || (localized ? 'вул.' : ''), localized ?? name].filter(Boolean).join(' ');
}

function parseLegacyAddress(value: string, knownLocality?: string): PostalAddress {
  const parts = value.replace(/\([^)]*\)/g, '').split(',')
    .map(part => part.trim()).filter(part => part && !administrativePart.test(part) && !poiPart.test(part));
  const numberIndex = parts.findIndex(part => housePart.test(part));
  const typedStreet = parts.findIndex(part => streetPrefix.test(part) || streetSuffix.test(part));
  const kharkiv = parts.findIndex(part => formatLocality(part) === 'Харків');
  const knownStreet = parts.findIndex(part => Object.prototype.hasOwnProperty.call(kharkivStreets, part.toLocaleLowerCase('uk-UA')));
  const streetIndex = typedStreet >= 0 ? typedStreet : knownStreet >= 0 ? knownStreet
    : numberIndex === 0 ? 1 : numberIndex - 1;
  if (streetIndex < 0) return { locality: parts.find(part => settlementPrefix.test(part)) ?? parts[0] ?? knownLocality };

  const names = parts.filter((_part, index) => index !== streetIndex && index !== numberIndex &&
    (numberIndex < 0 || streetIndex < numberIndex || index > streetIndex));
  const locality = (kharkiv >= 0 ? parts[kharkiv] : undefined)
    ?? parts.find(part => settlementPrefix.test(part)) ?? knownLocality ?? names[names.length - 1];
  return { street: parts[streetIndex], houseNumber: parts[numberIndex]?.match(housePart)?.[1], locality };
}

export function formatAddress(input: PostalAddress | string, knownLocality?: string): string {
  const address = typeof input === 'string' ? parseLegacyAddress(input, knownLocality) : input;
  const locality = formatLocality(address.locality) || formatLocality(knownLocality);
  const street = formatStreet(address.street ?? '', locality);
  const houseNumber = address.houseNumber?.trim();
  const number = street ? houseNumber : houseNumber && !address.street?.trim() ? `буд. ${houseNumber}` : '';
  return [street, number, locality].filter(Boolean).join(', ');
}

export function isPostalAddress(value: unknown): value is PostalAddress {
  if (!value || typeof value !== 'object') return false;
  const { street, houseNumber, locality, fullAddress } = value as PostalAddress;
  return [street, houseNumber, locality, fullAddress].every(part => part === undefined || typeof part === 'string') &&
    Boolean(street || houseNumber || locality || fullAddress);
}

export function formatPickupAddress(dishId: string, location: string, address?: PostalAddress): string {
  const raw = typeof location === 'string' ? location : '';
  const demoLocality = verifiedDemoPoint(dishId, raw) ? 'Харків' : undefined;
  return (isPostalAddress(address) && formatAddress(address, demoLocality)) || formatAddress(raw, demoLocality) || 'Адресу не вказано';
}

export const formatDishAddress = (dish: { id: string; location: string; pickupAddress?: PostalAddress }) =>
  formatPickupAddress(dish.id, dish.location, dish.pickupAddress);
