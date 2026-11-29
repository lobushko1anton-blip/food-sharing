import type { DishSortMode } from '../../utils/dishSorting';

export function DishSortSelect({ value, hasLocation, onChange }: {
  value: DishSortMode; hasLocation: boolean; onChange: (value: DishSortMode) => void;
}) {
  return <label className="flex flex-wrap items-center gap-2 text-xs font-semibold">
    Сортувати оголошення
    <select value={value === 'nearest' && !hasLocation ? 'newest' : value}
      onChange={event => onChange(event.target.value as DishSortMode)}
      className="rounded-lg border border-brand-700/30 bg-white px-2 py-1.5 dark:bg-slate-800">
      <option value="nearest" disabled={!hasLocation}>Найближчі першими</option>
      <option value="newest">Спочатку нові</option>
      <option value="price-asc">Від дешевших</option>
      <option value="price-desc">Від дорожчих</option>
    </select>
  </label>;
}
