import type { FC, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Clock3, MapPin, ShoppingBag } from 'lucide-react';
import type { Dish } from '../../types/dish';
import { ExpirationBadge } from '../ExpirationBadge';
import { formatDishAddress } from '../../utils/address';
import { formatDishDistance } from '../../utils/dishGeo';
import { formatRatingSummary, type RatingSummary } from '../../utils/reviews';
import { DishPublicCode } from './DishPublicCode';
export const DishCard: FC<{
  dish: Dish; distance?: number | null; sellerRating?: RatingSummary; sellerRatingUnavailable?: boolean;
  photo?: ReactNode; readOnly?: boolean;
}> = ({dish, distance, sellerRating, sellerRatingUnavailable, photo, readOnly}) => <article className="panel flex flex-col gap-3 min-w-0 group">
  <Link to={`/dishes/${dish.id}`} className="block rounded-xl overflow-hidden bg-white dark:bg-slate-800 aspect-[1.8]">
    {photo ?? <img src={dish.imageUrl} alt={dish.title} loading="lazy" className="w-full h-full object-cover group-hover:scale-[1.025] transition-transform" onError={e=>{e.currentTarget.style.display='none'; e.currentTarget.parentElement?.classList.add('image-fallback');}}/>}
  </Link>
  <div className="flex-1 space-y-2.5">
    <Link to={`/dishes/${dish.id}`} className="font-bold text-lg hover:text-brand-700 dark:hover:text-brand-400 line-clamp-2">{dish.title}</Link>
    <DishPublicCode code={dish.publicCode}/>
    <p className="text-xs text-brand-700 dark:text-brand-400 flex items-start gap-1"><MapPin size={13} className="shrink-0"/><span className="min-w-0 break-words">{formatDishAddress(dish)}</span></p>
    {distance != null && <p className="text-xs font-medium text-brand-700 dark:text-brand-400">{formatDishDistance(distance)}</p>}
    <p className="text-xs text-brand-700 dark:text-brand-400">{dish.portionsAvailable} порцій · {dish.category}</p>
    <p className="text-xs text-brand-700 dark:text-brand-400">Інгредієнти: {dish.ingredients.join(', ') || 'не вказано'}</p>
    <p className="text-xs text-brand-700 dark:text-brand-400">Алергени: {dish.allergens.join(', ') || 'не зазначено'}</p>
    <div className="flex items-center justify-between flex-wrap gap-2"><span className="flex items-center gap-1 text-xs"><Clock3 size={13}/>{new Date(dish.expiresAt).toLocaleString('uk-UA', {day:'2-digit',month:'2-digit',hour:'2-digit',minute:'2-digit'})}</span><ExpirationBadge expiresAt={dish.expiresAt}/></div>
    <p className="break-words text-xs">{dish.seller.name} · {sellerRatingUnavailable ? 'Рейтинг недоступний' : formatRatingSummary(sellerRating ?? { rating: null, count: 0 })}</p>
  </div>
  <div className="flex gap-3 justify-between items-end mt-auto"><span className="font-bold text-lg">{dish.isFree ? 'Безкоштовно' : `${dish.price} грн`}</span>
    {readOnly ? <Link to={`/dishes/${dish.id}`} className="btn-brand text-sm">Деталі страви</Link>
      : <Link to={`/dishes/${dish.id}/book`} className="btn-brand text-sm flex gap-1.5 items-center"><ShoppingBag size={15}/>Забронювати</Link>}
  </div>
</article>;
