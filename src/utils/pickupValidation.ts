import type { PickupWindowIssue } from '../types/booking';

const pastMessage = 'Дата й час отримання мають бути в майбутньому.';
const expirationMessage = 'Час отримання має бути раніше завершення терміну придатності страви.';

export function getPickupWindowIssue(pickupMs: number, expiresMs: number, nowMs = Date.now()): PickupWindowIssue | undefined {
  if (!Number.isFinite(pickupMs)) return 'invalid';
  if (pickupMs <= nowMs) return 'past';
  if (pickupMs >= expiresMs) return 'at-or-after-expiration';
}

export function formatLocalPickup(date: Date): string {
  return new Date(date.getTime() - date.getTimezoneOffset() * 60_000).toISOString().slice(0, 16);
}

type BookingFields = { date: string; time: string; confirmed: boolean };
type BookingFieldErrors = Partial<Record<keyof BookingFields, string>>;

export function validatePickup({ date, time, confirmed }: BookingFields, expiresAt: string, nowMs = Date.now()): {
  errors: BookingFieldErrors; pickupAt?: string;
} {
  const errors: BookingFieldErrors = {};
  const expiresMs = Date.parse(expiresAt);
  const calendarDate = new Date(`${date}T00:00:00Z`);

  if (!date) errors.date = 'Оберіть дату отримання.';
  else if (!Number.isFinite(calendarDate.getTime()) || calendarDate.toISOString().slice(0, 10) !== date) {
    errors.date = 'Оберіть коректну дату отримання.';
  } else if (date < formatLocalPickup(new Date(nowMs)).slice(0, 10)) errors.date = pastMessage;
  else if (Number.isFinite(expiresMs) && date > formatLocalPickup(new Date(expiresMs)).slice(0, 10)) errors.date = expirationMessage;

  if (!time) errors.time = 'Оберіть час отримання.';
  else if (!/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(time)) errors.time = 'Оберіть коректний час отримання.';
  if (!confirmed) errors.confirmed = 'Підтвердьте, що ви перевірили склад страви, алергени та час отримання.';
  if (errors.date || errors.time) return { errors };

  const localPickup = `${date}T${time}`;
  const pickup = new Date(localPickup);
  const issue = getPickupWindowIssue(pickup.getTime(), expiresMs, nowMs);
  if (issue === 'invalid' || formatLocalPickup(pickup) !== localPickup) errors.time = 'Оберіть коректний час отримання.';
  else if (issue === 'past') errors.time = pastMessage;
  else if (issue === 'at-or-after-expiration') errors.time = expirationMessage;
  return Object.keys(errors).length ? { errors } : { errors, pickupAt: pickup.toISOString() };
}
