import { useEffect, useState } from 'react';
import { Star, Trash2 } from 'lucide-react';
import { isDishPhotoFile, type SupabaseDishPhoto } from '../../services/supabaseDishService';
import { SupabaseDishImage } from './SupabaseDishImage';
import {
  DishPhotoDropZone, DishPhotoError, DishPhotoGrid, DishPhotoHeading, DishPhotoTile,
  maxDishPhotos, photoMainAction, photoRemoveAction,
} from './DishPhotoLayout';

export function SelectedDishPhoto({ file, className }: { file: File; className?: string }) {
  const [preview, setPreview] = useState<{ file: File; url: string } | null>(null);
  useEffect(() => {
    const url = URL.createObjectURL(file);
    setPreview({ file, url });
    return () => URL.revokeObjectURL(url);
  }, [file]);
  return preview?.file === file ? <img src={preview.url} alt={file.name} className={className} /> : null;
}

export function SupabaseCookDishPhotos({ photos, selected, setSelected, confirm, remove, retryCleanup, cleanupPending, error, setError, disabled, readOnly }: {
  photos: SupabaseDishPhoto[]; selected: File[]; setSelected: (files: File[]) => void;
  confirm: (photo: SupabaseDishPhoto) => void; remove: (photo: SupabaseDishPhoto) => void;
  retryCleanup: () => void; cleanupPending: boolean; error?: string; setError: (error?: string) => void;
  disabled: boolean; readOnly: boolean;
}) {
  const count = photos.length + selected.length;
  const full = count >= maxDishPhotos;
  const selectFiles = (files: File[]) => {
    if (disabled || !files.length) return;
    if (files.length + count > maxDishPhotos) return setError('Можна додати не більше 5 фотографій.');
    if (files.some(file => !isDishPhotoFile(file))) return setError('Оберіть JPEG, PNG або WebP розміром від 1 до 1 000 000 байтів.');
    setError();
    setSelected([...selected, ...files]);
  };
  const main = photos.find(photo => photo.uploadedAt);

  return <div className="space-y-3">
    <DishPhotoHeading count={count}/>
    {!readOnly && <DishPhotoDropZone full={full} busy={disabled} error={error}
      inputLabel="Додати фотографії" onFiles={selectFiles}/>}
    <DishPhotoError error={error}/>
    {count > 0 && <DishPhotoGrid>
      {photos.map((photo, index) => <DishPhotoTile key={photo.id}
        caption={photo.id === main?.id ? 'Головне фото' : `Фото ${index + 1}`} wrapActions
        image={photo.uploadedAt
          ? <SupabaseDishImage photo={photo} alt={`Фотографія ${index + 1}`} className="h-full w-full"/>
          : <div className="page-subtitle flex h-full items-end justify-center p-2 text-center text-xs">Завантаження не підтверджено</div>}>
        {!readOnly && <>
          {!photo.uploadedAt && <button type="button" disabled={disabled} onClick={() => confirm(photo)}
            className={photoMainAction}>Підтвердити фото</button>}
          <button type="button" disabled={disabled} onClick={() => remove(photo)} className={`${photoRemoveAction} ml-auto`}
            aria-label={`Видалити фото ${photo.position + 1}`}><Trash2 size={12}/>Прибрати</button>
        </>}
      </DishPhotoTile>)}
      {selected.map((file, index) => <DishPhotoTile key={index}
        caption={!photos.length && index === 0 ? 'Головне фото' : `Фото ${photos.length + index + 1}`} wrapActions
        image={<SelectedDishPhoto file={file} className="h-full w-full object-cover"/>}>
        <span className="page-subtitle w-full text-xs">Завантажиться під час збереження</span>
        {!photos.length && index > 0 && !readOnly && <button type="button" disabled={disabled} className={photoMainAction}
          onClick={() => setSelected([file, ...selected.filter((_, i) => i !== index)])}><Star size={12}/>Головне</button>}
        {!readOnly && <button type="button" disabled={disabled} className={`${photoRemoveAction} ml-auto`}
          onClick={() => { setError(); setSelected(selected.filter((_, i) => i !== index)); }}><Trash2 size={12}/>Прибрати файл</button>}
      </DishPhotoTile>)}
    </DishPhotoGrid>}
    {cleanupPending && !readOnly && <button type="button" disabled={disabled} onClick={retryCleanup}
      className="text-sm font-semibold text-brand-700 underline dark:text-brand-400">Повторити очищення файлу</button>}
  </div>;
}
