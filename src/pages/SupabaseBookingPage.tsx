import { useCallback, useEffect, useRef } from 'react';
import { useParams } from 'react-router-dom';
import { DishReadError } from '../components/dishes/DishReadStatus';
import { SupabaseDishImage } from '../components/dishes/SupabaseDishImage';
import { useAuth } from '../context/AuthContext';
import { useSupabaseDishRead } from '../hooks/useSupabaseDishRead';
import { SupabaseBookingError, supabaseBookingService, type SupabaseBookingRequest } from '../services/supabaseBookingService';
import { supabaseDishService, type SupabaseDishWithPhotos } from '../services/supabaseDishService';
import { loadPublicDishSellers, publicDishPhotos, toPublicDish } from '../services/supabasePublicCatalog';
import type { User } from '../types/user';
import { BookingForm } from './BookingPage';

export function SupabaseBookingPage() {
  const { user } = useAuth();
  const { id } = useParams<{ id: string }>();
  return user && id ? <PublicBooking key={`${user.id}:${id}`} user={user} id={id} /> : null;
}

function PublicBooking({ user, id }: { user: User; id: string }) {
  const load = useCallback(async (signal: AbortSignal) => {
    const row = await supabaseDishService.getPublicById(id, signal);
    if (!row) return null;
    const sellers = await loadPublicDishSellers([row], signal).catch(() => {
      signal.throwIfAborted();
      return null;
    });
    return { row, dish: toPublicDish(row, sellers?.get(row.ownerId)) };
  }, [id]);
  const { state, retry } = useSupabaseDishRead(load);
  if (state.status === 'loading') return <p role="status" className="panel">Завантажуємо страву…</p>;
  if (state.status === 'error') return <DishReadError message="Не вдалося завантажити страву." retry={retry} />;
  if (!state.data) return <BookingForm user={user} />;
  return <ServerBookingForm user={user} {...state.data} />;
}

function ServerBookingForm({ user, row, dish }: {
  user: User; row: SupabaseDishWithPhotos; dish: ReturnType<typeof toPublicDish>;
}) {
  const lifetime = useRef<AbortController | null>(null);
  const attempt = useRef<SupabaseBookingRequest | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  async function save(portions: number, pickupAt: string, comment: string) {
    const signal = lifetime.current?.signal;
    if (!signal || signal.aborted) return { ok: false, ignore: true };
    const options = { accountId: user.id, signal };
    const retrying = attempt.current !== null;
    try {
      attempt.current ??= await supabaseBookingService.prepareBooking({ dishId: dish.id, portions, pickupAt, comment }, options);
      const booking = await supabaseBookingService.createBooking(attempt.current, options);
      return { ok: true, ignore: signal.aborted, accountId: user.id, bookedTitle: booking.dishTitle };
    } catch (cause) {
      if (signal.aborted) return { ok: false, ignore: true };
      const failure = cause instanceof SupabaseBookingError ? cause : null;
      // Once sent, retain the same request until a response settles whether it was applied.
      const retrySameRequest = attempt.current !== null && (!failure || failure.outcomeUnknown
        || (retrying && ['unauthenticated', 'forbidden', 'account_changed', 'configuration_error'].includes(failure.code)));
      if (!retrySameRequest) attempt.current = null;
      return {
        ok: false, retrySameRequest,
        error: failure?.message ?? 'Не вдалося створити бронювання.',
        pickupIssue: failure?.code === 'invalid_pickup' ? 'invalid' as const : undefined,
        field: failure?.code === 'insufficient_portions' ? 'portions' as const : undefined,
      };
    }
  }

  return <BookingForm dish={dish} user={user} save={save} server
    cover={<SupabaseDishImage photo={publicDishPhotos(row)[0]} alt={dish.title} lazy={false} className="h-20 w-20 shrink-0 rounded-xl" />}
  />;
}
