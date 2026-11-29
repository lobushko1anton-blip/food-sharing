import { useMemo, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ExpirationBadge } from '../ui/ExpirationBadge';
import { DishPublicCode } from './DishPublicCode';
import type { Dish, DishStatus } from '../../types/dish';
import { dishEditLink } from '../../utils/dishLinks';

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
      'bg-emerald-100 text-emerald-800 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800',
  },
  paused: {
    label: 'Призупинено',
    className:
      'bg-amber-100 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800',
  },
  rejected: {
    label: 'Відхилено',
    className:
      'bg-rose-100 text-rose-800 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800',
  },
};

export type DishListFeedback = { type: 'error' | 'success'; text: string };

type Props = {
  dishes: Dish[];
  feedback: DishListFeedback | null;
  onPause: (dishId: string) => void;
  onResume: (dishId: string) => void;
  onSubmit: (dishId: string) => void;
  onArchive?: (dishId: string) => void;
  rejectionReason: (dish: Dish) => string | undefined;
  renderPhoto?: (dish: Dish) => ReactNode;
  status?: ReactNode;
  busy?: boolean;
  server?: boolean;
};

export function MyDishesView({
  dishes, feedback, onPause, onResume, onSubmit, onArchive, rejectionReason, renderPhoto, status, busy, server,
}: Props) {
  const [statusFilter, setStatusFilter] = useState<DishStatus | 'all'>('all');
  const filteredDishes = useMemo(() =>
    statusFilter === 'all' ? dishes : dishes.filter(dish => dish.status === statusFilter), [dishes, statusFilter]);

  return (
    <section className="mx-auto max-w-6xl px-4 py-8 font-['Onest',sans-serif]">
      <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold text-neutral-900 dark:text-neutral-100">{server ? 'Мої оголошення' : 'Мої страви'}</h1>
          <p className="mt-1 text-sm text-neutral-600 dark:text-neutral-400">
            Керуйте власними оголошеннями, статусами та строком придатності.
          </p>
        </div>

        <Link
          to="/my-dishes/new"
          className="inline-flex items-center justify-center rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-emerald-700"
        >
          + Додати страву
        </Link>
      </div>

      <div className="mb-6 flex flex-wrap gap-2">
        {(['all', 'published', 'pending', 'draft', 'paused', 'rejected'] as const).map((status) => (
          <button
            key={status}
            type="button"
            onClick={() => setStatusFilter(status)}
            className={`rounded-full border px-3 py-1.5 text-xs font-medium transition ${
              statusFilter === status
                ? 'border-emerald-600 bg-emerald-600 text-white'
                : 'border-neutral-200 bg-white text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:bg-neutral-900 dark:text-neutral-300'
            }`}
          >
            {status === 'all' ? 'Усі' : STATUS_META[status].label}
          </button>
        ))}
      </div>

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`mb-6 rounded-xl border px-4 py-3 text-sm ${
            feedback.type === 'error'
              ? 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200'
              : 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      {status ?? (filteredDishes.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-neutral-300 p-10 text-center dark:border-neutral-700">
          <p className="text-neutral-600 dark:text-neutral-400">
            У вас поки немає оголошень у цій категорії.
          </p>
          <Link
            to="/my-dishes/new"
            className="mt-4 inline-block rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-700"
          >
            Створити першу страву
          </Link>
        </div>
      ) : (
        <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
          {filteredDishes.map((dish) => {
            const statusInfo = STATUS_META[dish.status];
            const reason = dish.status === 'rejected' ? rejectionReason(dish) : undefined;
            return (
              <article
                key={dish.id}
                className="flex flex-col overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900"
              >
                <div className="relative h-44 w-full bg-neutral-100 dark:bg-neutral-800">
                  {renderPhoto?.(dish) ?? (dish.imageUrl ? <img src={dish.imageUrl} alt={dish.title} className="h-full w-full object-cover" /> : <div className="flex h-full items-center justify-center text-sm text-neutral-500">Фото ще не додано</div>)}
                  <span
                    className={`absolute left-3 top-3 rounded-full border px-2.5 py-0.5 text-xs font-medium ${statusInfo.className}`}
                  >
                    {statusInfo.label}
                  </span>
                </div>

                <div className="flex flex-1 flex-col p-4">
                  <h2 className="line-clamp-1 text-lg font-semibold text-neutral-900 dark:text-neutral-100">
                    {dish.title || 'Без назви'}
                  </h2>
                  <DishPublicCode code={dish.publicCode} className="mt-1"/>

                  <div className="mt-2 flex items-center justify-between text-sm">
                    <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                      {dish.isFree ? 'Безоплатно' : `${dish.price} ₴`}
                    </span>
                    <span className="text-neutral-600 dark:text-neutral-400">
                      Порцій: <strong>{dish.portionsAvailable}</strong>
                    </span>
                  </div>

                  <div className="mt-3">
                    {dish.expiresAt ? <ExpirationBadge expiresAt={dish.expiresAt} /> : <span className="text-xs text-slate-500">Термін придатності не вказано</span>}
                  </div>

                  {reason && (
                    <div className="mt-3 rounded-xl border border-rose-200 bg-rose-50 px-3 py-2.5 text-sm text-rose-900 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-200">
                      <p className="font-semibold">Причина відхилення</p>
                      <p className="mt-1 whitespace-pre-wrap">{reason}</p>
                      <p className="mt-1 text-xs opacity-80">Виправте оголошення та надішліть його на модерацію повторно.</p>
                    </div>
                  )}

                  <div className="mt-4 flex flex-wrap gap-2 border-t border-neutral-100 pt-3 dark:border-neutral-800">
                    {(!server || dish.status === 'published') && <Link
                      to={`/dishes/${dish.id}`}
                      className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800"
                    >
                      Переглянути
                    </Link>}

                    <Link
                      to={dishEditLink(dish.id)}
                      className="rounded-lg border border-neutral-200 px-3 py-1.5 text-xs font-medium text-neutral-700 hover:bg-neutral-50 dark:border-neutral-700 dark:text-neutral-200 dark:hover:bg-neutral-800"
                    >
                      {server && dish.status !== 'draft' && dish.status !== 'rejected' ? 'Деталі' : 'Редагувати'}
                    </Link>

                    {onArchive && <button type="button" disabled={busy} onClick={() => onArchive(dish.id)}
                      className="rounded-lg border border-neutral-300 px-3 py-1.5 text-xs font-medium dark:border-neutral-700">
                      Архівувати
                    </button>}

                    {dish.status === 'published' && (
                      <button
                        type="button"
                        disabled={busy} onClick={() => onPause(dish.id)}
                        className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-100 dark:border-amber-700 dark:bg-amber-950/50 dark:text-amber-300"
                      >
                        Призупинити
                      </button>
                    )}

                    {dish.status === 'paused' && (
                      <button
                        type="button"
                        disabled={busy} onClick={() => onResume(dish.id)}
                        className="rounded-lg border border-emerald-300 bg-emerald-50 px-3 py-1.5 text-xs font-medium text-emerald-800 hover:bg-emerald-100 dark:border-emerald-700 dark:bg-emerald-950/50 dark:text-emerald-300"
                      >
                        Відновити
                      </button>
                    )}

                    {dish.status === 'draft' && (
                      <button
                        type="button"
                        disabled={busy} onClick={() => onSubmit(dish.id)}
                        className="rounded-lg border border-sky-300 bg-sky-50 px-3 py-1.5 text-xs font-medium text-sky-800 hover:bg-sky-100 dark:border-sky-700 dark:bg-sky-950/50 dark:text-sky-300"
                      >
                        На модерацію
                      </button>
                    )}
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
