import { Check, Loader2, LocateFixed, MapPin, MousePointer2 } from 'lucide-react';
import { Link } from 'react-router-dom';
import { locationLabel, type useLocationPicker, type useLocationSelection } from '../../hooks/useLocationSelection';

type Picker = ReturnType<typeof useLocationPicker>;

export function GeolocationButton({ locate, locating }: Pick<Picker, 'locate' | 'locating'>) {
  return <button type="button" onClick={locate} disabled={locating} className="inline-flex items-center gap-1.5 rounded-lg border border-brand-700/60 px-3 py-2 text-sm font-semibold disabled:opacity-60 hover:bg-brand-700/10">
    {locating ? <Loader2 size={16} className="animate-spin" aria-hidden="true"/> : <LocateFixed size={16} aria-hidden="true"/>}
    {locating ? 'Визначаємо…' : 'Знайти мене'}
  </button>;
}

export function GeolocationFeedback({ locating, geoError }: Pick<Picker, 'locating' | 'geoError'>) {
  return <div aria-live="polite" className="text-sm">
    {locating && <p className="text-brand-700 dark:text-brand-400">Очікуємо дозвіл браузера на доступ до геолокації…</p>}
    {geoError && <p role="alert" className="text-red-700 dark:text-red-300">{geoError}</p>}
  </div>;
}

export function LocationSearch({ selection, label = 'Введіть адресу або місце' }: { selection: Picker; label?: string }) {
  const { addressQuery, updateAddressQuery } = selection;
  return <div role="search" aria-label={label} className="space-y-2">
    <label className="block min-w-0"><span className="sr-only">{label}</span>
      <input type="search" value={addressQuery} onChange={event => updateAddressQuery(event.target.value)}
        onKeyDown={event => { if (event.key === 'Enter') event.preventDefault(); }}
        placeholder="Введіть адресу або місце" className="input-brand w-full min-w-0" autoComplete="street-address" />
    </label>
    <LocationSuggestions selection={selection}/>
  </div>;
}

export function LocationSuggestions({ selection, id }: { selection: Picker; id?: string }) {
  const { addressQuery, searchQuery, searchResults, searchBusy, searchMessage, chooseSearchResult } = selection;
  return <div id={id} className="space-y-2">
    <div aria-live="polite" className="text-sm text-slate-700 dark:text-slate-200">
      {searchBusy ? 'Шукаємо адресу…' : searchMessage || (addressQuery && searchQuery.length < 3 ? 'Введіть щонайменше 3 символи.' : '')}
    </div>
    {searchResults.length > 0 && <ul aria-label="Знайдені адреси" className="max-h-56 overflow-auto rounded-xl border border-brand-700/30 divide-y divide-brand-700/10">
      {searchResults.map(place => <li key={place.id}><button type="button" onClick={() => chooseSearchResult(place)}
        className="w-full break-words px-3 py-2 text-left text-sm hover:bg-brand-700/10 focus-visible:bg-brand-700/10">{place.label}</button></li>)}
    </ul>}
  </div>;
}

export function LocationControls({ selection, onMap = false }: {
  selection: ReturnType<typeof useLocationSelection>; onMap?: boolean;
}) {
  const {
    userLocation, candidate, locating, geoError, manualOpen, pickOnMap, locate, toggleManual, togglePointPicking,
    confirmLocation,
  } = selection;
  const pointButtonClass = 'inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold';

  return <section aria-label="Ваше місцезнаходження" className="rounded-xl border border-brand-700/40 bg-white/95 p-3 dark:bg-[#273642] dark:border-brand-500/50">
    <div className="flex flex-wrap gap-2 items-center justify-between">
      <div className="flex flex-wrap items-center gap-2 text-sm min-w-0">
        <MapPin size={18} className="text-blue-600 dark:text-blue-400" aria-hidden="true" />
        <span className="font-semibold">Моє місцезнаходження:</span>
        <span className="min-w-0 text-slate-600 dark:text-slate-200 break-words" aria-live="polite">{userLocation ? locationLabel(userLocation) : 'Не визначено'}</span>
        {userLocation && <span className="text-xs text-brand-700 dark:text-brand-400">{userLocation.source === 'gps' ? 'GPS' : 'Вибрано вручну'}</span>}
      </div>
      <div className="flex gap-2 flex-wrap">
        <GeolocationButton locate={locate} locating={locating}/>
        <button type="button" aria-expanded={manualOpen} onClick={toggleManual} className="rounded-lg bg-brand-700 px-3 py-2 text-white text-sm font-semibold hover:bg-brand-600">Вказати місце вручну</button>
      </div>
    </div>
    <div aria-live="polite" className="text-sm mt-1">
      <GeolocationFeedback locating={locating} geoError={geoError}/>
      {!locating && !geoError && userLocation?.source === 'gps' && <p className="text-brand-700 dark:text-brand-400">
        {onMap ? 'Синій маркер показує ваше місцезнаходження' : 'Координати визначено'}{userLocation.accuracy ? ` (точність приблизно ${Math.round(userLocation.accuracy)} м)` : ''}.
      </p>}
    </div>
    {manualOpen && <div className="mt-3 border-t border-brand-700/20 pt-3 space-y-2">
      <LocationSearch selection={selection}/>
      <div className="flex flex-wrap gap-2 items-center justify-between">
        {onMap ? <button type="button" onClick={togglePointPicking} aria-pressed={pickOnMap} className={`${pointButtonClass} ${pickOnMap ? 'border-amber-500 bg-amber-100 text-amber-950' : 'border-brand-700/60'}`}>
          <MousePointer2 size={16} aria-hidden="true"/> {pickOnMap ? 'Скасувати вибір на мапі' : 'Вказати точку на мапі'}
        </button> : <Link to="/map" state={{ pickLocation: true }} className={`${pointButtonClass} border-brand-700/60`}><MousePointer2 size={16} aria-hidden="true"/> Вказати точку на мапі</Link>}
        {candidate && <button type="button" onClick={confirmLocation} className="btn-brand gap-2"><Check size={17} aria-hidden="true"/>Підтвердити місцезнаходження</button>}
      </div>
      {pickOnMap && <p className="text-sm text-amber-700 dark:text-amber-300" role="status">Натисніть потрібне місце на мапі. Перетягування й масштабування залишаються доступними.</p>}
      {candidate && <p aria-live="polite" className="text-sm text-brand-700 dark:text-brand-400">{locationLabel(candidate)} · Вибрано вручну</p>}
    </div>}
  </section>;
}
