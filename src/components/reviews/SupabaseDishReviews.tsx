import { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useSupabaseDishRead } from '../../hooks/useSupabaseDishRead';
import { supabaseReviewService, type SupabasePublicReview } from '../../services/supabaseReviewService';
import { formatRatingSummary } from '../../utils/reviews';
import { DishReadError } from '../dishes/DishReadStatus';
import { ReviewsSection } from './ReviewsSection';

const previewSize = 6;
const historyPageSize = 50;

type History = { reviews: SupabasePublicReview[]; hasMore: boolean; offset: number };

export function SupabaseDishReviews({ dishId }: { dishId: string }) {
  const { hash, key, state: navigationState } = useLocation();
  const section = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [history, setHistory] = useState<History>();
  const [historyStatus, setHistoryStatus] = useState<'idle' | 'loading' | 'error'>('idle');
  const historyRequest = useRef<AbortController>();
  const load = useCallback(async (signal: AbortSignal) => {
    const [rows, rating] = await Promise.all([
      supabaseReviewService.listDishReviews(dishId, { limit: previewSize + 1 }, signal),
      supabaseReviewService.getDishRating(dishId, signal),
    ]);
    return { reviews: rows.slice(0, previewSize), rating, hasMore: rows.length > previewSize };
  }, [dishId]);
  const { state, retry } = useSupabaseDishRead(load);
  const data = state.status === 'ready' ? state.data : undefined;

  useEffect(() => {
    if (hash !== '#reviews') return;
    section.current?.focus({ preventScroll: true });
    section.current?.scrollIntoView({ block: 'start' });
  }, [hash, key]);

  useEffect(() => () => historyRequest.current?.abort(), []);

  async function loadHistory() {
    if (!data || !(history ?? data).hasMore || historyRequest.current) return;
    const request = new AbortController();
    historyRequest.current = request;
    setHistoryStatus('loading');
    const all = new Map((history ?? data).reviews.map(review => [review.id, review]));
    let offset = history?.offset ?? data.reviews.length;
    try {
      let hasMore: boolean;
      do {
        const rows = await supabaseReviewService.listDishReviews(dishId, { offset, limit: historyPageSize + 1 }, request.signal);
        if (request.signal.aborted) return;
        const page = rows.slice(0, historyPageSize);
        for (const review of page) all.set(review.id, review);
        offset += page.length;
        hasMore = rows.length > historyPageSize;
        setHistory({ reviews: [...all.values()], hasMore, offset });
      } while (hasMore);
      setHistoryStatus('idle');
    } catch {
      if (!request.signal.aborted) setHistoryStatus('error');
    } finally {
      if (historyRequest.current === request) historyRequest.current = undefined;
    }
  }

  function toggleHistory() {
    setExpanded(!expanded);
    if (!expanded) void loadHistory();
    else {
      historyRequest.current?.abort();
      historyRequest.current = undefined;
      setHistoryStatus('idle');
    }
  }

  return <section id="reviews" ref={section} tabIndex={-1} aria-label="Відгуки покупців" className="mt-10 scroll-mt-24 space-y-4">
    {navigationState?.reviewCreatedForDish === dishId && <p role="status" className="panel">Відгук збережено.</p>}
    {state.status === 'loading' && <p role="status" className="panel">Завантажуємо відгуки…</p>}
    {state.status === 'error' && <DishReadError message="Не вдалося завантажити відгуки." retry={retry} />}
    {data && <ReviewsSection title="Відгуки покупців" className="space-y-4"
      reviews={(history ?? data).reviews} totalCount={data.rating?.count}
      summary={data.rating && data.rating.count > 0 ? `Рейтинг страви: ${formatRatingSummary(data.rating)}` : undefined}
      emptyMessage="Ще немає відгуків про цю страву."
      history={{ expanded, hasMore: (history ?? data).hasMore, loading: historyStatus === 'loading', error: historyStatus === 'error',
        onToggle: toggleHistory, onRetry: () => void loadHistory() }} />}
  </section>;
}
