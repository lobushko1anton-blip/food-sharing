import { describe, expect, it } from 'vitest';
import { validatePickup } from '../pickupValidation';

const now = new Date(2026, 10, 24, 12).getTime();
const expiresAt = new Date(2026, 10, 25, 10).toISOString();
const valid = { date: '2026-11-24', time: '13:00', confirmed: true };

describe('валідація форми отримання', () => {
  it('повертає окремі помилки дати, часу й непідтвердженого складу', () => {
    const result = validatePickup({ date: '', time: '', confirmed: false }, expiresAt, now);
    expect(result.errors).toEqual({
      date: 'Оберіть дату отримання.',
      time: 'Оберіть час отримання.',
      confirmed: 'Підтвердьте, що ви перевірили склад страви, алергени та час отримання.',
    });
    expect(result.pickupAt).toBeUndefined();
  });

  it('блокує коректну дату й час без підтвердження складу', () => {
    const result = validatePickup({ ...valid, confirmed: false }, expiresAt, now);
    expect(Object.keys(result.errors)).toEqual(['confirmed']);
    expect(result.pickupAt).toBeUndefined();
  });

  it('відхиляє неіснуючу календарну дату та час поза форматом', () => {
    const result = validatePickup({ ...valid, date: '2026-02-30', time: '24:40' }, expiresAt, now);
    expect(result.errors).toEqual({ date: 'Оберіть коректну дату отримання.', time: 'Оберіть коректний час отримання.' });
    expect(result.pickupAt).toBeUndefined();
  });

  it('прив’язує попередній день до поля дати, а минулий час сьогодні до поля часу', () => {
    expect(validatePickup({ ...valid, date: '2026-11-23' }, expiresAt, now)).toEqual({
      errors: { date: 'Дата й час отримання мають бути в майбутньому.' },
    });
    expect(validatePickup({ ...valid, time: '12:00' }, expiresAt, now)).toEqual({
      errors: { time: 'Дата й час отримання мають бути в майбутньому.' },
    });
  });

  it('прив’язує перевищення терміну до дати або часу й відхиляє точний момент завершення', () => {
    const message = 'Час отримання має бути раніше завершення терміну придатності страви.';
    expect(validatePickup({ ...valid, date: '2026-11-26' }, expiresAt, now)).toEqual({ errors: { date: message } });
    expect(validatePickup({ ...valid, date: '2026-11-25', time: '10:00' }, expiresAt, now)).toEqual({ errors: { time: message } });
    expect(validatePickup({ ...valid, date: '2026-11-25', time: '10:01' }, expiresAt, now)).toEqual({ errors: { time: message } });
    expect(validatePickup({ ...valid, date: '2026-11-25', time: '09:59' }, expiresAt, now).errors).toEqual({});
  });

  it('прибирає помилки відповідних полів після кожного виправлення', () => {
    const withDate = validatePickup({ date: valid.date, time: '', confirmed: false }, expiresAt, now);
    expect(Object.keys(withDate.errors)).toEqual(['time', 'confirmed']);
    const withTime = validatePickup({ ...valid, confirmed: false }, expiresAt, now);
    expect(Object.keys(withTime.errors)).toEqual(['confirmed']);
    expect(validatePickup(valid, expiresAt, now)).toEqual({
      errors: {}, pickupAt: new Date(2026, 10, 24, 13).toISOString(),
    });
  });
});
