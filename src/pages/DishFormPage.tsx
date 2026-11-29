import { useMemo, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import { DISHES_STORAGE_KEY, dishService, getDishImages, getDishInputErrors, hasDraftContent } from '../services/dishService';
import { moderationService } from '../services/moderationService';
import { DishPhotoSection } from '../components/dishes/DishPhotoSection';
import { DishEditForm } from '../components/dishes/DishEditForm';
import { isProfileLocation } from '../utils/profile';

export function DishFormPage() {
  const { id } = useParams<{ id: string }>();
  return <DishForm key={id ?? ''} id={id}/>;
}

function DishForm({ id }: { id?: string }) {
  const { user } = useAuth();
  const navigate = useNavigate();
  const isEdit = Boolean(id);
  const existingDish = useMemo(() => id ? dishService.getById(id) : undefined, [id]);
  const latestRejection = existingDish?.status === 'rejected' ? moderationService.getLatestDecision(existingDish.id) : undefined;

  const [photos, setPhotos] = useState<string[]>(() => existingDish ? getDishImages(existingDish) : []);
  const [busy, setBusy] = useState(false);
  if (!user) return null;
  if (isEdit && (!existingDish || existingDish.ownerId !== user.id)) {
    return <section className="mx-auto max-w-xl p-8 text-center"><h1 className="text-xl font-bold">Оголошення не знайдено або недоступне для редагування</h1><Link to="/my-dishes" className="mt-4 inline-block text-brand-700 underline">До моїх страв</Link></section>;
  }

  return <DishEditForm existingDish={existingDish} rejectionReason={latestRejection?.decision === 'rejected' ? latestRejection.reason : undefined}
    suggestedLocation={isProfileLocation(user.profileLocation) ? user.profileLocation : null}
    photos={photos} photoCount={photos.length} photoBusy={busy}
    renderPhotos={(error, onErrorChange, _saving, inputClass) => <DishPhotoSection photos={photos} onPhotosChange={setPhotos} busy={busy}
      onBusyChange={setBusy} error={error} onErrorChange={onErrorChange} inputClassName={inputClass}/>}
    prepareSave={(input, mode) => {
      if (mode === 'draft') return hasDraftContent(input) ? {} : { message: 'Заповніть хоча б одне поле, щоб зберегти чернетку.' };
      const errors = getDishInputErrors(input);
      return { errors, message: Object.keys(errors).length
        ? 'Перевірте обов’язкові поля, позначені червоним. Після виправлення можна надіслати страву на модерацію.' : undefined };
    }}
    onSave={async (input, mode) => {
      const persist = () => id ? dishService.updateDish(user, id, input, mode) : dishService.createDish(user, input, mode);
      const result = navigator.locks ? await navigator.locks.request(DISHES_STORAGE_KEY, persist) : persist();
      if (!result.ok) return result.error ?? 'Не вдалося зберегти оголошення.';
      navigate('/my-dishes');
    }}
  />;
}
