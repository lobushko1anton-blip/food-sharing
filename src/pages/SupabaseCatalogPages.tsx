import { createContext, useContext, useMemo, useState } from 'react';
import { Outlet } from 'react-router-dom';
import { DishReadError } from '../components/dishes/DishReadStatus';
import { SupabaseDishImage } from '../components/dishes/SupabaseDishImage';
import { createMapPhotoCache, SupabaseMapPhoto } from '../components/map/SupabaseMapPhoto';
import { useNow } from '../hooks/useNow';
import { useAuth } from '../context/AuthContext';
import { useSupabaseDishRead } from '../hooks/useSupabaseDishRead';
import {
  loadPublicCatalog, loadPublicDishSellers, publicCatalogLimit, publicDishPhotos, toPublicDish,
} from '../services/supabasePublicCatalog';
import type { SupabaseSellerRating } from '../services/supabaseReviewMapper';
import { getExpirationInfo } from '../utils/expiration';
import { CatalogView } from './CatalogPage';
import { MapView } from './MapPage';

async function loadCatalog(signal: AbortSignal) {
  const catalog = await loadPublicCatalog(signal);
  const sellers = await loadPublicDishSellers(catalog.dishes, signal).catch(() => {
    signal.throwIfAborted();
    return new Map<string, SupabaseSellerRating>();
  });
  return { ...catalog, sellers };
}

const CatalogContext = createContext<ReturnType<typeof useSupabaseDishRead<Awaited<ReturnType<typeof loadCatalog>>>> | null>(null);

export function SupabaseCatalogLayout() {
  const catalog = useSupabaseDishRead(loadCatalog);
  return <CatalogContext.Provider value={catalog}><Outlet /></CatalogContext.Provider>;
}

const emptySellers: ReadonlyMap<string, SupabaseSellerRating> = new Map();

function useCatalogView() {
  const catalog = useContext(CatalogContext);
  if (!catalog) throw new Error('SupabaseCatalogLayout is required');
  const { state, retry } = catalog;
  const now = useNow(30_000);
  const data = state.status === 'ready' ? state.data : undefined;
  const sellers = data?.sellers ?? emptySellers;
  const photos = useMemo(() => new Map(data?.dishes.map(row => [row.id, publicDishPhotos(row)[0]])), [data]);
  const dishes = useMemo(() => data?.dishes
    .map(row => toPublicDish(row, sellers.get(row.ownerId)))
    .filter(dish => !getExpirationInfo(dish.expiresAt, now).isExpired) ?? [], [data, now, sellers]);

  const resultsStatus = state.status === 'loading' ? <p role="status" className="panel text-sm">Завантажуємо оголошення…</p>
    : state.status === 'error' ? <DishReadError message="Не вдалося завантажити оголошення." retry={retry} />
    : data?.limited ? <p role="status" className="panel text-sm">
      Показано до {publicCatalogLimit} найновіших оголошень. Пошук, фільтри й мапа працюють у межах цієї вибірки.
    </p> : null;

  return { dishes, now, photos, sellers, resultsStatus, hideResults: state.status !== 'ready', retry };
}

export function SupabaseCatalogPage() {
  const { photos, sellers, retry, ...view } = useCatalogView();
  const { user } = useAuth();
  return <CatalogView {...view} readOnly canBook canCreate={user?.role === 'cook'} sellerRatings={sellers}
    renderPhoto={dish => <SupabaseDishImage photo={photos.get(dish.id)} alt={dish.title} className="h-full w-full" />} />;
}

export function SupabaseMapPage() {
  const { photos, sellers, retry, ...view } = useCatalogView();
  // The map session remounts this page whenever the verified account changes.
  const [acquirePhoto] = useState(createMapPhotoCache);
  return <MapView {...view} refreshDishes={retry}
    renderPinPhoto={dish => <SupabaseMapPhoto path={photos.get(dish.id)?.storagePath} acquire={acquirePhoto} pin />}
    renderPhoto={(dish, className) => <SupabaseMapPhoto path={photos.get(dish.id)?.storagePath} acquire={acquirePhoto} className={className} />}
  />;
}
