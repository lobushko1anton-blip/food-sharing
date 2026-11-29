import { useEffect, useRef, useState } from 'react';
import { ProfileLayout, type ProfileMetric } from '../components/profile/ProfileLayout';
import { useAuth } from '../context/AuthContext';
import type { ProfileReviewPage, SupabaseProfileActivity } from '../services/supabaseProfileActivity';
import type { User, UserRole } from '../types/user';
import { formatRating } from '../utils/reviews';

type StatKey = keyof SupabaseProfileActivity['counts'] | 'rating';
const labelsByRole: Record<UserRole, readonly [StatKey, string][]> = {
  buyer: [
    ['allBookings', 'Усі бронювання'], ['activeBookings', 'Активні бронювання'],
    ['receivedBookings', 'Отримані замовлення'], ['writtenReviews', 'Залишені відгуки'],
  ],
  cook: [
    ['ownDishes', 'Мої страви'], ['activeBookings', 'Активні замовлення'],
    ['receivedBookings', 'Завершені замовлення'], ['rating', 'Рейтинг'],
  ],
  moderator: [
    ['pendingDishes', 'Очікують модерації'], ['approvedDishes', 'Схвалено оголошень'],
    ['rejectedDishes', 'Відхилено оголошень'], ['allDecisions', 'Усього перевірено'],
  ],
};

type ActivityState = { status: 'loading' | 'error' } | { status: 'ready'; data: SupabaseProfileActivity };
type ReviewHistory = ProfileReviewPage & { nextOffset: number };

export function SupabaseAccountPage() {
  const { user } = useAuth();
  return user ? <SupabaseAccountProfile key={`${user.id}:${user.role}`} user={user} /> : null;
}

function SupabaseAccountProfile({ user }: { user: User }) {
  const { id, role } = user;
  const [activity, setActivity] = useState<ActivityState>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<ReviewHistory>();
  const [historyStatus, setHistoryStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const historyRequest = useRef<AbortController | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    const { signal } = controller;
    void import('../services/supabaseProfileActivity')
      .then(({ loadSupabaseProfileActivity }) => loadSupabaseProfileActivity({ id, role }, signal))
      .then(data => {
        if (!signal.aborted) setActivity({ status: 'ready', data });
      }).catch(() => {
        if (!signal.aborted) setActivity({ status: 'error' });
      });
    return () => {
      controller.abort();
      historyRequest.current?.abort();
    };
  }, [id, role, attempt]);

  const data = activity.status === 'ready' ? activity.data : undefined;
  const recent = data?.reviewPage;

  function stopHistory() {
    historyRequest.current?.abort();
    historyRequest.current = null;
    setHistoryStatus('idle');
  }

  async function loadHistory() {
    if (!recent || !(history ?? recent).hasMore || historyRequest.current) return;
    const request = new AbortController();
    historyRequest.current = request;
    setHistoryStatus('loading');
    const rows = new Map((history ?? recent).reviews.map(review => [review.id, review]));
    let offset = history?.nextOffset ?? recent.reviews.length;
    try {
      const { loadSupabaseProfileReviewPage } = await import('../services/supabaseProfileActivity');
      let page: ProfileReviewPage;
      do {
        page = await loadSupabaseProfileReviewPage({ id, role }, offset, request.signal);
        if (request.signal.aborted) return;
        for (const review of page.reviews) rows.set(review.id, review);
        offset += page.reviews.length;
        setHistory({ reviews: [...rows.values()], hasMore: page.hasMore, nextOffset: offset });
      } while (page.hasMore);
      setHistoryStatus('idle');
    } catch {
      if (!request.signal.aborted) setHistoryStatus('error');
    } finally {
      if (historyRequest.current === request) historyRequest.current = null;
    }
  }

  const loading = activity.status === 'loading';
  const incomplete = activity.status === 'error' || data?.incomplete;
  const rating = data?.rating;
  const metrics: ProfileMetric[] = labelsByRole[role].map(([key, label]) => {
    if (key === 'rating' && rating) {
      return { label, value: formatRating(rating.rating), detail: `Отримано відгуків: ${rating.count}` };
    }
    const count = key === 'rating' ? undefined : data?.counts[key];
    return { label, value: count ?? (loading ? '—' : 'Недоступно'), compact: count === undefined && !loading };
  });

  return <ProfileLayout user={user} metrics={metrics} rating={rating} reviews={(history ?? recent)?.reviews ?? []}
    statisticsNotice={loading ? <p role="status" className="page-subtitle">Завантажуємо статистику…</p>
      : incomplete ? <div className="flex flex-wrap gap-x-3 gap-y-1 text-sm">
        <p role="status">Частина даних тимчасово недоступна.</p>
        <button type="button" className="font-semibold underline" onClick={() => {
          stopHistory();
          setExpanded(false);
          setHistory(undefined);
          setActivity({ status: 'loading' });
          setAttempt(current => current + 1);
        }}>Оновити дані профілю</button>
      </div> : undefined}
    reviewsMessage={loading ? 'Завантажуємо відгуки…' : !recent ? 'Відгуки тимчасово недоступні.' : undefined}
    reviewHistory={recent && {
      expanded, hasMore: (history ?? recent).hasMore, loading: historyStatus === 'loading', error: historyStatus === 'error',
      onToggle: () => {
        setExpanded(!expanded);
        if (expanded) stopHistory();
        else void loadHistory();
      },
      onRetry: () => void loadHistory(),
    }}
  />;
}
