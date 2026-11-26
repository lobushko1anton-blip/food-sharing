import { EXPIRATION_THRESHOLDS } from '../config/expiration';
export type ExpirationLevel = 'green' | 'yellow' | 'red' | 'expired';

export interface ExpirationInfo {
  level: ExpirationLevel;
  remainingMs: number;
  isExpired: boolean;
  label: string;
}

const HOUR_MS = 60 * 60 * 1000;
const MINUTE_MS = 60 * 1000;

export const getExpirationInfo = (
  expiresAt: string,
  nowMs: number = Date.now(),
): ExpirationInfo => {
  const expiresMs = new Date(expiresAt).getTime();

  if (Number.isNaN(expiresMs)) {
    return {
      level: 'expired',
      remainingMs: 0,
      isExpired: true,
      label: 'Некоректна дата',
    };
  }

  const remainingMs = expiresMs - nowMs;

  if (remainingMs <= 0) {
    return {
      level: 'expired',
      remainingMs: 0,
      isExpired: true,
      label: 'Прострочено',
    };
  }

  const totalMinutes = Math.ceil(remainingMs / MINUTE_MS);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;

  let label: string;
  if (hours >= 24) {
    const days = Math.floor(hours / 24);
    const restHours = hours % 24;
    label = restHours > 0 ? `Залишилось ${days} дн. ${restHours} год.` : `Залишилось ${days} дн.`;
  } else if (hours > 0) {
    label = minutes > 0 ? `Залишилось ${hours} год. ${minutes} хв.` : `Залишилось ${hours} год.`;
  } else {
    label = `Залишилось ${minutes} хв.`;
  }

  let level: ExpirationLevel;
  if (remainingMs > EXPIRATION_THRESHOLDS.greenMinHours * HOUR_MS) {
    level = 'green';
  } else if (remainingMs >= EXPIRATION_THRESHOLDS.yellowMinHours * HOUR_MS) {
    level = 'yellow';
  } else {
    level = 'red';
  }

  return {
    level,
    remainingMs,
    isExpired: false,
    label,
  };
};