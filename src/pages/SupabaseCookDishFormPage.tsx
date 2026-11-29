import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { DishEditForm } from '../components/dishes/DishEditForm';
import { DishReadError } from '../components/dishes/DishReadStatus';
import { SupabaseDishImage } from '../components/dishes/SupabaseDishImage';
import { SelectedDishPhoto, SupabaseCookDishPhotos } from '../components/dishes/SupabaseCookDishPhotos';
import { useAuth } from '../context/AuthContext';
import { useSupabaseDishRead } from '../hooks/useSupabaseDishRead';
import {
  canEditCookDish, cookDishBaseline, cookDishFields, cookDishPatch, dishWriteOutcomeUnknown, nextDishPhotoPosition, validateCookDish,
} from '../services/supabaseCookDishEditor';
import { supabaseDishService, SupabaseDishPhotoError, type SupabaseDishPhoto, type SupabaseDishWithPhotos } from '../services/supabaseDishService';
import { toPublicDish } from '../services/supabasePublicCatalog';
import type { DishInput } from '../types/dish';
import type { User } from '../types/user';
import { isProfileLocation } from '../utils/profile';

export function SupabaseCookDishFormPage() {
  const { user } = useAuth();
  const { id } = useParams<{ id: string }>();
  if (!user) return null;
  return id ? <ExistingCookDishForm key={id} id={id} user={user} /> : <CookDishForm user={user} />;
}

function ExistingCookDishForm({ id, user }: { id: string; user: User }) {
  const load = useCallback((signal: AbortSignal) => supabaseDishService.getMine(id, user.id, signal), [id, user.id]);
  const { state, retry } = useSupabaseDishRead(load);
  if (state.status === 'loading') return <p role="status" className="panel">Завантажуємо оголошення…</p>;
  if (state.status === 'error') return <DishReadError message="Не вдалося завантажити оголошення." retry={retry} />;
  if (!state.data) return <section className="panel">
    <h1 className="text-xl font-bold">Оголошення не знайдено або недоступне</h1>
    <Link to="/my-dishes" className="mt-4 inline-block underline">До моїх оголошень</Link>
  </section>;
  return <CookDishForm user={user} initial={state.data} />;
}

function CookDishForm({ user, initial }: { user: User; initial?: SupabaseDishWithPhotos }) {
  const navigate = useNavigate();
  const [dish, setDish] = useState(initial);
  const [selected, setSelected] = useState<File[]>([]);
  const [cleanup, setCleanup] = useState<SupabaseDishPhoto>();
  const [photoBusy, setPhotoBusy] = useState(false);
  const [photoIssue, setPhotoIssue] = useState('');
  const [blocked, setBlocked] = useState('');
  const operation = useRef(false);
  const lifecycle = useRef<AbortController | null>(null);
  const baseline = useRef(initial ? cookDishBaseline(initial) : {});
  useEffect(() => {
    const controller = new AbortController();
    lifecycle.current = controller;
    return () => controller.abort();
  }, []);

  const photos = (dish?.photos ?? []).filter(photo => !photo.removedAt).sort((a, b) => a.position - b.position);
  const ready = photos.filter(photo => photo.uploadedAt);
  const readOnly = Boolean(blocked || (dish && !canEditCookDish(dish)));

  async function refresh(id: string, signal: AbortSignal) {
    signal.throwIfAborted();
    const row = await supabaseDishService.getMine(id, user.id, signal);
    signal.throwIfAborted();
    if (row) setDish(row);
    else setBlocked('Оголошення більше недоступне. Перевірте список ваших оголошень.');
    return row;
  }

  async function save(input: DishInput, mode: 'draft' | 'pending') {
    const signal = lifecycle.current?.signal;
    if (!signal || signal.aborted || operation.current || readOnly) return;
    operation.current = true;
    setPhotoIssue('');
    let current = dish;
    let phase: 'create' | 'save' | 'photo' | 'submit' = current ? 'save' : 'create';
    let attemptedPosition: number | undefined;
    let remaining = [...selected];
    try {
      const fields = cookDishFields(input);
      if (!current) {
        const created = await supabaseDishService.createDraft(fields, user.id);
        signal.throwIfAborted();
        current = { ...created, photos: [] };
        setDish(current);
      } else {
        const checked = await refresh(current.id, signal);
        if (!checked || !canEditCookDish(checked)) return 'Статус оголошення змінився. Перевірте актуальний стан.';
        current = checked;
        const patch = cookDishPatch(fields, baseline.current);
        if (Object.keys(patch).length || checked.status === 'rejected') {
          const updated = await supabaseDishService.saveDraft(checked.id, patch, user.id);
          signal.throwIfAborted();
          current = { ...updated, photos: checked.photos };
          setDish(current);
        }
      }
      baseline.current = fields;
      phase = 'photo';
      for (const file of selected) {
        attemptedPosition = nextDishPhotoPosition(current.photos);
        if (attemptedPosition === undefined) return 'На сервері вже є п’ять фото. Видаліть зайве фото або приберіть вибрані файли.';
        const photo = await supabaseDishService.uploadPhoto(current.id, attemptedPosition, file, user.id, signal);
        signal.throwIfAborted();
        current = { ...current, photos: [...current.photos, photo] };
        setDish(current);
        remaining = remaining.slice(1);
        setSelected(remaining);
        attemptedPosition = undefined;
      }
      if (mode === 'pending') {
        phase = 'submit';
        signal.throwIfAborted();
        await supabaseDishService.setStatus(current.id, 'submit', undefined, user.id);
        signal.throwIfAborted();
      }
      navigate('/my-dishes');
    } catch (error) {
      if (signal.aborted) return;
      if (!current) {
        if (dishWriteOutcomeUnknown(error)) {
          const message = 'Результат створення чернетки невідомий. Перевірте список оголошень перед новою спробою, щоб не створити дубль.';
          setBlocked(message);
          return message;
        }
        return 'Не вдалося створити чернетку. Перевірте з’єднання та дані форми.';
      }
      if (phase === 'photo' && error instanceof SupabaseDishPhotoError) {
        setDish({ ...current, photos: [...current.photos, error.photo] });
        remaining = remaining.slice(1);
        setSelected(remaining);
      }
      const latest = await refresh(current.id, signal).catch(() => null);
      if (signal.aborted) return;
      if (phase === 'photo') {
        if (!(error instanceof SupabaseDishPhotoError) && attemptedPosition !== undefined
          && latest?.photos.some(photo => photo.position === attemptedPosition && !photo.removedAt)) {
          setSelected(remaining.slice(1));
        } else if (!latest && !(error instanceof SupabaseDishPhotoError)) {
          setBlocked('Стан завантаження невідомий. Відкрийте збережену чернетку зі списку та перевірте фотографії.');
        }
        return 'Чернетку збережено. Завантаження фото перервалося. Перевірте фото, підтвердьте завантажене або видаліть незавершений запис і додайте файл знову.';
      }
      if (phase === 'submit') {
        if (latest?.status === 'pending') { navigate('/my-dishes'); return; }
        if (dishWriteOutcomeUnknown(error)) {
          setBlocked('Дані збережено. Результат надсилання невідомий. Перевірте актуальний статус у списку.');
          return;
        }
        return 'Дані збережено. Сервер не прийняв оголошення на модерацію. Перевірте термін, порції, адресу та фото.';
      }
      if (dishWriteOutcomeUnknown(error)) {
        setBlocked('Результат збереження невідомий. Відкрийте оголошення зі списку й перевірте його перед повторною спробою.');
        return;
      }
      return 'Не вдалося зберегти зміни. Перевірте дані та актуальний стан оголошення.';
    } finally {
      operation.current = false;
    }
  }

  async function changePhoto(action: 'confirm' | 'remove' | 'cleanup', photo: SupabaseDishPhoto) {
    const signal = lifecycle.current?.signal;
    if (!dish || !signal || signal.aborted || operation.current || readOnly) return;
    operation.current = true;
    setPhotoBusy(true);
    setPhotoIssue('');
    try {
      if (action === 'confirm') await supabaseDishService.confirmPhoto(dish.id, photo.id, user.id);
      if (action === 'remove') await supabaseDishService.deletePhoto(dish.id, photo.id, user.id);
      if (action === 'cleanup') {
        await supabaseDishService.deleteDetachedPhoto(photo, user.id);
        if (!signal.aborted) setCleanup(undefined);
      }
      await refresh(dish.id, signal);
    } catch (error) {
      if (signal.aborted) return;
      if (error instanceof SupabaseDishPhotoError && error.phase === 'delete') setCleanup(error.photo);
      const latest = await refresh(dish.id, signal).catch(() => null);
      if (signal.aborted) return;
      if (action === 'confirm' && latest?.photos.some(item => item.id === photo.id && item.uploadedAt)) return;
      setPhotoIssue(action === 'confirm'
        ? 'Не вдалося підтвердити фото. Якщо файл не завантажився, видаліть цей запис і додайте файл знову.'
        : 'Не вдалося завершити видалення файлу. Перевірте список фотографій і повторіть доступну дію.');
    } finally {
      operation.current = false;
      if (!signal.aborted) setPhotoBusy(false);
    }
  }

  return <DishEditForm existingDish={initial && toPublicDish(initial)} rejectionReason={dish?.moderationReason}
    suggestedLocation={isProfileLocation(user.profileLocation) ? user.profileLocation : null}
    readOnly={readOnly} photoBusy={photoBusy} photoCount={ready.length + selected.length}
    photoPreview={ready[0] ? <SupabaseDishImage photo={ready[0]} alt="Головне фото страви" className="h-full w-full" />
      : selected[0] && <SelectedDishPhoto file={selected[0]} className="h-full w-full object-cover" />}
    notice={readOnly || dish && !initial ? <p className="panel mb-4 text-sm" role="status">
      {blocked || (readOnly ? 'Редагування доступне для чернеток і відхилених оголошень.' : `Чернетку збережено. Код ${dish?.publicCode}.`)}
    </p> : undefined}
    renderPhotos={(error, setError, saving) => <SupabaseCookDishPhotos photos={photos} selected={selected}
      setSelected={files => { setPhotoIssue(''); setSelected(files); }} disabled={saving || photoBusy || readOnly} readOnly={readOnly}
      confirm={photo => void changePhoto('confirm', photo)} remove={photo => void changePhoto('remove', photo)}
      retryCleanup={() => cleanup && void changePhoto('cleanup', cleanup)} cleanupPending={Boolean(cleanup)}
      error={photoIssue || error} setError={setError} />}
    prepareSave={(input, mode) => validateCookDish(input, mode === 'pending', ready.length + selected.length, photos.length - ready.length)}
    onSave={save} />;
}
