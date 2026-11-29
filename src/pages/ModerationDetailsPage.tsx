import React, { useState, type ReactNode } from 'react';
import { Link, useParams } from 'react-router-dom';
import { ExpirationBadge } from '../components/ExpirationBadge';
import { DishPublicCode } from '../components/dishes/DishPublicCode';
import { useAuth } from '../context/AuthContext';
import { useNow } from '../hooks/useNow';
import { dishService } from '../services/dishService';
import { moderationService, type ModerationDecision } from '../services/moderationService';
import type { Dish, DishStatus } from '../types/dish';
import { formatDishAddress } from '../utils/address';
import { getExpirationInfo } from '../utils/expiration';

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

const formatDateTime = (iso?: string): string => {
  if (!iso) return '—';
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

export const ModerationDetailsPage: React.FC = () => {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const nowMs = useNow();

  const [dish, setDish] = useState<Dish | undefined>(() =>
    id ? dishService.getById(id) : undefined,
  );
  const [history, setHistory] = useState<ModerationDecision[]>(() =>
    id ? moderationService.getDecisionHistory(id) : [],
  );
  const [rejectReason, setRejectReason] = useState('');
  const [feedback, setFeedback] = useState<ModerationFeedback | null>(null);

  if (!user || user.role !== 'moderator') {
    return (
      <section className="mx-auto max-w-2xl px-4 py-12 text-center font-['Onest',sans-serif]">
        <div className="rounded-2xl border border-rose-200 bg-[#FDE2E4]/60 p-8 dark:border-rose-900 dark:bg-rose-950/30">
          <h1 className="text-xl font-bold text-neutral-900 dark:text-neutral-100">
            Доступ обмежено
          </h1>
          <p className="mt-2 text-sm text-neutral-700 dark:text-neutral-300">
            Перегляд і модерація оголошень доступні лише користувачам із роллю «Модератор».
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

  if (!dish || !id) return <ModerationDishUnavailable />;

  const refreshState = () => {
    setDish(dishService.getById(id));
    setHistory(moderationService.getDecisionHistory(id));
  };

  const handleApprove = () => {
    setFeedback(null);
    const res = moderationService.approveDish(user, dish.id, nowMs);
    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error ?? 'Не вдалося схвалити оголошення.' });
      return;
    }
    setFeedback({
      type: 'success',
      text: 'Оголошення схвалено та опубліковано в каталозі.',
    });
    refreshState();
  };

  const handleReject = (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const res = moderationService.rejectDish(user, dish.id, rejectReason, nowMs);
    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error ?? 'Не вдалося відхилити оголошення.' });
      return;
    }
    setRejectReason('');
    setFeedback({
      type: 'success',
      text: 'Оголошення відхилено. Причину збережено для кухаря.',
    });
    refreshState();
  };

  return <ModerationDetailsView dish={dish} history={history} feedback={feedback} rejectReason={rejectReason}
    setRejectReason={setRejectReason} approve={handleApprove} reject={handleReject} />;
};

export type ModerationFeedback = { type: 'error' | 'success'; text: string };

export function ModerationDishUnavailable() {
  return (
      <section className="mx-auto max-w-2xl px-4 py-12 text-center font-['Onest',sans-serif]">
        <h1 className="text-xl font-bold text-neutral-900 dark:text-neutral-100">
          Оголошення не знайдено
        </h1>
        <Link
          to="/moderation"
          className="mt-4 inline-block rounded-xl bg-[#166534] px-5 py-2.5 text-sm font-semibold text-white transition hover:bg-[#25B359]"
        >
          Повернутися до черги модерації
        </Link>
      </section>
  );
}

export function ModerationDetailsView({ dish, history, feedback, photo, approve, reject, rejectReason,
  setRejectReason, locked = false, extraAction }: {
  dish: Dish; history: ModerationDecision[]; feedback: ModerationFeedback | null; photo?: ReactNode;
  approve: () => void; reject: (event: React.FormEvent) => void; rejectReason: string;
  setRejectReason: (reason: string) => void; locked?: boolean; extraAction?: ReactNode;
}) {
  const now = useNow();
  const isExpired = getExpirationInfo(dish.expiresAt, now).isExpired;
  const statusInfo = STATUS_META[dish.status];
  const isPending = dish.status === 'pending';

  return (
    <section className="mx-auto max-w-5xl px-4 py-8 font-['Onest',sans-serif]">
      <div className="mb-6 flex flex-wrap items-center justify-between gap-3">
        <Link
          to="/moderation"
          className="text-sm font-medium text-neutral-600 transition hover:text-[#166534] dark:text-neutral-400 dark:hover:text-[#25B359]"
        >
          ← Повернутися до списку модерації
        </Link>
        <span
          className={`rounded-full border px-3 py-1 text-xs font-semibold ${statusInfo.className}`}
        >
          {statusInfo.label}
        </span>
      </div>

      {feedback && (
        <div
          role={feedback.type === 'error' ? 'alert' : 'status'}
          className={`mb-6 rounded-xl border px-4 py-3 text-sm ${
            feedback.type === 'error'
              ? 'border-rose-300 bg-[#FDE2E4] text-rose-900 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200'
              : 'border-[#25B359]/40 bg-[#25B359]/15 text-[#166534] dark:border-[#25B359]/40 dark:bg-[#166534]/40 dark:text-emerald-200'
          }`}
        >
          {feedback.text}
        </div>
      )}

      <div className="grid gap-6 lg:grid-cols-3">
        {/* Інформація про оголошення */}
        <div className="space-y-6 lg:col-span-2">
          <div className="overflow-hidden rounded-2xl border border-neutral-200 bg-white shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
            <div className="h-64 w-full bg-neutral-100 sm:h-80 dark:bg-neutral-800">
              {photo ?? <img
                src={dish.imageUrl}
                alt={dish.title}
                className="h-full w-full object-cover"
              />}
            </div>

            <div className="p-6">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <span className="text-xs font-medium uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                    {dish.category}
                  </span>
                  <h1 className="mt-1 text-2xl font-bold text-neutral-900 dark:text-neutral-100">
                    {dish.title}
                  </h1>
                  <DishPublicCode code={dish.publicCode} className="mt-1"/>
                </div>
                <div className="text-right">
                  <p className="text-xl font-bold text-[#166534] dark:text-[#25B359]">
                    {dish.isFree ? 'Безоплатно' : `${dish.price} ₴`}
                  </p>
                  <p className="text-xs text-neutral-500 dark:text-neutral-400">
                    Доступно порцій: <strong className="text-neutral-800 dark:text-neutral-200">{dish.portionsAvailable}</strong>
                  </p>
                </div>
              </div>

              <div className="mt-4">
                <ExpirationBadge expiresAt={dish.expiresAt} />
              </div>

              <div className="mt-5 border-t border-neutral-100 pt-5 dark:border-neutral-800">
                <h2 className="text-sm font-semibold text-neutral-900 dark:text-neutral-100">
                  Опис страви
                </h2>
                <p className="mt-2 whitespace-pre-line text-sm leading-relaxed text-neutral-700 dark:text-neutral-300">
                  {dish.description}
                </p>
              </div>

              <div className="mt-5 grid gap-4 border-t border-neutral-100 pt-5 sm:grid-cols-2 dark:border-neutral-800">
                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                    Інгредієнти
                  </h3>
                  {dish.ingredients.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {dish.ingredients.map((item) => (
                        <span
                          key={item}
                          className="rounded-lg bg-neutral-100 px-2.5 py-1 text-xs text-neutral-700 dark:bg-neutral-800 dark:text-neutral-300"
                        >
                          {item}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1 text-sm text-neutral-500">Не вказано</p>
                  )}
                </div>

                <div>
                  <h3 className="text-xs font-semibold uppercase tracking-wide text-neutral-500 dark:text-neutral-400">
                    Алергени
                  </h3>
                  {dish.allergens.length > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {dish.allergens.map((allergen) => (
                        <span
                          key={allergen}
                          className="rounded-lg bg-[#FDE2E4] px-2.5 py-1 text-xs font-medium text-rose-900 dark:bg-rose-950/60 dark:text-rose-200"
                        >
                          {allergen}
                        </span>
                      ))}
                    </div>
                  ) : (
                    <p className="mt-1 text-sm text-neutral-500">Не вказано</p>
                  )}
                </div>
              </div>

              <div className="mt-5 grid gap-3 border-t border-neutral-100 pt-5 text-sm sm:grid-cols-2 dark:border-neutral-800">
                <div>
                  <span className="text-neutral-500 dark:text-neutral-400">Кухар: </span>
                  <span className="font-medium text-neutral-900 dark:text-neutral-100">
                    {dish.seller.name}
                  </span>
                </div>
                <div>
                  <span className="text-neutral-500 dark:text-neutral-400">Адреса: </span>
                  <span className="font-medium text-neutral-900 dark:text-neutral-100">
                    {formatDishAddress(dish)}
                  </span>
                </div>
                <div>
                  <span className="text-neutral-500 dark:text-neutral-400">Створено: </span>
                  <span className="text-neutral-800 dark:text-neutral-200">
                    {formatDateTime(dish.createdAt)}
                  </span>
                </div>
                <div>
                  <span className="text-neutral-500 dark:text-neutral-400">Оновлено: </span>
                  <span className="text-neutral-800 dark:text-neutral-200">
                    {formatDateTime(dish.updatedAt)}
                  </span>
                </div>
              </div>
            </div>
          </div>

          {/* Історія рішень */}
          {history.length > 0 && (
            <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
              <h2 className="text-base font-bold text-neutral-900 dark:text-neutral-100">
                Історія модерації
              </h2>
              <ul className="mt-4 space-y-3">
                {history.map((entry) => (
                  <li
                    key={entry.id}
                    className={`rounded-xl border p-3.5 text-sm ${
                      entry.decision === 'rejected'
                        ? 'border-rose-200 bg-[#FDE2E4]/50 dark:border-rose-900 dark:bg-rose-950/30'
                        : 'border-[#25B359]/30 bg-[#25B359]/10 dark:border-[#25B359]/30 dark:bg-[#166534]/20'
                    }`}
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-neutral-900 dark:text-neutral-100">
                        {entry.decision === 'approved' ? 'Схвалено' : 'Відхилено'} — {entry.moderatorName}
                      </span>
                      <span className="text-xs text-neutral-600 dark:text-neutral-400">
                        {formatDateTime(entry.decidedAt)}
                      </span>
                    </div>
                    <p className="mt-1 text-xs text-neutral-500 dark:text-neutral-400">
                      ID модератора: {entry.moderatorId}
                    </p>
                    {entry.reason && (
                      <p className="mt-2 text-sm text-rose-950 dark:text-rose-200">
                        <strong>Причина:</strong> {entry.reason}
                      </p>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>

        {/* Панель рішення модератора */}
        <aside className="space-y-4">
          <div className="rounded-2xl border border-neutral-200 bg-white p-6 shadow-sm dark:border-neutral-800 dark:bg-neutral-900">
            <h2 className="text-lg font-bold text-neutral-900 dark:text-neutral-100">
              Рішення модератора
            </h2>

            {!isPending ? (
              <div className="mt-4 rounded-xl border border-neutral-200 bg-neutral-50 p-4 text-sm text-neutral-700 dark:border-neutral-700 dark:bg-neutral-800/60 dark:text-neutral-300">
                Це оголошення вже оброблене або не перебуває в статусі «На модерації». Повторне рішення недоступне.
              </div>
            ) : (
              <div className="mt-4 space-y-5">
                {isExpired && (
                  <div className="rounded-xl border border-rose-300 bg-[#FDE2E4] p-3.5 text-xs font-medium text-rose-900 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200">
                    Строк придатності цієї страви вже минув. Схвалення заблоковано — ви можете лише відхилити оголошення.
                  </div>
                )}

                <div>
                  <button
                    type="button"
                    disabled={isExpired || locked}
                    onClick={approve}
                    className="w-full rounded-xl bg-[#25B359] px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-[#166534] disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Схвалити та опублікувати
                  </button>
                </div>

                <form
                  noValidate
                  onSubmit={reject}
                  className="space-y-3 border-t border-neutral-100 pt-5 dark:border-neutral-800"
                >
                  <label
                    htmlFor="reject-reason"
                    className="block text-sm font-semibold text-neutral-800 dark:text-neutral-200"
                  >
                    Причина відхилення *
                  </label>
                  <textarea
                    id="reject-reason"
                    rows={4}
                    disabled={locked}
                    value={rejectReason}
                    onChange={(e) => setRejectReason(e.target.value)}
                    placeholder="Опишіть, що саме потрібно виправити кухарю..."
                    className="w-full rounded-xl border border-neutral-300 bg-transparent px-3 py-2 text-sm text-neutral-900 placeholder:text-neutral-400 focus:border-rose-500 focus:outline-none dark:border-neutral-700 dark:text-neutral-100"
                  />
                  <button
                    type="submit"
                    disabled={locked}
                    className="w-full rounded-xl border border-rose-300 bg-[#FDE2E4] px-4 py-2.5 text-sm font-semibold text-rose-900 transition hover:bg-rose-200 dark:border-rose-800 dark:bg-rose-950/60 dark:text-rose-200 dark:hover:bg-rose-900/60 disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    Відхилити оголошення
                  </button>
                </form>
              </div>
            )}
            {extraAction}
          </div>
        </aside>
      </div>
    </section>
  );
}
