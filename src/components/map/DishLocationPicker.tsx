import { useEffect, useId, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent, type Ref } from 'react';
import { Check, MapPin, Minus, MousePointer2, Plus, X } from 'lucide-react';
import type { useDishPickup } from '../../hooks/useDishPickup';
import { type GeoPoint } from '../../utils/dishGeo';
import { mapPointToCoordinates, projectMap, unprojectMap, zoomMapAtPoint } from '../../utils/mapProjection';
import { defaultMapCamera, type Camera } from '../../utils/mapSession';
import { GeolocationButton, GeolocationFeedback } from './LocationControls';

type Props = {
  pickup: ReturnType<typeof useDishPickup>;
  onConfirm: () => void;
  onCancel: () => void;
  confirmButtonRef?: Ref<HTMLButtonElement>;
  confirmationHintRef?: Ref<HTMLParagraphElement>;
};

const locationStyle = (point: GeoPoint, camera: Camera) => {
  const a = projectMap(point.latitude, point.longitude, camera.zoom);
  const b = projectMap(camera.center[0], camera.center[1], camera.zoom);
  return { left: `calc(50% + ${a.x - b.x}px)`, top: `calc(50% + ${a.y - b.y}px)` };
};

export function DishLocationPicker({ pickup, onConfirm, onCancel, confirmButtonRef, confirmationHintRef }: Props) {
  const { selection, initialPoint, previewPoint, confirmedPoint, pendingPoint, offeredPoint, canConfirm, startPicking } = pickup;
  const { candidate, pickOnMap, locate, locating, geoError, choosePoint } = selection;
  const point = pendingPoint ?? confirmedPoint;
  const confirmationHintId = useId();
  const [camera, setCamera] = useState<Camera>(() => initialPoint
    ? { center: [initialPoint.latitude, initialPoint.longitude], zoom: 16 } : defaultMapCamera);

  useEffect(() => {
    if (previewPoint) setCamera({ center: [previewPoint.latitude, previewPoint.longitude], zoom: 16 });
  }, [previewPoint]);

  const [viewport, setViewport] = useState({ width: 520, height: 270 });
  const mapRef = useRef<HTMLDivElement>(null);
  const panStart = useRef<{ id: number; x: number; y: number; camera: Camera } | null>(null);
  const [pan, setPan] = useState({ x: 0, y: 0 });

  useEffect(() => {
    const el = mapRef.current;
    if (!el) return;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      setViewport(prev => prev.width === rect.width && prev.height === rect.height ? prev : { width: rect.width, height: rect.height });
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, []);

  useEffect(() => {
    const el = mapRef.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const rect = el.getBoundingClientRect();
      const delta = e.deltaY * (e.deltaMode === 1 ? 16 : 1);
      const step = Math.max(-0.5, Math.min(0.5, -delta * 0.004));
      setCamera(prev => zoomMapAtPoint(prev.center, prev.zoom, prev.zoom + step,
        e.clientX - rect.left - rect.width / 2, e.clientY - rect.top - rect.height / 2));
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, []);

  const tiles = useMemo(() => {
    const z = Math.floor(camera.zoom);
    const tileSize = 256 * 2 ** (camera.zoom - z);
    const world = 2 ** z;
    const center = projectMap(camera.center[0], camera.center[1], camera.zoom);
    const fromX = Math.floor((center.x - viewport.width / 2) / tileSize) - 1;
    const toX = Math.ceil((center.x + viewport.width / 2) / tileSize) + 1;
    const fromY = Math.floor((center.y - viewport.height / 2) / tileSize) - 1;
    const toY = Math.ceil((center.y + viewport.height / 2) / tileSize) + 1;
    const output: { key: string; url: string; x: number; y: number }[] = [];
    for (let y = fromY; y <= toY; y++) {
      if (y < 0 || y >= world) continue;
      for (let x = fromX; x <= toX; x++) {
        output.push({ key: `${z}/${x}/${y}`, url: `https://tile.openstreetmap.org/${z}/${((x % world) + world) % world}/${y}.png`, x: x * tileSize - center.x, y: y * tileSize - center.y });
      }
    }
    return { output, tileSize };
  }, [camera, viewport]);

  const down = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.button !== 0 || (event.target as HTMLElement).closest('button, a')) return;
    panStart.current = { id: event.pointerId, x: event.clientX, y: event.clientY, camera };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const move = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = panStart.current;
    if (start?.id !== event.pointerId) return;
    setPan({ x: event.clientX - start.x, y: event.clientY - start.y });
  };
  const up = (event: ReactPointerEvent<HTMLDivElement>) => {
    const start = panStart.current;
    if (start?.id !== event.pointerId) return;
    const dx = event.clientX - start.x;
    const dy = event.clientY - start.y;
    if (Math.hypot(dx, dy) < 7) {
      if (pickOnMap) {
        const rect = event.currentTarget.getBoundingClientRect();
        const [latitude, longitude] = mapPointToCoordinates(start.camera.center, start.camera.zoom,
          event.clientX - rect.left - rect.width / 2, event.clientY - rect.top - rect.height / 2);
        choosePoint({ latitude, longitude });
      }
    } else {
      const p = projectMap(start.camera.center[0], start.camera.center[1], start.camera.zoom);
      setCamera(current => ({ ...current, center: unprojectMap(p.x - dx, p.y - dy, start.camera.zoom) }));
    }
    panStart.current = null;
    setPan({ x: 0, y: 0 });
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
  };

  return <div className="space-y-3 rounded-xl border border-brand-700/40 bg-white p-3 dark:bg-[#1e2c39]" aria-label="Підтвердження місцезнаходження страви">
    <div className="flex justify-between items-center gap-2"><h3 className="text-sm font-semibold">Підтвердьте адресу отримання на мапі</h3><button type="button" onClick={onCancel} aria-label="Закрити мапу" className="rounded-lg p-1 hover:bg-slate-100 dark:hover:bg-slate-700"><X size={17}/></button></div>
    <div className="flex flex-wrap gap-2">
      <GeolocationButton locate={locate} locating={locating}/>
      <button type="button" onClick={startPicking} aria-pressed={pickOnMap}
        className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-2 text-sm font-semibold ${pickOnMap
          ? 'border-amber-500 bg-amber-100 text-amber-950' : 'border-brand-700/60 hover:bg-brand-700/10'}`}>
        <MousePointer2 size={16} aria-hidden="true"/>Вказати місце вручну
      </button>
    </div>
    <GeolocationFeedback locating={locating} geoError={geoError}/>
    <div ref={mapRef} onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { panStart.current = null; setPan({ x: 0, y: 0 }); }} className={`relative h-[250px] w-full touch-none select-none overflow-hidden rounded-lg border border-brand-700/40 bg-[#e6eee8] ${pickOnMap ? 'cursor-crosshair' : 'cursor-grab'}`} aria-label="Мапа вибору адреси">
      <div className="absolute inset-0 pointer-events-none" style={{ transform: `translate3d(${pan.x}px,${pan.y}px,0)` }}>
        {tiles.output.map(tile => <img key={tile.key} src={tile.url} loading="lazy" draggable={false} alt="" className="absolute max-w-none" style={{ left: `calc(50% + ${tile.x}px)`, top: `calc(50% + ${tile.y}px)`, width: tiles.tileSize, height: tiles.tileSize }} />)}
        {point && <span role="img" aria-label="Обрана точка отримання" className="pointer-events-none absolute z-10 -translate-x-1/2 -translate-y-full text-[#166534] drop-shadow" style={locationStyle(point, camera)}><MapPin size={32} fill="white" aria-hidden="true"/></span>}
      </div>
      <div className="absolute right-2 top-2 z-20 flex flex-col gap-1">
        <button type="button" onClick={() => setCamera(c => zoomMapAtPoint(c.center, c.zoom, c.zoom + 1, 0, 0))} className="rounded bg-white p-2 text-[#19273b] shadow" aria-label="Збільшити масштаб"><Plus size={18}/></button>
        <button type="button" onClick={() => setCamera(c => zoomMapAtPoint(c.center, c.zoom, c.zoom - 1, 0, 0))} className="rounded bg-white p-2 text-[#19273b] shadow" aria-label="Зменшити масштаб"><Minus size={18}/></button>
      </div>
      <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer" className="absolute bottom-1 right-1 z-20 bg-white/90 text-[9px] text-[#19273b] underline" onPointerDown={event => event.stopPropagation()}>© OpenStreetMap</a>
    </div>
    {pickOnMap && <p role="status" className="text-xs text-amber-700 dark:text-amber-300">Натисніть потрібне місце на мапі.</p>}
    {point && <div aria-live="polite" className="space-y-1 text-xs text-brand-700 dark:text-brand-400">
      <p>{candidate ? candidate.source === 'gps' ? 'GPS' : 'Вибрано вручну' : offeredPoint ? 'Точка з профілю' : 'Збережена точка'} · {point.latitude.toFixed(6)}, {point.longitude.toFixed(6)}</p>
      {candidate && candidate.address === undefined && <p>Визначаємо адресу…</p>}
    </div>}
    {pendingPoint && <p ref={confirmationHintRef} id={confirmationHintId} tabIndex={-1} role="status"
      className="rounded-lg border border-brand-700/35 bg-brand-50 px-3 py-2 text-sm text-brand-700 dark:border-brand-500/45 dark:bg-brand-700/20 dark:text-brand-300">
      Точка обрана, але ще не підтверджена. Натисніть «Підтвердити точку», щоб зберегти місцезнаходження.
    </p>}
    <div className="flex flex-wrap justify-end gap-2">
      <button type="button" onClick={onCancel} className="rounded-lg border border-brand-700 px-3 py-2 text-sm">Скасувати</button>
      <button ref={confirmButtonRef} type="button" disabled={!canConfirm} aria-describedby={pendingPoint ? confirmationHintId : undefined}
        onClick={onConfirm} className={`btn-brand gap-1.5 disabled:opacity-50 ${pendingPoint ? 'ring-2 ring-brand-500 ring-offset-2 ring-offset-white dark:ring-brand-400 dark:ring-offset-slate-800' : ''}`}>
        <Check size={17} aria-hidden="true"/>Підтвердити точку
      </button>
    </div>
  </div>;
}
