export interface ExpirationThresholds {
  /** Порогове значення зеленого статусу (виключна нижня межа) */
  greenMinHours: number;
  /** Мінімальна кількість годин для жовтого статусу (менше — червоний) */
  yellowMinHours: number;
}

export const EXPIRATION_THRESHOLDS: ExpirationThresholds = {
  greenMinHours: 24,
  yellowMinHours: 6,
};