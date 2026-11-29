import { useEffect, useState, type FC, type ReactNode } from 'react';
import { Link, useLocation, useParams } from 'react-router-dom';
import { ArrowLeft, MapPin, Users, AlertTriangle, ChefHat, ShoppingBag, MessageCircle } from 'lucide-react';
import { dishService, getDishImages } from '../services/dishService';
import { ExpirationBadge } from '../components/ExpirationBadge';
import { DishPublicCode } from '../components/dishes/DishPublicCode';
import { ReviewsSection } from '../components/reviews/ReviewsSection';
import { useNow } from '../hooks/useNow';
import { useAuth } from '../context/AuthContext';
import { reviewService } from '../services/reviewService';
import { formatDishAddress } from '../utils/address';
import { messageLink } from '../utils/messageLinks';
import { formatRatingSummary, summarizeRatings, type RatingSummary } from '../utils/reviews';
import type { Dish } from '../types/dish';

export const DishDetailsPage: FC = () => {
  const { id } = useParams<{ id: string }>();
  const { hash, key } = useLocation();
  const now = useNow(30_000);
  const { user } = useAuth();
  const dish = id ? dishService.getById(id) : undefined;
  const [activePhoto, setActivePhoto] = useState(0);

  useEffect(() => {
    if (hash !== '#reviews') return;
    const section = document.getElementById('reviews');
    section?.focus({ preventScroll: true });
    section?.scrollIntoView({ block: 'start' });
  }, [hash, key, id]);

  if (!dish) return <DishUnavailable />;

  const images = getDishImages(dish);
  const displayedPhoto = images[activePhoto] ?? images[0];
  const reviews = reviewService.getByDish(dish.id);
  const dishRating = summarizeRatings(reviews);
  const sellerRating = reviewService.getSellerRatings().get(dish.ownerId) ?? { rating: null, count: 0 };
  const isPublished = dish.status === 'published';
  const isExpired = dishService.isExpired(dish.expiresAt, now);
  const isAvailable = dishService.isBookable(dish, now);

  const unavailableLabel = !isPublished
    ? 'Оголошення наразі недоступне'
    : isExpired
      ? 'Строк придатності закінчився'
      : 'Немає вільних порцій';

  return <DishDetailsView dish={dish} sellerRating={sellerRating}
    gallery={<>
      <div className="rounded-2xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-800 aspect-[16/10]">
        {displayedPhoto ? <img src={displayedPhoto} alt={`${dish.title} — фото ${activePhoto + 1}`} className="w-full h-full object-cover" /> : <p className="flex h-full items-center justify-center text-sm text-slate-500">Фото не додано</p>}
      </div>
      {images.length > 1 && <div className="mt-3 grid grid-cols-5 gap-2" aria-label="Галерея фотографій страви">{images.map((photo, index) => <button type="button" key={`${index}-${photo.slice(0,30)}`} onClick={() => setActivePhoto(index)} className={`aspect-square overflow-hidden rounded-lg border-2 ${activePhoto === index ? 'border-brand-700' : 'border-transparent'}`} aria-label={`Показати фото ${index+1}`} aria-pressed={activePhoto === index}><img src={photo} alt="" className="h-full w-full object-cover"/></button>)}</div>}
    </>}
    actions={<>
      {user?.role === 'buyer' && user.id !== dish.ownerId && <DishMessageLink dishId={dish.id} ownerId={dish.ownerId} />}
      <div className="pt-2">
        {isAvailable ? <DishBookingLink id={dish.id} /> : <button type="button" disabled className="w-full py-3 px-4 rounded-xl bg-slate-200 dark:bg-slate-800 text-slate-500 dark:text-slate-400 font-medium cursor-not-allowed">
          {unavailableLabel}
        </button>}
      </div>
    </>}
    feedback={<ReviewsSection key={dish.id} id="reviews" title="Відгуки покупців" reviews={reviews}
      summary={reviews.length ? `Рейтинг страви: ${formatRatingSummary(dishRating)}` : undefined}
      emptyMessage="Ще немає відгуків про цю страву." className="mt-10 scroll-mt-24 space-y-4"/>}
  />;
};

export function DishMessageLink({ dishId, ownerId }: { dishId: string; ownerId: string }) {
  return <Link to={messageLink({ dishId, peerId: ownerId })}
    className="inline-flex gap-2 items-center justify-center px-4 py-3 rounded-xl border border-brand-700 text-brand-700 dark:text-brand-400 text-sm font-semibold">
    <MessageCircle size={17}/>Написати продавцеві
  </Link>;
}

export function DishBookingLink({ id }: { id: string }) {
  return <Link to={`/dishes/${id}/book`} className="w-full inline-flex items-center justify-center gap-2 py-3 px-4 rounded-xl bg-brand-700 hover:bg-brand-600 text-white font-semibold transition-colors">
    <ShoppingBag className="w-5 h-5" /> Забронювати страву
  </Link>;
}

export function DishUnavailable({ server = false }: { server?: boolean }) {
  return <div className="text-center py-16 space-y-4">
    <h1 className="text-2xl font-bold">Страву не знайдено</h1>
    <p className="text-slate-500">{server ? 'Оголошення більше недоступне або посилання некоректне.' : 'Можливо, оголошення було видалено або посилання некоректне.'}</p>
    <Link to="/" className="inline-flex items-center gap-2 text-brand-700 dark:text-brand-400 hover:underline font-medium">
      <ArrowLeft className="w-4 h-4" />
      Повернутися до каталогу
    </Link>
  </div>;
}

export function DishDetailsView({ dish, sellerRating, gallery, actions, feedback }: {
  dish: Dish; sellerRating?: RatingSummary; gallery: ReactNode; actions: ReactNode; feedback?: ReactNode;
}) {
  return (
    <div className="space-y-6">
      <Link
        to="/"
        className="inline-flex items-center gap-2 text-sm font-medium text-slate-600 dark:text-slate-400 hover:text-brand-700 dark:hover:text-brand-400 transition-colors"
      >
        <ArrowLeft className="w-4 h-4" />
        Назад до каталогу
      </Link>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-8">
        <div className="lg:col-span-7">{gallery}</div>

        <div className="lg:col-span-5 flex flex-col gap-5">
          <div className="space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium text-brand-700 dark:text-brand-400">{dish.category}</span>
              <ExpirationBadge expiresAt={dish.expiresAt} />
            </div>
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white">{dish.title}</h1>
            <DishPublicCode code={dish.publicCode}/>
            <p className="text-2xl font-bold text-brand-700 dark:text-brand-400">
              {dish.isFree ? 'Безоплатно' : `${dish.price} ₴`}
            </p>
          </div>

          <p className="text-slate-600 dark:text-slate-300 leading-relaxed">{dish.description}</p>

          <div className="grid grid-cols-2 gap-3 p-4 rounded-2xl bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-sm">
            <div className="flex items-center gap-2">
              <Users className="w-4 h-4 text-brand-500" />
              <span>Порцій: <strong>{dish.portionsAvailable}</strong></span>
            </div>
            <div className="flex min-w-0 items-start gap-2">
              <MapPin className="w-4 h-4 text-brand-500 shrink-0" />
              <span className="min-w-0 break-words">{formatDishAddress(dish)}</span>
            </div>
          </div>

          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Інгредієнти
            </h2>
            <div className="flex flex-wrap gap-2">
              {dish.ingredients.map((item) => (
                <span
                  key={item}
                  className="px-3 py-1 rounded-full text-xs font-medium bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                >
                  {item}
                </span>
              ))}
            </div>
          </div>

          <div>
            <h2 className="text-sm font-semibold uppercase tracking-wider text-slate-500 mb-2">
              Алергени
            </h2>
            {dish.allergens.length > 0 ? (
              <div className="flex flex-wrap gap-2">
                {dish.allergens.map((allergen) => (
                  <span
                    key={allergen}
                    className="inline-flex items-center gap-1 px-3 py-1 rounded-full text-xs font-medium bg-blush dark:bg-rose-950/60 text-rose-800 dark:text-rose-200"
                  >
                    <AlertTriangle className="w-3.5 h-3.5" />
                    {allergen}
                  </span>
                ))}
              </div>
            ) : (
              <p className="text-sm text-slate-500">Поширених алергенів не зазначено.</p>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-slate-200 p-4 dark:border-slate-800">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex size-10 shrink-0 items-center justify-center rounded-full bg-brand-50 text-brand-700 dark:bg-brand-700/30 dark:text-brand-400">
                <ChefHat className="w-5 h-5" />
              </div>
              <div className="min-w-0">
                <p className="break-words text-sm font-semibold">{dish.seller.name}</p>
                {dish.seller.district && (
                  <p className="text-xs text-slate-500">{dish.seller.district}</p>
                )}
              </div>
            </div>
            <div className="min-w-0">
              <p className="text-xs text-slate-600 dark:text-slate-300">Рейтинг продавця</p>
              <p className="page-subtitle break-words text-sm font-semibold">{sellerRating ? formatRatingSummary(sellerRating) : 'Рейтинг недоступний'}</p>
            </div>
          </div>

          {actions}
        </div>
      </div>
      {feedback}
    </div>
  );
}
