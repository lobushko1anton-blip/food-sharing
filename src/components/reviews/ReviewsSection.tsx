import { useEffect, useId, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import type { Review } from '../../services/reviewService';
import { formatRating, formatReviewDate, reviewScore } from '../../utils/reviews';

const defaultVisibleCount = 6;
const controlClass = 'text-sm font-semibold text-brand-700 underline underline-offset-2 dark:text-brand-400';

type DisplayReview = Pick<Review, 'id' | 'dishId' | 'buyerName' | 'quality' | 'freshness' | 'text' | 'createdAt'> & { rating?: number };

export function ReviewCard({ review, showDishLink = false }: { review: DisplayReview; showDishLink?: boolean }) {
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  const textRef = useRef<HTMLParagraphElement>(null);
  const textId = useId();
  const date = formatReviewDate(review.createdAt);
  const score = review.rating ?? reviewScore(review);

  useEffect(() => {
    const paragraph = textRef.current;
    if (!paragraph || expanded) return;
    let active = true;
    const measure = () => {
      if (active) setOverflows(paragraph.scrollHeight > paragraph.clientHeight + 1);
    };
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(paragraph);
    if (!observer) window.addEventListener('resize', measure);
    void document.fonts?.ready.then(measure);
    return () => {
      active = false;
      observer?.disconnect();
      if (!observer) window.removeEventListener('resize', measure);
    };
  }, [expanded, review.text]);

  return <article className={showDishLink
    ? 'min-w-0 space-y-2 rounded-xl border border-brand-700/35 bg-white p-3 dark:bg-slate-800'
    : 'panel min-w-0 space-y-2'}>
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-sm">
      <strong className="min-w-0 [overflow-wrap:anywhere]">{review.buyerName || 'Покупець'}</strong>
      {score !== null && <span className="page-subtitle whitespace-nowrap">{formatRating(score)} / 5</span>}
    </div>
    <div className="flex flex-wrap items-baseline justify-between gap-x-3 gap-y-1 text-xs text-slate-600 dark:text-slate-300">
      {date ? <time dateTime={review.createdAt ?? undefined}>{date}</time> : <span>Дата відгуку невідома</span>}
      {score !== null && <span>Якість: {review.quality} · Свіжість: {review.freshness}</span>}
    </div>
    <p ref={textRef} id={textId} className={`whitespace-pre-wrap text-sm [overflow-wrap:anywhere] ${expanded ? '' : 'line-clamp-4'}`}>
      {review.text}
    </p>
    {(expanded || overflows || (showDishLink && review.dishId)) && <div className="flex flex-wrap gap-x-4 gap-y-2">
      {(expanded || overflows) && <button type="button" className={controlClass}
        aria-expanded={expanded} aria-controls={textId} onClick={() => setExpanded(current => !current)}>
        {expanded ? 'Згорнути' : 'Читати повністю'}
      </button>}
      {showDishLink && review.dishId && <Link to={`/dishes/${encodeURIComponent(review.dishId)}#reviews`} className={controlClass}>
        Переглянути страву
      </Link>}
    </div>}
  </article>;
}

export type ReviewHistoryControls = {
  expanded: boolean; hasMore: boolean; loading: boolean; error: boolean;
  onToggle: () => void; onRetry: () => void;
};

export function ReviewsSection({ reviews, title, emptyMessage, className, id, showDishLink = false, summary, history, totalCount }: {
  reviews: readonly DisplayReview[]; title: string; emptyMessage: string; className: string; id?: string;
  showDishLink?: boolean; summary?: string; history?: ReviewHistoryControls; totalCount?: number;
}) {
  const [localExpanded, setLocalExpanded] = useState(false);
  const expanded = history?.expanded ?? localExpanded;
  const headingId = useId();
  const listId = useId();
  const hasMore = reviews.length > defaultVisibleCount || history?.hasMore || history?.expanded;
  const visible = expanded ? reviews : reviews.slice(0, defaultVisibleCount);
  const count = totalCount ?? reviews.length;

  return <section id={id} tabIndex={id ? -1 : undefined} aria-labelledby={headingId} className={className}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 id={headingId} className={showDishLink ? 'text-xl font-semibold' : 'text-2xl font-semibold'}>
          {title}{!showDishLink && ` (${count})`}
        </h2>
        {summary && <p className="page-subtitle mt-1 text-sm">{summary}</p>}
      </div>
      {hasMore && <button type="button" onClick={history?.onToggle ?? (() => setLocalExpanded(current => !current))}
        aria-controls={listId} aria-expanded={expanded}
        className="min-h-10 rounded-xl border border-brand-700/50 bg-white px-3 py-2 text-sm font-semibold text-brand-700 dark:bg-slate-800 dark:text-brand-400">
        {expanded ? 'Згорнути' : `Показати всі відгуки${showDishLink ? '' : ` (${count})`}`}
      </button>}
    </div>
    {visible.length ? <div id={listId} className="grid items-start gap-3 sm:grid-cols-2">
      {visible.map(review => <ReviewCard key={review.id} review={review} showDishLink={showDishLink}/>)}
    </div> : <p className={showDishLink ? 'text-sm text-slate-600 dark:text-slate-300' : 'panel'}>{emptyMessage}</p>}
    {expanded && history?.loading && <p role="status" className="page-subtitle">Завантажуємо решту відгуків…</p>}
    {expanded && history?.error && <div className="flex flex-wrap items-baseline gap-2 text-sm">
      <p role="alert">Не вдалося завантажити решту відгуків.</p>
      <button type="button" className={controlClass} onClick={history.onRetry}>Повторити завантаження</button>
    </div>}
  </section>;
}
