import type { CSSProperties, ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { MapPin, X } from 'lucide-react';
import type { Dish } from '../../types/dish';
import { distanceToDish, formatDishDistance } from '../../utils/dishGeo';
import { formatDishAddress } from '../../utils/address';
import type { MapCenter } from '../../utils/mapProjection';

type Props = {
  dish: Dish;
  origin: MapCenter | null;
  style?: CSSProperties;
  onClose: () => void;
  className?: string;
  renderPhoto?: (dish: Dish, className: string) => ReactNode;
};

/** Shared popup content for desktop anchored popup and mobile selected-dish dock. */
export function DishMapPopup({ dish, origin, style, onClose, className = '', renderPhoto }: Props) {
  const distance = distanceToDish(origin, dish);
  const address = formatDishAddress(dish);
  return <div role="dialog" aria-label={`Страва на мапі: ${dish.title}`} style={style} className={`pointer-events-auto rounded-xl border-2 border-brand-700/70 bg-white dark:bg-[#273642] p-3 text-[#19273b] dark:text-[#eff6f7] shadow-[0_9px_30px_rgba(0,0,0,0.28)] ${className}`}>
    <div className="flex justify-between items-start gap-2">
      <div className="flex items-start gap-2 min-w-0 flex-1">
        {renderPhoto?.(dish, 'w-[62px] h-[62px] rounded-lg shrink-0') ?? (dish.imageUrl ? <img src={dish.imageUrl} alt="" className="w-[62px] h-[62px] rounded-lg object-cover bg-blush shrink-0" /> : <div className="w-[62px] h-[62px] rounded-lg bg-blush shrink-0" aria-label="Фото відсутнє"/>)}
        <div className="min-w-0">
          <p className="font-bold text-sm leading-5 line-clamp-2">{dish.title}</p>
          <p className="text-sm font-semibold mt-1">{dish.isFree ? 'Безкоштовно' : `${dish.price} грн / порція`}</p>
        </div>
      </div>
      <button type="button" onClick={onClose} className="rounded-md p-1 hover:bg-brand-100 dark:hover:bg-[#37534c]" aria-label="Закрити картку"><X size={16} /></button>
    </div>
    <div className="mt-2 flex items-start gap-1.5 text-xs"><MapPin size={13} className="shrink-0"/><p className="min-w-0 break-words">{address}</p></div>
    <p className="mt-2 text-xs text-brand-700 dark:text-brand-300">{origin ? formatDishDistance(distance) : 'Визначте своє місцезнаходження для відстані'}</p>
    <Link to={`/dishes/${dish.id}`} className="btn-brand mt-2 w-full !py-2 text-sm">Деталі страви</Link>
  </div>;
}

type GroupProps = {
  dishes: Dish[];
  onChoose: (id: string) => void;
  onClose: () => void;
  style?: CSSProperties;
  className?: string;
  renderPhoto?: (dish: Dish, className: string) => ReactNode;
};

export function DishMapGroupPopup({ dishes, onChoose, onClose, style, className = '', renderPhoto }: GroupProps) {
  return <div role="dialog" aria-label={`Група з ${dishes.length} оголошень`} style={style} className={`pointer-events-auto rounded-xl border-2 border-brand-700/70 bg-white dark:bg-[#273642] p-3 text-[#19273b] dark:text-white shadow-[0_9px_30px_rgba(0,0,0,0.28)] ${className}`}>
    <div className="flex justify-between items-center gap-2 mb-2"><p className="font-bold text-sm">{dishes.length} страви поруч</p><button type="button" onClick={onClose} className="p-1 rounded hover:bg-brand-100 dark:hover:bg-[#37534c]" aria-label="Закрити список маркерів"><X size={16}/></button></div>
    <div className="space-y-1.5 max-h-[150px] overflow-y-auto">
      {dishes.map(dish => <button key={dish.id} type="button" onClick={() => onChoose(dish.id)} className="flex items-center gap-2 w-full rounded-lg p-1.5 text-left hover:bg-brand-100 dark:hover:bg-[#37534c] focus-visible:bg-brand-100">
        {renderPhoto?.(dish, 'w-9 h-9 rounded-md shrink-0') ?? (dish.imageUrl ? <img src={dish.imageUrl} alt="" className="w-9 h-9 object-cover rounded-md shrink-0"/> : <div className="w-9 h-9 shrink-0 rounded-md bg-blush"/>)}
        <span className="flex-1 text-xs font-semibold leading-4 line-clamp-2">{dish.title}</span>
        <span className="text-xs shrink-0">{dish.isFree ? '0 грн' : `${dish.price} грн`}</span>
      </button>)}
    </div>
  </div>;
}
