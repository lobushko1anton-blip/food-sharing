import { useCallback, useEffect, useMemo, useRef, useState, type SetStateAction, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { Loader2, LocateFixed, MapPin, Minus, Plus, RefreshCw } from 'lucide-react';
import { DishFilters, filterDishes } from '../components/catalog/DishFilters';
import { ExpirationBadge } from '../components/ExpirationBadge';
import { dishService } from '../services/dishService';
import { useNow } from '../hooks/useNow';
import { locationLabel, useLocationSelection } from '../hooks/useLocationSelection';
import { useMapSession } from '../context/MapSessionContext';
import {
  clampMapZoom, mapPointToCoordinates, projectMap, unprojectMap, zoomMapAtPoint,
  type MapCenter,
} from '../utils/mapProjection';
import { coordinatesOf, distanceToDish, filterByRadius, formatDishDistance } from '../utils/dishGeo';
import { defaultDishSort, sortMapDishes, type DishSortMode } from '../utils/dishSorting';
import { clusterMapMarkers, placeMapPopup } from '../utils/mapMarkers';
import { formatDishAddress } from '../utils/address';
import { defaultMapCamera, type Camera } from '../utils/mapSession';
import { DishMapPin } from '../components/map/DishMapPin';
import { DishMapGroupPopup, DishMapPopup } from '../components/map/DishMapPopup';
import { LocationControls } from '../components/map/LocationControls';
import type { Dish } from '../types/dish';

type Viewport = { width: number; height: number };
type PanStart = { pointerId: number; x: number; y: number; camera: Camera };

/** Відстань у пікселях від проєктованої точки до центра із врахуванням переходу через 180° довготи. */
const relativeMapPosition = (point: MapCenter, center: MapCenter, zoom: number) => {
  const projected = projectMap(point[0], point[1], zoom);
  const origin = projectMap(center[0], center[1], zoom);
  const worldWidth = 256 * 2 ** zoom;
  let x = projected.x - origin.x;
  if (x > worldWidth / 2) x -= worldWidth;
  if (x < -worldWidth / 2) x += worldWidth;
  return { x, y: projected.y - origin.y };
};

export function MapPage() {
  const now = useNow(30_000);
  const dishes = useMemo(() => dishService.getCatalogDishes(now), [now]);
  return <MapView dishes={dishes} now={now} />;
}

export function MapView({ dishes, now, renderPhoto, renderPinPhoto, resultsStatus, hideResults, refreshDishes }: {
  dishes: Dish[]; now: number; renderPhoto?: (dish: Dish, className: string) => ReactNode;
  renderPinPhoto?: (dish: Dish) => ReactNode;
  resultsStatus?: ReactNode; hideResults?: boolean; refreshDishes?: () => void;
}) {
  const [{ camera, filters, radius, sortOverride }, setSession] = useMapSession();
  const { state } = useLocation();
  const setCamera = useCallback((update: SetStateAction<Camera>) => {
    setSession(current => ({ ...current, camera: typeof update === 'function' ? update(current.camera) : update }));
  }, [setSession]);
  const location = useLocationSelection(
    ({ latitude, longitude }) => setCamera({ center: [latitude, longitude], zoom: 15 }),
    state?.pickLocation === true,
  );
  const { userLocation, candidate, pickOnMap, locate, locating, choosePoint } = location;
  const [selected, setSelected] = useState<string | null>(null);
  const [openClusterKey, setOpenClusterKey] = useState<string | null>(null);
  const [viewport, setViewport] = useState<Viewport>({ width: 900, height: 560 });
  const mapRef = useRef<HTMLDivElement | null>(null);
  const listRef = useRef<HTMLElement | null>(null);
  const cardRefs = useRef(new Map<string, HTMLElement>());
  const panStart = useRef<PanStart | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  const origin: MapCenter | null = userLocation ? [userLocation.latitude, userLocation.longitude] : null;
  const sortMode = sortOverride ?? defaultDishSort(origin);
  const filtered = useMemo(() => {
    const catalog = filterDishes(dishes, filters, now, 'map');
    const point: MapCenter | null = userLocation ? [userLocation.latitude, userLocation.longitude] : null;
    return sortMapDishes(filterByRadius(catalog, point, radius), point, sortOverride ?? defaultDishSort(point));
  }, [dishes, filters, now, userLocation, radius, sortOverride]);
  const locatedCount = filtered.filter(dish => coordinatesOf(dish) !== null).length;
  const missingCount = filtered.length - locatedCount;
  // Scroll only the list's own viewport. Do not jump the entire page on map-pin selection.
  useEffect(() => {
    if (!selected) return;
    const panel = listRef.current;
    const card = cardRefs.current.get(selected);
    if (!panel || !card) return;
    const panelRect = panel.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    // Reserve a little space at the top for the sorting controls.
    const topLimit = panelRect.top + 12;
    const bottomLimit = panelRect.bottom - 12;
    if (cardRect.top < topLimit || cardRect.bottom > bottomLimit) {
      const delta = cardRect.top < topLimit ? cardRect.top - topLimit : cardRect.bottom - bottomLimit;
      panel.scrollBy({ top: delta, behavior: 'smooth' });
    }
  }, [selected, filtered]);

  useEffect(() => {
    if (selected && !filtered.some(dish => dish.id === selected)) {
      setSelected(null);
      setOpenClusterKey(null);
    }
  }, [selected, filtered]);

  // Враховуємо реальні розміри мапи, щоб малювати лише видимі тайли.
  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const measure = () => {
      const rect = element.getBoundingClientRect();
      setViewport(previous => previous.width === rect.width && previous.height === rect.height
        ? previous : { width: rect.width, height: rect.height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  const { center, zoom } = camera;
  const mapPins = useMemo(() => {
    return filtered.flatMap(dish => {
      const coords = coordinatesOf(dish);
      if (!coords) return [];
      const projected = relativeMapPosition(coords, center, zoom);
      return [{ id: dish.id, ...projected }];
    });
  }, [filtered, center, zoom]);
  const mapClusters = useMemo(() => clusterMapMarkers(mapPins), [mapPins]);
  const mapDishesById = useMemo(() => new Map(filtered.map(dish => [dish.id, dish])), [filtered]);
  const selectedCluster = mapClusters.find(cluster => selected && cluster.ids.includes(selected));
  const expandedCluster = mapClusters.find(cluster => cluster.key === openClusterKey && cluster.ids.length > 1);
  const visiblePopup = expandedCluster ?? selectedCluster;
  const popupPlacement = visiblePopup && placeMapPopup(
    viewport.width / 2 + visiblePopup.x, viewport.height / 2 + visiblePopup.y,
    viewport.width, viewport.height,
  );
  const activeDish = selected ? mapDishesById.get(selected) ?? null : null;
  const expandedClusterDishes = expandedCluster ? expandedCluster.ids.flatMap(id => {
    const dish = mapDishesById.get(id);
    return dish ? [dish] : [];
  }) : [];

  const chooseDish = (id: string, recenter: boolean) => {
    setSelected(id);
    setOpenClusterKey(null);
    if (recenter) {
      const dish = mapDishesById.get(id);
      const coords = dish && coordinatesOf(dish);
      if (coords) setCamera(previous => ({ center: coords, zoom: Math.max(previous.zoom, 16) }));
    }
  };
  const selectFromList = (id: string) => {
    chooseDish(id, true);
    if (typeof window !== 'undefined' && window.matchMedia('(max-width: 1023px)').matches) {
      // On small screens, the corresponding pin and popup would otherwise be above the fold.
      mapRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  };
  const closePopup = () => { setSelected(null); setOpenClusterKey(null); };
  const tiles = useMemo(() => {
    const tileZoom = Math.floor(zoom);
    const tileScale = 2 ** (zoom - tileZoom);
    const tileSize = 256 * tileScale;
    const worldCount = 2 ** tileZoom;
    const centerPixels = projectMap(center[0], center[1], zoom);
    const startX = Math.floor((centerPixels.x - viewport.width / 2) / tileSize) - 1;
    const endX = Math.ceil((centerPixels.x + viewport.width / 2) / tileSize) + 1;
    const startY = Math.floor((centerPixels.y - viewport.height / 2) / tileSize) - 1;
    const endY = Math.ceil((centerPixels.y + viewport.height / 2) / tileSize) + 1;
    const items: { key: string; x: number; y: number; url: string }[] = [];
    for (let y = startY; y <= endY; y++) {
      if (y < 0 || y >= worldCount) continue;
      for (let x = startX; x <= endX; x++) {
        const tileX = ((x % worldCount) + worldCount) % worldCount;
        items.push({
          key: `${tileZoom}-${x}-${y}`,
          x: x * tileSize - centerPixels.x,
          y: y * tileSize - centerPixels.y,
          url: `https://tile.openstreetmap.org/${tileZoom}/${tileX}/${y}.png`,
        });
      }
    }
    return { items, tileSize };
  }, [center, zoom, viewport]);

  // Нативний listener із passive:false потрібен, щоб Chrome не прокручував сторінку
  // під час масштабування. Поза мапою прокручування не перехоплюємо.
  useEffect(() => {
    const element = mapRef.current;
    if (!element) return;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const rect = element.getBoundingClientRect();
      const offsetX = event.clientX - rect.left - rect.width / 2;
      const offsetY = event.clientY - rect.top - rect.height / 2;
      const normalizedDelta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? rect.height : 1);
      const step = Math.max(-0.48, Math.min(0.48, -normalizedDelta * 0.004));
      setCamera(previous => zoomMapAtPoint(previous.center, previous.zoom, previous.zoom + step, offsetX, offsetY));
    };
    element.addEventListener('wheel', onWheel, { passive: false });
    return () => element.removeEventListener('wheel', onWheel);
  }, [setCamera]);

  const handlePointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, a, input, [data-map-control]')) return;
    if (panStart.current) return; // друга точка дотику не має перезаписувати першу
    panStart.current = { pointerId: event.pointerId, x: event.clientX, y: event.clientY, camera };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const handlePointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panStart.current?.pointerId !== event.pointerId) return;
    setPan({ x: event.clientX - panStart.current.x, y: event.clientY - panStart.current.y });
  };
  const handlePointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = panStart.current;
    if (!start || start.pointerId !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    const moved = Math.hypot(dx, dy);
    if (pickOnMap && moved < 7) {
      const rect = event.currentTarget.getBoundingClientRect();
      const point = mapPointToCoordinates(start.camera.center, start.camera.zoom,
        event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
      choosePoint({ latitude: point[0], longitude: point[1] });
    } else if (moved >= 2) {
      const pixels = projectMap(start.camera.center[0], start.camera.center[1], start.camera.zoom);
      const nextCenter = unprojectMap(pixels.x - dx, pixels.y - dy, start.camera.zoom);
      setCamera(previous => ({ ...previous, center: nextCenter }));
    }
    panStart.current = null;
    setPan({ x: 0, y: 0 });
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };
  const handlePointerCancel = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (panStart.current?.pointerId !== event.pointerId) return;
    panStart.current = null;
    setPan({ x: 0, y: 0 });
  };


  const refreshMap = () => {
    setCamera(userLocation ? { center: [userLocation.latitude, userLocation.longitude], zoom: 15 } : defaultMapCamera);
    setSelected(null);
    setOpenClusterKey(null);
    refreshDishes?.();
  };
  const active = filtered.find(item => item.id === selected) || null;
  const getMapStyle = (position: MapCenter) => {
    const p = relativeMapPosition(position, center, zoom);
    return { left: `calc(50% + ${p.x}px)`, top: `calc(50% + ${p.y}px)` };
  };
  const locationStyle = userLocation && getMapStyle([userLocation.latitude, userLocation.longitude]);
  const accuracyPx = userLocation?.source === 'gps' && Number.isFinite(userLocation.accuracy)
    ? Math.min(2200, Math.max(12, (userLocation.accuracy || 0) / (156543.03392 * Math.cos(userLocation.latitude * Math.PI / 180) / (2 ** zoom))))
    : 0;

  return <section className="space-y-4">
    <div className="flex justify-between items-center gap-3 flex-wrap">
      <div><h1 className="text-3xl font-semibold">Мапа страв поблизу</h1><p className="page-subtitle mt-1">{refreshDishes ? 'Знайдіть домашні страви поруч' : 'Обирайте домашні страви поруч та бронюйте порції'}</p></div>
      <button type="button" onClick={refreshMap} className="inline-flex gap-2 items-center text-brand-700 dark:text-brand-400 text-sm font-semibold"><RefreshCw size={16}/>Оновити мапу</button>
    </div>
    <DishFilters dishes={dishes} filters={filters} compact radius={radius}
      onChange={filters => setSession(current => ({ ...current, filters }))}
      onRadiusChange={radius => setSession(current => ({ ...current, radius }))} />
    {radius !== null && !userLocation && <div className="rounded-xl border border-amber-500/60 bg-amber-50 p-3 text-sm text-amber-950 dark:bg-amber-950/40 dark:text-amber-200" role="status">Для пошуку в радіусі {radius} км потрібно визначити своє місцезнаходження через GPS або вибрати точку вручну.</div>}

    <LocationControls selection={location} onMap />
    {resultsStatus}

    <div className="grid lg:grid-cols-[minmax(0,7fr)_minmax(270px,3fr)] gap-4 items-start">
      <div ref={mapRef} className={`relative min-h-[480px] touch-none select-none overflow-hidden rounded-2xl border border-brand-700/40 bg-[#e6eee8] dark:bg-[#263d3a] sm:min-h-[560px] ${pickOnMap ? 'cursor-crosshair' : 'cursor-grab active:cursor-grabbing'}`}
        aria-label="Інтерактивна мапа OpenStreetMap. Перетягніть для переміщення; прокручуйте коліщатком для зміни масштабу"
        onPointerDown={handlePointerDown} onPointerMove={handlePointerMove} onPointerUp={handlePointerUp} onPointerCancel={handlePointerCancel}>
        <div aria-hidden="true" className="absolute inset-0 pointer-events-none" style={{ backgroundImage: 'linear-gradient(#cbdcd4 1px, transparent 1px),linear-gradient(90deg,#cbdcd4 1px,transparent 1px)', backgroundSize: '42px 42px' }}/>
        <div className="absolute inset-0 pointer-events-none" style={{ transform: `translate3d(${pan.x}px,${pan.y}px,0)` }}>
          {tiles.items.map(tile => <img key={tile.key} alt="" loading="lazy" draggable={false} className="absolute max-w-none select-none" style={{ left: `calc(50% + ${tile.x}px)`, top: `calc(50% + ${tile.y}px)`, width: tiles.tileSize, height: tiles.tileSize }} src={tile.url} />)}
          {mapClusters.map(cluster => {
            const clusterDishes = cluster.ids.map(id => mapDishesById.get(id)).filter((dish): dish is NonNullable<typeof dish> => Boolean(dish));
            const isGroup = clusterDishes.length > 1;
            const current = clusterDishes[0];
            return <DishMapPin key={cluster.key} dish={isGroup ? undefined : current} count={clusterDishes.length}
              photo={!isGroup && current ? renderPinPhoto?.(current) : undefined}
              active={cluster.ids.includes(selected ?? '') || openClusterKey === cluster.key}
              style={{ left: `calc(50% + ${cluster.x}px)`, top: `calc(50% + ${cluster.y}px)` }}
              onClick={() => { if (isGroup) setOpenClusterKey(cluster.key); else if (current) chooseDish(current.id, false); }} />;
          })}
          {/* Selected dish card is anchored near the pin. Clamp it to map boundaries. */}
          {visiblePopup && popupPlacement && <div
            className="pointer-events-none absolute z-[35] hidden lg:block"
            style={{ left: `calc(50% + ${popupPlacement.left - viewport.width / 2}px)`, top: `calc(50% + ${popupPlacement.top - viewport.height / 2}px)`, width: popupPlacement.width, transform: 'translateX(-50%)' }}>
            {expandedCluster ? <DishMapGroupPopup dishes={expandedClusterDishes} renderPhoto={renderPhoto} onChoose={id => chooseDish(id, true)} onClose={() => setOpenClusterKey(null)} />
              : activeDish && <DishMapPopup dish={activeDish} renderPhoto={renderPhoto} origin={origin} onClose={closePopup} />}
          </div>}
          {userLocation && locationStyle && <div className="absolute z-20 pointer-events-none" style={locationStyle} aria-hidden="true">
            {accuracyPx > 0 && <div className="absolute -translate-x-1/2 -translate-y-1/2 rounded-full bg-blue-400/20 border border-blue-500/40" style={{ width: accuracyPx * 2, height: accuracyPx * 2 }} />}
            <div className="absolute -translate-x-1/2 -translate-y-1/2 size-5 rounded-full border-[3px] border-white bg-blue-600 shadow-[0_1px_10px_rgba(37,99,235,0.85)]" />
          </div>}
          {candidate && <div className="absolute z-20 pointer-events-none -translate-x-1/2 -translate-y-full text-amber-600 drop-shadow-lg" style={getMapStyle([candidate.latitude, candidate.longitude])} title="Обрана точка"><MapPin size={34} fill="#fef3c7" strokeWidth={2.5}/></div>}
        </div>
        {/* Mobile dock: the selected dish remains usable without scrolling down to the side list. */}
        {visiblePopup && <div className="absolute inset-x-3 bottom-12 z-[38] lg:hidden" data-map-control="true">
          {expandedCluster ? <DishMapGroupPopup dishes={expandedClusterDishes} renderPhoto={renderPhoto} onChoose={id => chooseDish(id, true)} onClose={() => setOpenClusterKey(null)} />
            : activeDish && <>
              <DishMapPopup dish={activeDish} renderPhoto={renderPhoto} origin={origin} onClose={closePopup} />
              <button type="button" onClick={() => listRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' })} className="mt-1.5 bg-white/95 dark:bg-[#273642] text-brand-700 dark:text-brand-300 border border-brand-700/50 rounded-lg w-full py-2 text-xs font-semibold">Показати в списку «Страви поруч»</button>
            </>}
        </div>}
        <div className="absolute top-4 right-4 z-30 flex flex-col gap-2" data-map-control="true">
          <button type="button" onClick={() => setCamera(previous => zoomMapAtPoint(previous.center, previous.zoom, clampMapZoom(previous.zoom + 1), 0, 0))} className="p-2.5 rounded-lg bg-white text-[#19273b] shadow" aria-label="Збільшити масштаб"><Plus size={19}/></button>
          <button type="button" onClick={() => setCamera(previous => zoomMapAtPoint(previous.center, previous.zoom, clampMapZoom(previous.zoom - 1), 0, 0))} className="p-2.5 rounded-lg bg-white text-[#19273b] shadow" aria-label="Зменшити масштаб"><Minus size={19}/></button>
          <button type="button" onClick={locate} disabled={locating} className="p-2.5 rounded-lg bg-white text-[#19273b] shadow disabled:opacity-50" aria-label="Моє місцезнаходження">{locating ? <Loader2 size={19} className="animate-spin"/> : <LocateFixed size={19}/>}</button>
        </div>
        {userLocation && <span className="sr-only" role="status">Синій маркер: {locationLabel(userLocation)}. Широта {userLocation.latitude.toFixed(5)}, довгота {userLocation.longitude.toFixed(5)}.</span>}
        <p className="pointer-events-none absolute bottom-2 left-2 z-30 rounded-md bg-white/95 px-2 py-1 text-[11px] text-[#19273b]">{pickOnMap ? 'Натисніть на мапі для вибору точки' : 'Перетягніть · Коліщатко — масштаб · Маркери за підтвердженими координатами'}</p>
        <p className="absolute bottom-2 right-2 z-30 bg-white/90 text-[10px] px-1 text-[#19273b]" data-map-control="true">© <a target="_blank" rel="noreferrer" href="https://www.openstreetmap.org/copyright" className="underline">OpenStreetMap contributors</a></p>
      </div>
      <aside ref={listRef} aria-label="Страви поруч" className="rounded-2xl border border-brand-700/60 p-3 max-h-[480px] lg:max-h-[560px] overflow-y-auto scroll-smooth">
        <div className="flex justify-between items-center gap-2 mb-2"><h2 className="text-lg font-semibold">Страви поруч</h2>{!hideResults && <p className="page-subtitle text-xs tabular-nums">{filtered.length} страв · {locatedCount} на мапі</p>}</div>
        <label className="block mb-2 text-xs font-semibold" htmlFor="map-sort-mode">Сортувати оголошення
          <select id="map-sort-mode" value={sortMode} onChange={event => {
            const sortOverride = event.target.value as DishSortMode;
            setSession(current => ({ ...current, sortOverride }));
          }} className="input-brand !h-10 mt-1 !text-sm">
            <option value="nearest" disabled={!userLocation}>Найближчі</option>
            <option value="newest">Найновіші</option>
            <option value="price-asc">Найменша ціна</option>
            <option value="price-desc">Найбільша ціна</option>
          </select>
        </label>
        <p className="text-xs text-brand-700 dark:text-brand-400 mb-2">
          {userLocation
            ? sortMode === 'nearest' ? `Найближчі першими · ${userLocation.source === 'gps' ? 'GPS' : 'вибрана точка'}` : 'Місцезнаходження визначено · відстані показано в картках'
            : 'Місцезнаходження не визначено — за замовчуванням найновіші першими.'}
        </p>
        {missingCount > 0 && radius === null && <p className="mb-2 text-xs text-amber-700 dark:text-amber-300">Для {missingCount} оголошень потрібно підтвердити адресу: їх не показано маркерами.</p>}
        {!hideResults && !filtered.length && <p className="text-sm p-4">{radius !== null && !userLocation ? 'Спочатку визначте місцезнаходження, щоб показати страви в обраному радіусі.' : 'Поблизу немає доступних страв за обраними фільтрами.'}</p>}
        <div className="space-y-2.5">{filtered.map(dish => {
          const isActive = active?.id === dish.id;
          const point = coordinatesOf(dish);
          return <article key={dish.id} ref={element => { if (element) cardRefs.current.set(dish.id, element); else cardRefs.current.delete(dish.id); }}
            className={`panel relative p-3 pl-4 space-y-2 border-2 transition-[border-color,background-color,box-shadow] duration-150 ${isActive ? '!border-brand-500 !bg-brand-50 dark:!bg-[#194333] shadow-[0_0_0_2px_rgba(37,179,89,0.3)]' : '!border-transparent'}`}>
            {isActive && <span aria-hidden="true" className="absolute left-0 top-2 bottom-2 w-[5px] rounded-r bg-brand-500" />}
            <button type="button" onClick={() => selectFromList(dish.id)} aria-pressed={isActive} className="flex gap-2 items-start text-left w-full min-w-0">
              {renderPhoto?.(dish, 'w-[72px] h-[68px] rounded-lg shrink-0') ?? (dish.imageUrl ? <img src={dish.imageUrl} alt="" className="w-[72px] h-[68px] object-cover rounded-lg bg-white shrink-0"/> : <div className="w-[72px] h-[68px] bg-white rounded-lg shrink-0" aria-label="Фото відсутнє"/>)}
              <div className="min-w-0 flex-1">
                <div className="flex items-start gap-1 justify-between"><h3 className="font-semibold line-clamp-2 text-sm">{dish.title}</h3>{isActive && <span className="shrink-0 rounded-full bg-brand-700 text-white px-2 py-0.5 text-[10px] font-bold">Вибрано</span>}</div>
                <p className="font-bold text-sm mt-1">{dish.isFree ? 'Безкоштовно' : `${dish.price} грн за порцію`}</p>
                <p className="page-subtitle text-xs mt-1 flex items-start gap-1"><MapPin size={12} className="shrink-0 mt-0.5"/><span className="min-w-0 break-words">{formatDishAddress(dish)}</span></p>
                <p className={`text-xs mt-1 ${point ? 'text-brand-700 dark:text-brand-400' : 'text-amber-700 dark:text-amber-300'}`}>{origin ? formatDishDistance(distanceToDish(origin, dish)) : point ? 'Визначте своє місцезнаходження для розрахунку відстані' : 'Місцезнаходження не визначено'}</p>
              </div>
            </button>
            <div className="flex gap-2 justify-between items-center"><ExpirationBadge expiresAt={dish.expiresAt}/><span className="text-xs">{dish.portionsAvailable} порц.</span></div>
            <Link to={`/dishes/${dish.id}`} className="btn-brand w-full text-xs !py-2">Деталі страви</Link>
          </article>;
        })}</div>
      </aside>
    </div>
  </section>;
}
