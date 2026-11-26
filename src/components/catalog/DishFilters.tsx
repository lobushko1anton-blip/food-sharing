import { useEffect, useId, useRef, useState } from 'react';
import { ChevronDown } from 'lucide-react';
import type { Dish } from '../../types/dish';
import { getExpirationInfo } from '../../utils/expiration';
import type { RadiusKm } from '../../utils/dishGeo';
import { createDishSearch, createMapDishSearch } from '../../utils/dishSearch';

export type Filters = { query: string; district: string; category: string; allergens: string[]; expiry: string };
export const emptyFilters: Filters = { query: '', district: '', category: '', allergens: [], expiry: '' };

const allergenOptions = [
  ['Глютен', 'глютену'], ['Яйця', 'яєць'], ['Молочні', 'молочних продуктів'],
  ['Горіхи', 'горіхів'], ['Арахіс', 'арахісу'], ['Риба', 'риби'], ['Соя', 'сої'],
];

export const filterDishes = (dishes: Dish[], filters: Filters, now = Date.now(), searchScope: 'catalog' | 'map' = 'catalog'): Dish[] => {
  const matchesQuery = searchScope === 'map' ? createMapDishSearch(filters.query) : createDishSearch(filters.query);
  const excludedAllergens = filters.allergens.map(allergen => allergen.trim().toLocaleLowerCase('uk-UA')).filter(Boolean);
  return dishes.filter((dish) => {
    if (!matchesQuery(dish)) return false;
    if (filters.district && !(dish.location + ' ' + (dish.seller.district || '')).toLocaleLowerCase('uk-UA').includes(filters.district.toLocaleLowerCase('uk-UA'))) return false;
    if (filters.category && dish.category !== filters.category) return false;
    if (excludedAllergens.length && dish.allergens.some(allergen => {
      const name = allergen.toLocaleLowerCase('uk-UA');
      return excludedAllergens.some(excluded => name.includes(excluded));
    })) return false;
    if (filters.expiry && getExpirationInfo(dish.expiresAt, now).level !== filters.expiry) return false;
    return true;
  });
};

function AllergenFilter({ selected, onChange, inputClass }: {
  selected: string[]; onChange: (selection: string[]) => void; inputClass: string;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const container = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const singleOption = allergenOptions.find(([name]) => name === selected[0]);
  const summary = selected.length === 0 ? 'Усі' : selected.length === 1
    ? `без ${singleOption?.[1] ?? selected[0].toLocaleLowerCase('uk-UA')}` : `${selected.length} обрано`;

  useEffect(() => {
    if (!open) return;
    const closeOutside = (event: PointerEvent) => {
      if (event.target instanceof Node && !container.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener('pointerdown', closeOutside);
    return () => document.removeEventListener('pointerdown', closeOutside);
  }, [open]);

  return <div ref={container} className="relative min-w-0"
    onBlur={event => {
      if (event.relatedTarget && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
    }}
    onKeyDown={event => {
      if (event.key !== 'Escape' || !open) return;
      event.stopPropagation();
      setOpen(false);
      trigger.current?.focus();
    }}>
    <button ref={trigger} type="button" className={`${inputClass} flex items-center justify-between gap-1.5 text-left leading-tight`}
      aria-expanded={open} aria-controls={panelId} onClick={() => setOpen(value => !value)}>
      <span className="min-w-0 text-xs leading-tight sm:text-sm">Алергени: {summary}</span>
      <ChevronDown size={16} aria-hidden="true" className={`shrink-0 ${open ? 'rotate-180' : ''}`} />
    </button>
    <div id={panelId} hidden={!open} className="absolute left-0 top-full z-50 mt-2 max-h-[min(20rem,50vh)] w-full min-w-44 overflow-y-auto overscroll-contain rounded-xl border border-brand-700/70 bg-white p-2 text-sm text-slate-900 shadow-lg dark:border-brand-500 dark:bg-slate-800 dark:text-white">
      <fieldset>
        <legend className="px-2 pb-1 text-xs font-semibold">Виключити алергени</legend>
        {allergenOptions.map(([name]) => <label key={name} className="flex min-h-9 cursor-pointer items-center gap-2 rounded-md px-2 hover:bg-brand-700/10 dark:hover:bg-brand-500/15">
          <input type="checkbox" className="size-4 shrink-0 accent-brand-700 dark:accent-brand-400" checked={selected.includes(name)}
            onChange={event => onChange(event.target.checked ? [...selected, name] : selected.filter(item => item !== name))} />
          <span>{name === 'Молочні' ? 'Молочні продукти' : name}</span>
        </label>)}
      </fieldset>
      <button type="button" disabled={!selected.length} className="mt-1 w-full rounded-md border-t border-brand-700/20 px-2 py-2 text-left text-xs font-semibold text-brand-700 underline disabled:opacity-50 dark:text-brand-400"
        onClick={() => { onChange([]); trigger.current?.focus(); }}>Скинути вибір</button>
    </div>
  </div>;
}

type Props = {
  dishes: Dish[]; filters: Filters; onChange: (value: Filters) => void;
  compact?: boolean; radius: RadiusKm; onRadiusChange: (radius: RadiusKm) => void;
};
export function DishFilters({ dishes, filters, onChange, compact = false, radius, onRadiusChange }: Props) {
  const update = <Field extends keyof Filters>(field: Field, value: Filters[Field]) => onChange({ ...filters, [field]: value });
  const categories = Array.from(new Set(dishes.map(d => d.category))).sort();
  const inputClass = 'w-full h-12 px-3.5 rounded-xl border border-brand-700/70 dark:border-brand-500 bg-white dark:bg-slate-800 text-slate-900 dark:text-white text-sm outline-none focus:ring-2 focus:ring-brand-500';
  return <div className="space-y-3" aria-label="Фільтри каталогу">
    <form className="flex flex-col sm:flex-row gap-2" onSubmit={e => e.preventDefault()} role="search">
      <label className="flex-1"><span className="block text-sm font-semibold mb-1.5">Пошук страви</span>
        <input className={inputClass} type="search" value={filters.query} onChange={e => update('query', e.target.value)} placeholder="Назва страви або інгредієнт..." /></label>
      <button type="submit" className="sm:self-end min-w-28 h-12 px-6 rounded-xl bg-brand-700 text-white font-semibold hover:bg-brand-600">Знайти</button>
    </form>
    <div className={`grid gap-2.5 ${compact ? 'grid-cols-2 lg:grid-cols-4' : 'grid-cols-1 sm:grid-cols-2 lg:grid-cols-4'}`}>
      <label><span className="sr-only">Відстань від мене</span><select aria-label="Відстань від мене" className={inputClass} value={radius ?? 'all'} onChange={e => onRadiusChange(e.target.value === 'all' ? null : Number(e.target.value) as RadiusKm)}><option value="all">Відстань: Усі оголошення</option><option value="1">До 1 км</option><option value="3">До 3 км</option><option value="5">До 5 км</option><option value="10">До 10 км</option></select></label>
      <label><span className="sr-only">Категорія</span><select aria-label="Категорія" className={inputClass} value={filters.category} onChange={e => update('category', e.target.value)}><option value="">Категорія: Усі страви</option>{categories.map(c => <option key={c} value={c}>{c}</option>)}</select></label>
      <AllergenFilter selected={filters.allergens} onChange={value => update('allergens', value)} inputClass={inputClass} />
      <label><span className="sr-only">Термін придатності</span><select aria-label="Термін придатності" className={inputClass} value={filters.expiry} onChange={e => update('expiry', e.target.value)}><option value="">Термін: Будь-який</option><option value="green">Понад 24 години</option><option value="yellow">6–24 години</option><option value="red">Менше 6 годин</option></select></label>
    </div>
    {(filters.query || filters.district || filters.category || filters.allergens.length > 0 || filters.expiry || radius !== null) && <button type="button" onClick={() => { onChange(emptyFilters); onRadiusChange(null); }} className="text-sm text-brand-700 dark:text-brand-400 underline">Скинути фільтри</button>}
  </div>;
}
