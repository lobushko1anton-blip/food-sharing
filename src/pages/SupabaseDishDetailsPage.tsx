import { lazy, Suspense, useCallback, useState } from 'react';
import { useParams } from 'react-router-dom';
import { DishReadError } from '../components/dishes/DishReadStatus';
import { SupabaseDishImage } from '../components/dishes/SupabaseDishImage';
import { useSupabaseDishRead } from '../hooks/useSupabaseDishRead';
import { useAuth } from '../context/AuthContext';
import type { SupabaseDishWithPhotos } from '../services/supabaseDishService';
import { loadPublicDishSellers, publicDishPhotos, toPublicDish } from '../services/supabasePublicCatalog';
import { DishBookingLink, DishDetailsView, DishMessageLink, DishUnavailable } from './DishDetailsPage';

const SupabaseDishReviews = lazy(() => import('../components/reviews/SupabaseDishReviews')
  .then(module => ({ default: module.SupabaseDishReviews })));

export function SupabaseDishDetailsPage() {
  const { id } = useParams<{ id: string }>();
  if (!id) return <DishUnavailable server />;
  return <PublicDishDetails key={id} id={id} />;
}

function PublicDishDetails({ id }: { id: string }) {
  const { user } = useAuth();
  const load = useCallback(async (signal: AbortSignal) => {
    const { supabaseDishService } = await import('../services/supabaseDishService');
    signal.throwIfAborted();
    const row = await supabaseDishService.getPublicById(id, signal);
    if (!row) return null;
    const sellers = await loadPublicDishSellers([row], signal).catch(() => {
      signal.throwIfAborted();
      return null;
    });
    return { row, seller: sellers?.get(row.ownerId) };
  }, [id]);
  const { state, retry } = useSupabaseDishRead(load);
  if (state.status === 'loading') return <p role="status" className="panel">Завантажуємо страву…</p>;
  if (state.status === 'error') return <DishReadError message="Не вдалося завантажити страву." retry={retry} />;
  if (!state.data) return <DishUnavailable server />;

  const { row, seller } = state.data;
  return <DishDetailsView dish={toPublicDish(row, seller)} sellerRating={seller} gallery={<PublicDishGallery row={row} />}
    actions={<>
      {user?.role === 'buyer' && user.id !== row.ownerId && <DishMessageLink dishId={row.id} ownerId={row.ownerId} />}
      <div className="pt-2"><DishBookingLink id={row.id} /></div>
    </>}
    feedback={<Suspense fallback={<p role="status" className="panel">Завантажуємо відгуки…</p>}>
      <SupabaseDishReviews key={user?.id ?? 'guest'} dishId={row.id} />
    </Suspense>}
  />;
}

function PublicDishGallery({ row }: { row: SupabaseDishWithPhotos }) {
  const photos = publicDishPhotos(row);
  const [active, setActive] = useState(0);
  return <>
    <SupabaseDishImage photo={photos[active]} alt={`${row.title} — фото ${active + 1}`} lazy={false}
      className="aspect-[16/10] w-full rounded-2xl border border-slate-200 dark:border-slate-800" />
    {photos.length > 1 && <div className="mt-3 grid grid-cols-5 gap-2" aria-label="Галерея фотографій страви">
      {photos.map((photo, index) => <button type="button" key={photo.id} onClick={() => setActive(index)}
        className={`aspect-square overflow-hidden rounded-lg border-2 ${active === index ? 'border-brand-700' : 'border-transparent'}`}
        aria-label={`Показати фото ${index + 1}`} aria-pressed={active === index}>
        <SupabaseDishImage photo={photo} alt="" className="h-full w-full" />
      </button>)}
    </div>}
  </>;
}
