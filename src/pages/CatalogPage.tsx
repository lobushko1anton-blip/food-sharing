import React, { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Plus, SlidersHorizontal } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { useNow } from '../hooks/useNow';
import { useLocationSelection } from '../hooks/useLocationSelection';
import { dishService } from '../services/dishService';
import { reviewService } from '../services/reviewService';
import { DishCard } from '../components/dishes/DishCard';
import { DishFilters, emptyFilters, filterDishes } from '../components/catalog/DishFilters';
import { LocationControls } from '../components/map/LocationControls';
import { distanceToDish, filterByRadius, type RadiusKm } from '../utils/dishGeo';
import type { MapCenter } from '../utils/mapProjection';
import type { Dish } from '../types/dish';
import type { RatingSummary } from '../utils/reviews';
import { defaultDishSort, sortMapDishes, type DishSortMode } from '../utils/dishSorting';
import { DishSortSelect } from '../components/catalog/DishSortSelect';

export const CatalogPage: React.FC = () => {
  const { user } = useAuth();
  const now = useNow(30_000);
  return <CatalogView dishes={dishService.getCatalogDishes(now)} sellerRatings={reviewService.getSellerRatings()}
    now={now} canCreate={user?.role === 'cook'} />;
};

export function CatalogView({ dishes, sellerRatings, now, canCreate = false, readOnly = false, canBook = !readOnly, renderPhoto, resultsStatus, hideResults }: {
  dishes: Dish[]; sellerRatings: ReadonlyMap<string, RatingSummary>; now: number; canCreate?: boolean;
  readOnly?: boolean; canBook?: boolean; renderPhoto?: (dish: Dish) => ReactNode; resultsStatus?: ReactNode; hideResults?: boolean;
}) {
  const [filters, setFilters] = useState(emptyFilters);
  const [radius, setRadius] = useState<RadiusKm>(null);
  const [sort, setSort] = useState<DishSortMode | null>(null);
  const location = useLocationSelection();
  const { userLocation } = location;
  const origin: MapCenter | null = userLocation ? [userLocation.latitude, userLocation.longitude] : null;
  const needsLocation = radius !== null && origin === null;
  const matches = filterByRadius(filterDishes(dishes, filters, now), origin, radius);
  const visible = readOnly ? sortMapDishes(matches, origin, sort ?? defaultDishSort(origin)) : matches;
  return <section className="space-y-6">
    <div className="flex items-center justify-between gap-3 flex-wrap">
      <div><h1 className="text-3xl font-semibold">Каталог домашніх страв</h1><p className="mt-1 text-sm text-brand-700 dark:text-brand-400">Знайдіть домашню їжу поруч із вами</p></div>
      {canCreate && <Link to="/my-dishes/new" className="btn-brand flex gap-2 items-center"><Plus size={18}/> Додати страву</Link>}
    </div>
    <DishFilters dishes={dishes} filters={filters} onChange={setFilters} radius={radius} onRadiusChange={setRadius}/>
    {filters.allergens.length > 0 && <p className="rounded-xl border border-amber-500/60 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/40 dark:text-amber-200">
      Фільтр враховує лише алергени, зазначені продавцем. Перед бронюванням уточніть склад і можливу наявність алергенів.
    </p>}
    {needsLocation && <p role="status" className="rounded-xl border border-amber-500/60 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/40 dark:text-amber-200">
      Щоб показати страви в радіусі {radius} км, визначте своє місцезнаходження через GPS або вкажіть його вручну.
    </p>}
    <LocationControls selection={location}/>
    {resultsStatus}
    {!hideResults && <>
    <div className="flex flex-wrap justify-between items-center gap-3"><h2 className="text-xl font-semibold flex items-center gap-2"><SlidersHorizontal size={18} className="text-brand-700"/> Доступні страви</h2>
      {readOnly && <DishSortSelect value={sort ?? defaultDishSort(origin)} hasLocation={origin !== null} onChange={setSort} />}
      <span className="text-xs text-brand-700 dark:text-brand-400">{visible.length} пропозицій</span></div>
    {visible.length ? <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">{visible.map(dish =>
      <DishCard key={dish.id} dish={dish} distance={distanceToDish(origin, dish)} sellerRating={sellerRatings.get(dish.ownerId)}
        sellerRatingUnavailable={readOnly && !sellerRatings.has(dish.ownerId)} photo={renderPhoto?.(dish)} readOnly={!canBook}/>)}</div>
      : !needsLocation && <div className="panel py-12 text-center">
        <p role="status" className="font-semibold">За заданими фільтрами страв не знайдено</p>
        <p className="mt-2 text-sm">{filters.query.trim() ? 'Спробуйте іншу назву страви або інгредієнт.' : 'Спробуйте змінити фільтри.'}</p>
        {filters.query.trim() && <button type="button" className="mt-3 text-sm font-semibold text-brand-700 underline dark:text-brand-400"
          onClick={() => setFilters(current => ({ ...current, query: '' }))}>Скинути пошук</button>}
      </div>}
    </>}
  </section>;
};
