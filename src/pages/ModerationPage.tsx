import React, { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ExpirationBadge } from '../components/ExpirationBadge';
import { DishPublicCode } from '../components/dishes/DishPublicCode';
import { useAuth } from '../context/AuthContext';
import { moderationService, type ModeratedDishItem } from '../services/moderationService';
import type { Dish, DishStatus } from '../types/dish';

type ModerationFilter = 'pending' | 'published' | 'rejected' | 'all';

const STATUS_META: Record<DishStatus, { label: string; className: string }> = {
  draft: {
    label: 'Чернетка',
    className:
      'bg-neutral-100 text-neutral-700 border-neutral-200 dark:bg-neutral-800 dark:text-neutral-300 dark:border-neutral-700',
  },
  pending: {
    label: 'На модерації',
    className:
      'bg-sky-100 text-sky-800 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800',
  },
  published: {
    label: 'Опубліковано',
    className:
      'bg-[#25B359]/15 text-[#166534] border-[#25B359]/30 dark:bg-[#166534]/40 dark:text-[#86efac] dark:border-[#25B359]/40',
  },
  paused: {
    label: 'Призупинено',
    className:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
  },
  rejected: {
    label: 'Відхилено',
    className:
      'bg-[#FDE2E4] text-rose-900 border-rose-200 dark:bg-rose-950/60 dark:text-rose-200 dark:border-rose-800',
  },
};

const FILTER_TABS: { value: ModerationFilter; label: string }[] = [
  { value: 'pending', label: 'Очікують перевірки' },
  { value: 'published', label: 'Схвалені' },
  { value: 'rejected', label: 'Відхилені' },
  { value: 'all', label: 'Усі' },
];

const formatDateTime = (iso: string): string => {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '—';
  return date.toLocaleString('uk-UA', {
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export const ModerationPage: React.FC = () => {
  const { user } = useAuth();
  const [items, setItems] = useState(() => moderationService.getDishesForModeration('all'));

  if (!user || user.role !== 'moderator') {
    return (
      <section className="mx-auto max-w-2xl px-4 py-12 text-center font-['Onest',sans-serif]">
        <div className="rounded-2xl border border-rose-200 bg-[#FDE2E4]/60 p-8 dark:border-rose-900 dark:bg-rose-950/30">
          <h1 className="text-xl font-bold text-neutral-900 dark:text-neutral-100">
            Доступ обмежено
          </h1>
          <p className="mt-2 text-sm text-neutral-700 dark:text-neutral-300">
            Панель модерації доступна лише авторизованим користувачам із роллю «Модератор».
          </p>
          <Link
            to="/"
            className="mt-5 inline-block rounded-xl bg-[#166534] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#25B359]"
          >
            На головну
          </Link>
        </div>
      </section>
    );
  }

  return <ModerationQueueView items={items} refresh={() => setItems(moderationService.getDishesForModeration('all'))} />;
};

export function ModerationQueueView({ items, refresh, renderPhoto, status, loading }: {
  items: ModeratedDishItem[] | null; refresh: () => void; renderPhoto?: (dish: Dish) => ReactNode;
  status?: ReactNode; loading?: boolean;
}) {
  const [statusFilter, setStatusFilter] = useState<ModerationFilter>('pending');
  const [searchQuery, setSearchQuery] = useState('');

  const counts = useMemo(() => {
    if (!items) return null;
    return {
      pending: items.filter((i) => i.dish.status === 'pending').length,
      published: items.filter((i) => i.dish.status === 'published').length,
      rejected: items.filter((i) => i.dish.status === 'rejected').length,
      all: items.length,
    };
  }, [items]);

  const filteredItems = useMemo(() => {
    const query = searchQuery.trim().toLowerCase();
    return (items ?? []).filter(({ dish }) => {
      const matchesStatus = statusFilter === 'all' || dish.status === statusFilter;
      if (!matchesStatus) return false;
      if (!query) return true;
      return (
        dish.title.toLowerCase().includes(query) ||
        dish.seller.name.toLowerCase().includes(query) ||
        dish.category.toLowerCase().includes(query)
      );
    });
  }, [items, statusFilter, searchQuery]);

  return (
    <section className="mx-auto max-w-6xl px-4 py-8 font-['Onest',sans-serif]">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">
            Модерація оголошень
          </h1>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Перевіряйте нові страви перед публікацією в каталозі та контролюйте актуальність строків придатності.
          </p>
        </div>

        <button
          type="button"
          onClick={refresh}
          disabled={loading}
          className="inline-flex items-center justify-center rounded-xl border border-neutral-200 bg-white px-4 py-2 text-sm font-semibold text-neutral-700 transition hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-200 dark:hover:bg-neutral-800"
        >
          Оновити список
        </button>
      </div>

      <div className="mb-6 flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap gap-2">
          {FILTER_TABS.map((tab) => {
            const active = statusFilter === tab.value;
            return (
              <button
                key={tab.value}
                type="button"
                onClick={() => setStatusFilter(tab.value)}
                className={`inline-flex items-center gap-2 rounded-full border px-3.5 py-1.5 text-xs font-semibold transition ${
                  active
                    ? 'border-[#166534] bg-[#166534] text-white dark:border-[#25B359] dark:bg-[#25B359] dark:text-neutral-950'
                    : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300 dark:hover:bg-neutral-800'
                }`}
              >
                <span>{tab.label}</span>
                <span
                  className={`rounded-full px-1.5 py-0.5 text-[11px] ${
                    active
                      ? 'bg-white/20 text-white dark:bg-neutral-950/20 dark:text-neutral-950'
                      : 'bg-neutral-100 text-neutral-600 dark:bg-neutral-800 dark:text-neutral-300'
                  }`}
                >
                  {counts ? counts[tab.value] : '—'}
                </span>
              </button>
            );
          })}
        </div>

        <div className="w-full lg:w-72">
          <input
            type="search"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Пошук за назвою, кухарем..."
            className="w-full rounded-xl border border-neutral-300 bg-white px-3.5 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-[#25B359] focus:outline-none dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-100"
          />
        </div>
      </div>

      {status ?? (filteredItems.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 p-10 text-center dark:border-neutral-700">
          <p className="text-sm text-neutral-600 dark:text-neutral-400">
            Оголошень за обраним фільтром не знайдено.
          </p>
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {filteredItems.map(({ dish, latestDecision }) => {
            const statusInfo = STATUS_META[dish.status];
            return (
              <article
                key={dish.id}
                className="flex flex-col overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm transition hover:shadow-md dark:border-neutral-800 dark:bg-neutral-900"
              >
                <div className="relative h-44 w-full bg-neutral-100 dark:bg-neutral-800">
                  {renderPhoto?.(dish) ?? <img
                    src={dish.imageUrl}
                    alt={dish.title}
                    className="h-full w-full object-cover"
                  />}
                  <span
                    className={`absolute left-3 top-3 rounded-full border px-2.5 py-0.5 text-xs font-semibold ${statusInfo.className}`}
                  >
                    {statusInfo.label}
                  </span>
                </div>

                <div className="flex flex-1 flex-col p-4">
                  <div className="flex items-start justify-between gap-2">
                    <h2 className="line-clamp-1 text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                      {dish.title}
                    </h2>
                    <span className="shrink-0 text-sm font-bold text-[#166534] dark:text-[#25B359]">
                      {dish.isFree ? 'Безоплатно' : `${dish.price} ₴`}
                    </span>
                  </div>

                  <DishPublicCode code={dish.publicCode} className="mt-1"/>
                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                    Кухар: <span className="font-medium text-neutral-700 dark:text-neutral-300">{dish.seller.name}</span> • {dish.category}
                  </p>

                  <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                    Порцій: <strong className="text-neutral-800 dark:text-neutral-200">{dish.portionsAvailable}</strong> • Подано: {formatDateTime(dish.createdAt)}
                  </p>

                  <div className="mt-3">
                    <ExpirationBadge expiresAt={dish.expiresAt} />
                  </div>

                  {latestDecision && (
                    <div
                      className={`mt-3 rounded-xl border p-2.5 text-xs ${
                        latestDecision.decision === 'rejected'
                          ? 'border-rose-200 bg-[#FDE2E4]/60 text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
                          : 'border-[#25B359]/30 bg-[#25B359]/10 text-[#166534] dark:border-[#25B359]/40 dark:bg-[#166534]/30 dark:text-emerald-200'
                      }`}
                    >
                      <p className="font-semibold">
                        {latestDecision.decision === 'approved' ? 'Схвалено' : 'Відхилено'} •{' '}
                        {formatDateTime(latestDecision.decidedAt)}
                      </p>
                      {latestDecision.reason && (
                        <p className="mt-1 line-clamp-2 opacity-90">
                          Причина: {latestDecision.reason}
                        </p>
                      )}
                    </div>
                  )}

                  <div className="mt-auto pt-4">
                    <Link
                      to={`/moderation/${dish.id}`}
                      className={`flex w-full items-center justify-center rounded-xl px-4 py-2 text-sm font-semibold transition ${
                        dish.status === 'pending'
                          ? 'bg-[#25B359] text-white hover:bg-[#166534]'
                          : 'border border-neutral-200 bg-neutral-50 text-neutral-800 hover:bg-neutral-100 dark:border-neutral-700 dark:bg-neutral-800 dark:text-neutral-200 dark:hover:bg-neutral-700'
                      }`}
                    >
                      {dish.status === 'pending' ? 'Перевірити та вирішити' : 'Переглянути деталі'}
                    </Link>
                  </div>
                </div>
              </article>
            );
          })}
        </div>
      ))}
    </section>
  );
}
