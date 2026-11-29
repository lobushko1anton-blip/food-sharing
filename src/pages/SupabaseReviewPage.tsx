import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { DishReadError } from '../components/dishes/DishReadStatus';
import { ReviewForm, ReviewNotReceived, type ReviewValues } from '../components/reviews/ReviewForm';
import { ReviewCard } from '../components/reviews/ReviewsSection';
import { useAuth } from '../context/AuthContext';
import { useSupabaseDishRead } from '../hooks/useSupabaseDishRead';
import { supabaseBookingService, type SupabaseBooking } from '../services/supabaseBookingService';
import { supabaseDishService } from '../services/supabaseDishService';
import { supabaseReviewService, SupabaseReviewModerationError, type SupabaseReview, type SupabaseReviewInput } from '../services/supabaseReviewService';
import { bookingDetailsLink } from '../utils/messageLinks';

async function publicReviewLink(review: SupabaseReview, signal: AbortSignal) {
  if (review.hiddenAt !== null) return undefined;
  const dish = await supabaseDishService.getPublicById(review.dishId, signal).catch(() => null);
  return dish ? `/dishes/${encodeURIComponent(dish.id)}#reviews` : undefined;
}

export function SupabaseReviewPage() {
  const { id } = useParams();
  const { user } = useAuth();
  return id && user?.role === 'buyer' ? <ReviewBooking key={JSON.stringify([user.id, id])} id={id} accountId={user.id} /> : null;
}

function ReviewBooking({ id, accountId }: { id: string; accountId: string }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const options = { accountId, signal };
    const booking = await supabaseBookingService.getById(id, options);
    if (booking?.userId !== accountId) return null;
    const review = booking.status === 'received' ? await supabaseReviewService.getReviewForBooking(id, options) : null;
    return { booking, review, href: review ? await publicReviewLink(review, signal) : undefined };
  }, [id, accountId]);
  const { state, retry } = useSupabaseDishRead(load);
  if (state.status === 'loading') return <p role="status" className="panel">Завантажуємо відгук…</p>;
  if (state.status === 'error') return <DishReadError message="Не вдалося завантажити відгук." retry={retry} />;
  if (!state.data) return <div className="panel">Бронювання не знайдено або недоступне.</div>;
  const { booking, review, href } = state.data;
  if (booking.status !== 'received') return <ReviewNotReceived />;
  return review ? <WrittenReview review={review} href={href} /> : <CreateReview booking={booking} accountId={accountId} />;
}

function WrittenReview({ review, href, saved }: { review: SupabaseReview; href?: string; saved?: boolean }) {
  return <section className="max-w-3xl mx-auto space-y-5">
    <Link to={bookingDetailsLink(review.bookingId, false)} className="page-subtitle underline">← Мої бронювання</Link>
    <div className="panel">
      {saved ? <p role="status">Відгук збережено.</p> : <p>Відгук для цього бронювання вже існує.</p>}
      {href && <Link className="underline" to={href}>Переглянути страву</Link>}
    </div>
    <ReviewCard review={review} />
  </section>;
}

function CreateReview({ booking, accountId }: { booking: SupabaseBooking; accountId: string }) {
  const navigate = useNavigate();
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  const [retry, setRetry] = useState(false);
  const [written, setWritten] = useState<{ review: SupabaseReview; href?: string; saved: boolean }>();
  const lifetime = useRef<AbortController>();
  const inFlight = useRef(false);
  const prepared = useRef<SupabaseReviewInput>();

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  async function submit(values: ReviewValues) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted || inFlight.current) return;
    const input = prepared.current ?? { ...values, text: values.text.trim(), bookingId: booking.id };
    if (!input.text || input.text.length > 1000 || input.text.includes('\0')) {
      setError('Напишіть коментар до 1000 символів.');
      return;
    }
    inFlight.current = true;
    prepared.current = input;
    setPending(true);
    setError('');
    const options = { accountId, signal };
    try {
      const review = await supabaseReviewService.createReview(input, options);
      const href = await publicReviewLink(review, signal);
      if (signal.aborted) return;
      if (href) navigate(href, { state: { reviewCreatedForDish: review.dishId } });
      else setWritten({ review, saved: true });
    } catch (cause) {
      if (signal.aborted) return;
      const failure = cause instanceof SupabaseReviewModerationError ? cause : undefined;
      if (failure?.code === 'review_already_exists') {
        const review = await supabaseReviewService.getReviewForBooking(booking.id, options).catch(() => null);
        const href = review ? await publicReviewLink(review, signal) : undefined;
        if (signal.aborted) return;
        if (review) setWritten({ review, href, saved: false });
      }
      const uncertain = failure?.outcomeUnknown ?? true;
      if (!uncertain) prepared.current = undefined;
      setRetry(uncertain);
      setError(failure?.message ?? 'Не вдалося опублікувати відгук. Повторіть публікацію.');
    } finally {
      inFlight.current = false;
      if (!signal.aborted) setPending(false);
    }
  }

  if (written) return <WrittenReview {...written} />;
  return <ReviewForm dishTitle={booking.dishTitle} error={error} pending={pending} retry={retry}
    onSubmit={values => void submit(values)} />;
}
