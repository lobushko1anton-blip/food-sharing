import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { useDishPickup } from '../../../hooks/useDishPickup';
import { editablePickupAddress, pickupAddressForPoint } from '../../../utils/pickupLocation';
import { DishLocationPicker } from '../DishLocationPicker';

const postalAddress = {
  street: 'Нетеченський бульвар', houseNumber: '28', locality: 'Харків',
  fullAddress: 'Нетеченський бульвар, 28, Харків, Харківська область, 61000, Україна',
};

function TestPicker({ saved = false, offered = false }: { saved?: boolean; offered?: boolean }) {
  const pickup = useDishPickup(saved ? {
    location: postalAddress.fullAddress, pickupAddress: postalAddress, latitude: 49.97, longitude: 36.25,
  } : undefined, offered ? { latitude: 49.97, longitude: 36.25, source: 'manual', address: postalAddress } : null);
  return <DishLocationPicker pickup={pickup} onConfirm={pickup.confirm} onCancel={pickup.cancel}/>;
}

describe('підтвердження адреси отримання', () => {
  it('показує коротку адресу та зберігає повні структуровані дані', () => {
    const result = pickupAddressForPoint(postalAddress, 'Інша адреса');
    expect(result).toEqual({
      location: 'бул. Нетеченський, 28, Харків',
      pickupAddress: postalAddress,
    });
    expect(editablePickupAddress(postalAddress.fullAddress, postalAddress)).toBe('бул. Нетеченський, 28, Харків');
  });

  it('використовує підтверджені частини адреси, якщо зворотний пошук повернув лише місто', () => {
    const partial = { locality: 'Харків', fullAddress: 'Харків, Харківська область, Україна' };
    expect(pickupAddressForPoint(partial, 'Сумська, 12')).toEqual({ location: 'Харків', pickupAddress: partial });
  });

  it('розрізняє незавершений пошук і можливість вручну ввести адресу після відмови сервісу', () => {
    expect(pickupAddressForPoint(undefined, 'вул. Сумська, 45, Харків')).toBeNull();
    expect(pickupAddressForPoint(null, '  ')).toBeNull();
    expect(pickupAddressForPoint({ fullAddress: 'Назва об’єкта' }, '  вул. Сумська, 45, Харків  '))
      .toEqual({ location: 'вул. Сумська, 45, Харків' });
  });

  it('відображає порожній стан нового оголошення без GPS чи точки покупця', () => {
    const html = renderToStaticMarkup(<TestPicker/>);
    expect(html).toContain('Знайти мене');
    expect(html).toContain('Вказати місце вручну');
    expect(html).toContain('disabled=""');
    expect(html).not.toContain('Обрана точка отримання');
    expect(html).not.toContain('<input');
  });

  it('показує збережену точку по центру мапи під час редагування', () => {
    const html = renderToStaticMarkup(<TestPicker saved/>);
    expect(html).toContain('Обрана точка отримання');
    expect(html).toContain('left:calc(50% + 0px);top:calc(50% + 0px)');
    expect(html).toContain('Збережена точка · 49.970000, 36.250000');
    expect(html).not.toContain('Точка обрана, але ще не підтверджена.');
    expect(html).not.toContain('<input');
    expect(html).not.toContain('Харківська область');
  });

  it('пояснює підтвердження точки з профілю й акцентує лише потрібну дію', () => {
    const html = renderToStaticMarkup(<TestPicker offered/>);
    expect(html).toContain('Точка обрана, але ще не підтверджена. Натисніть «Підтвердити точку», щоб зберегти місцезнаходження.');
    expect(html).toContain('Точка з профілю');
    expect(html).toMatch(/<button[^>]*aria-describedby="[^"]+"[^>]*class="[^"]*ring-2[^"]*"/);
    expect(html.match(/<button[^>]*>Скасувати<\/button>/)?.[0]).not.toContain('ring-2');
  });
});
