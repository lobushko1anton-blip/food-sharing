import { renderToStaticMarkup } from 'react-dom/server';
import { StaticRouter } from 'react-router-dom/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { DishCard } from '../../components/dishes/DishCard';
import { DishMapPopup } from '../../components/map/DishMapPopup';
import { MOCK_DISHES } from '../../data/mockDishes';
import { DISHES_STORAGE_KEY, dishService } from '../../services/dishService';
import { formatAddress, formatDishAddress, formatPickupAddress } from '../address';

afterEach(() => vi.unstubAllGlobals());

describe('відображення поштових адрес', () => {
  it('скорочує тип вулиці й показує номер та місто', () => {
    expect(formatAddress({ street: 'Сумська вулиця', houseNumber: '45', locality: 'Харків' }))
      .toBe('вул. Сумська, 45, Харків');
  });

  it('показує вулицю й місто, коли номер невідомий', () => {
    expect(formatAddress({ street: 'провулок Мирний', locality: 'м. Харків' }))
      .toBe('пров. Мирний, Харків');
  });

  it('відокремлює поштові компоненти від назви житлового комплексу', () => {
    const address = {
      street: 'Інженерна вулиця', houseNumber: '7А', locality: 'Харків',
      fullAddress: 'ЖК Радужний 1, Інженерна вулиця, 7А, Харків, Україна',
    };
    expect(formatAddress(address)).toBe('вул. Інженерна, 7А, Харків');
    expect(address.fullAddress).toContain('ЖК Радужний 1');
    expect(formatAddress({ street: 'ЖК Радужний 1', houseNumber: '1', locality: 'Харків' })).toBe('Харків');
  });

  it('використовує відомі українські відповідники, а невідомі назви зберігає як у джерелі', () => {
    expect(formatAddress('Myronosytska Street, 29, Kharkiv')).toBe('вул. Мироносицька, 29, Харків');
    expect(formatAddress({ street: 'Oak Street', houseNumber: '29', locality: 'Unknownville' }))
      .toBe('вул. Oak, 29, Unknownville');
  });

  it('не підставляє населений пункт за відсутності даних', () => {
    expect(formatAddress({ street: 'Садова вулиця', houseNumber: '5', fullAddress: 'Садова вулиця, 5, Київська область' }))
      .toBe('вул. Садова, 5');
    expect(formatAddress('вул. Садова, 5, Шевченківський район, Київська область')).toBe('вул. Садова, 5');
  });

  it('показує доступні частини неповної адреси', () => {
    expect(formatAddress({ houseNumber: '3', locality: 'с. Липці' })).toBe('буд. 3, Липці');
    expect(formatAddress({ houseNumber: '3' })).toBe('буд. 3');
    expect(formatAddress({ fullAddress: 'ЖК Радужний 1' })).toBe('');
    expect(formatAddress('ЖК Радужний 1')).toBe('');
  });

  it('читає старі рядки з LocalStorage й не змінює адресу або координати', () => {
    const legacy = {
      ...MOCK_DISHES[0], id: 'legacy',
      location: 'Toloka, 45, Sumskaya, Kharkiv, Kharkiv district, 61000, Ukraine',
      latitude: 50.0066, longitude: 36.2365,
    };
    const raw = JSON.stringify([legacy]);
    const setItem = vi.fn();
    vi.stubGlobal('localStorage', { getItem: (key: string) => key === DISHES_STORAGE_KEY ? raw : null, setItem });
    const dish = dishService.getById(legacy.id)!;
    expect(formatDishAddress(dish)).toBe('вул. Сумська, 45, Харків');
    expect(formatPickupAddress(dish.id, legacy.location)).toBe('вул. Сумська, 45, Харків');
    expect(dish.location).toBe(legacy.location);
    expect([dish.latitude, dish.longitude]).toEqual([legacy.latitude, legacy.longitude]);
    expect(setItem).toHaveBeenCalledTimes(1);
    expect(JSON.parse(setItem.mock.calls[0][1])).toEqual([{ ...legacy, publicCode: dish.publicCode }]);
  });

  it('дозволяє переносити довгу адресу в картках каталогу й мапи', () => {
    const street = 'вулиця Дуже Довгої Назви З Кількома Словами';
    const expected = 'вул. Дуже Довгої Назви З Кількома Словами, 123Б/2, Старокостянтинів';
    const dish = {
      ...MOCK_DISHES[0], id: 'long-address', location: `${street}, 123Б/2, Старокостянтинів, Хмельницька область`,
      pickupAddress: { street, houseNumber: '123Б/2', locality: 'Старокостянтинів' },
    };
    const html = renderToStaticMarkup(<StaticRouter location="/map">
      <DishCard dish={dish}/><DishMapPopup dish={dish} origin={null} onClose={() => {}}/>
    </StaticRouter>);
    expect(html).toContain(`<span class="min-w-0 break-words">${expected}</span>`);
    expect(html).toContain(`<p class="min-w-0 break-words">${expected}</p>`);
    expect(html).not.toContain('Хмельницька область');
  });
});
