import React from 'react';
import { useNow } from '../hooks/useNow';
import { ExpirationLevel, getExpirationInfo } from '../utils/expiration';

interface ExpirationBadgeProps {
  expiresAt: string;
  className?: string;
}

const LEVEL_STYLES: Record<ExpirationLevel, string> = {
  green:
    'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
  yellow:
    'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
  red: 'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800',
  expired:
    'bg-neutral-200 text-neutral-700 border-neutral-300 dark:bg-neutral-800 dark:text-neutral-300 dark:border-neutral-700',
};

const DOT_STYLES: Record<ExpirationLevel, string> = {
  green: 'bg-emerald-500',
  yellow: 'bg-amber-500',
  red: 'bg-rose-500',
  expired: 'bg-neutral-500',
};

export const ExpirationBadge: React.FC<ExpirationBadgeProps> = ({ expiresAt, className = '' }) => {
  const now = useNow(30_000);
  const info = getExpirationInfo(expiresAt, now);

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-xs font-medium ${LEVEL_STYLES[info.level]} ${className}`}
      title={`Дійсно до: ${new Date(expiresAt).toLocaleString('uk-UA')}`}
    >
      <span className={`h-1.5 w-1.5 rounded-full ${DOT_STYLES[info.level]}`} />
      {info.label}
    </span>
  );
};