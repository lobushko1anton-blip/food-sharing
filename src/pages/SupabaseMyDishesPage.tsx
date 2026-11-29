import { useCallback, useEffect, useRef, useState } from 'react';
import { DishReadError } from '../components/dishes/DishReadStatus';
import { MyDishesView, type DishListFeedback } from '../components/dishes/MyDishesView';
import { SupabaseDishImage } from '../components/dishes/SupabaseDishImage';
import { useAuth } from '../context/AuthContext';
import { useSupabaseDishRead } from '../hooks/useSupabaseDishRead';
import { dishWriteOutcomeUnknown } from '../services/supabaseCookDishEditor';
import { supabaseDishService, type SupabaseDishWithPhotos } from '../services/supabaseDishService';
import { publicDishPhotos, toPublicDish } from '../services/supabasePublicCatalog';

type ListAction = 'pause' | 'resume' | 'submit' | 'archive';
const success = {
  pause: 'Оголошення призупинено.',
  resume: 'Оголошення відновлено.',
  submit: 'Чернетку надіслано на модерацію.',
  archive: 'Оголошення архівовано.',
};

export function SupabaseMyDishesPage() {
  const { user } = useAuth();
  const userId = user?.id;
  const [feedback, setFeedback] = useState<DishListFeedback | null>(null);
  const [busy, setBusy] = useState(false);
  const operation = useRef(false);
  const lifecycle = useRef<AbortController | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);
  const load = useCallback(async (signal: AbortSignal) => {
    const rows = new Map<string, SupabaseDishWithPhotos>();
    if (!userId) return rows;
    const limit = 100;
    for (let offset = 0;; offset += limit) {
      signal.throwIfAborted();
      const page = await supabaseDishService.listMine({ offset, limit }, userId, signal);
      for (const dish of page) rows.set(dish.id, dish);
      if (page.length < limit) return rows;
    }
  }, [userId]);
  const { state, retry } = useSupabaseDishRead(load);
  const rows = state.status === 'ready' ? state.data : null;

  async function change(id: string, action: ListAction) {
    const signal = lifecycle.current?.signal;
    if (!userId || !signal || signal.aborted || operation.current || !rows?.has(id)) return;
    if (action === 'archive' && !window.confirm('Архівувати це оголошення? Воно зникне зі списку й каталогу.')) return;
    operation.current = true;
    setFeedback(null);
    setBusy(true);
    try {
      if (action === 'archive') await supabaseDishService.archive(id, userId);
      else await supabaseDishService.setStatus(id, action, undefined, userId);
      if (!signal.aborted) setFeedback({ type: 'success', text: success[action] });
    } catch (error) {
      if (!signal.aborted) setFeedback({ type: 'error', text: dishWriteOutcomeUnknown(error)
        ? 'Результат операції невідомий. Перевірте оновлений статус перед повторною спробою.'
        : action === 'submit' ? 'Чернетку не надіслано. Відкрийте форму й перевірте дані та фото.'
          : 'Не вдалося змінити статус оголошення.' });
    } finally {
      operation.current = false;
      if (!signal.aborted) {
        setBusy(false);
        retry();
      }
    }
  }

  return <MyDishesView server dishes={rows ? [...rows.values()].map(dish => toPublicDish(dish)) : []}
    feedback={feedback} busy={busy} rejectionReason={dish => rows?.get(dish.id)?.moderationReason ?? undefined}
    onPause={id => void change(id, 'pause')} onResume={id => void change(id, 'resume')}
    onSubmit={id => void change(id, 'submit')} onArchive={id => void change(id, 'archive')}
    renderPhoto={dish => {
      const row = rows?.get(dish.id);
      return <SupabaseDishImage photo={row && publicDishPhotos(row)[0]} alt={dish.title} className="h-full w-full" />;
    }}
    status={state.status === 'loading' ? <p role="status" className="panel">Завантажуємо оголошення…</p>
      : state.status === 'error' ? <DishReadError message="Не вдалося отримати оголошення." retry={retry} /> : undefined}
  />;
}
