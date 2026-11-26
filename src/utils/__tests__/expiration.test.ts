import { describe, expect, it } from 'vitest';
import { getExpirationInfo } from '../expiration';

describe('getExpirationInfo (AC 1.2)', () => {
  const now = new Date('2026-11-22T12:00:00.000Z').getTime();
  const levelAtHours = (hours: number) =>
    getExpirationInfo(new Date(now + hours * 60 * 60 * 1000).toISOString(), now).level;

  it('показує зелений лише якщо залишилося більше ніж 24 години', () => {
    expect(levelAtHours(48)).toBe('green');
    expect(levelAtHours(24 + 1 / 60)).toBe('green');
    expect(levelAtHours(24)).toBe('yellow');
  });

  it('показує жовтий, коли залишилось від 6 до 24 годин включно', () => {
    expect(levelAtHours(24)).toBe('yellow');
    expect(levelAtHours(12)).toBe('yellow');
    expect(levelAtHours(6)).toBe('yellow');
  });

  it('показує червоний, коли залишилося менше ніж 6 годин', () => {
    expect(levelAtHours(6 - 1 / 60)).toBe('red');
    expect(levelAtHours(2)).toBe('red');
  });

  it('показує прострочення в момент завершення і після нього', () => {
    expect(levelAtHours(0)).toBe('expired');
    expect(levelAtHours(-2)).toBe('expired');
  });
});
