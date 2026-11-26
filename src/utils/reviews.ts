const ratingFormat = new Intl.NumberFormat('uk-UA', { minimumFractionDigits: 1, maximumFractionDigits: 1 });
const countPlural = new Intl.PluralRules('uk-UA');
const dateFormat = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

type Score = { quality: number; freshness: number };
export type RatingSummary = { rating: number | null; count: number };

export function reviewScore({ quality, freshness }: Score): number | null {
  if (![quality, freshness].every(score => Number.isInteger(score) && score >= 1 && score <= 5)) return null;
  return (quality + freshness) / 2;
}

export function summarizeRatings(reviews: readonly Score[]): RatingSummary {
  const scores = reviews.map(reviewScore).filter((score): score is number => score !== null);
  return { rating: scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null, count: reviews.length };
}

export function formatRating(rating: number | null): string {
  return rating === null ? 'Ще немає оцінок' : `★ ${ratingFormat.format(rating)}`;
}

export function formatRatingSummary({ rating, count }: RatingSummary): string {
  if (rating === null) return formatRating(rating);
  const noun = countPlural.select(count);
  return `${formatRating(rating)} · ${count} ${noun === 'one' ? 'відгук' : noun === 'few' ? 'відгуки' : 'відгуків'}`;
}

function reviewTimestamp(value?: string | null): number | null {
  if (typeof value !== 'string') return null;
  const parts = /^(\d{4}-\d{2}-(\d{2}))T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.exec(value);
  if (!parts || new Date(`${parts[1]}T00:00:00Z`).getUTCDate() !== Number(parts[2])) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

export function formatReviewDate(value?: string | null): string | null {
  const timestamp = reviewTimestamp(value);
  return timestamp === null ? null : dateFormat.format(timestamp);
}

export function newestReviewsFirst<T extends { createdAt?: string | null }>(reviews: readonly T[]): T[] {
  return reviews.map(review => ({ review, timestamp: reviewTimestamp(review.createdAt) ?? -Infinity }))
    .sort((left, right) => right.timestamp - left.timestamp)
    .map(({ review }) => review);
}
