import { useState, type Dispatch, type SetStateAction } from 'react';
import { Star, Trash2 } from 'lucide-react';
import {
  DishPhotoDropZone, DishPhotoError, DishPhotoGrid, DishPhotoHeading, DishPhotoTile,
  maxDishPhotos as MAX_PHOTOS, photoMainAction, photoRemoveAction,
} from './DishPhotoLayout';

const MAX_FILE_BYTES = 1_000_000;

/** Зменшуємо фотографії перед LocalStorage: п'ять оригіналів по 1 МБ переповнюють квоту браузера. */
const readPhoto = (file: File): Promise<string> => new Promise((resolve, reject) => {
  const reader = new FileReader();
  reader.onerror = () => reject(Error('read'));
  reader.onload = () => {
    if (typeof reader.result !== 'string') { reject(Error('read')); return; }
    const img = new Image();
    img.onerror = () => reject(Error('image'));
    img.onload = () => {
      try {
        const canvas = document.createElement('canvas');
        const maxDimension = 1280;
        const factor = Math.min(1, maxDimension / Math.max(img.naturalWidth, img.naturalHeight));
        canvas.width = Math.max(1, Math.round(img.naturalWidth * factor));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * factor));
        const ctx = canvas.getContext('2d');
        if (!ctx) throw Error('canvas');
        ctx.fillStyle = '#ffffff';
        ctx.fillRect(0, 0, canvas.width, canvas.height);
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        let result = '';
        for (let attempt = 0; attempt < 10; attempt++) {
          result = canvas.toDataURL('image/jpeg', Math.max(0.48, 0.83 - attempt * 0.055));
          if (result.length <= 400_000) break;
          const before = document.createElement('canvas');
          before.width = canvas.width;
          before.height = canvas.height;
          const original = before.getContext('2d');
          if (!original) break;
          original.drawImage(canvas, 0, 0);
          canvas.width = Math.max(1, Math.round(canvas.width * 0.84));
          canvas.height = Math.max(1, Math.round(canvas.height * 0.84));
          ctx.drawImage(before, 0, 0, canvas.width, canvas.height);
        }
        if (!result || result.length > 400_000) throw Error('large');
        resolve(result);
      } catch { reject(Error('compress')); }
    };
    img.src = reader.result;
  };
  reader.readAsDataURL(file);
});

type Props = {
  photos: string[];
  onPhotosChange: Dispatch<SetStateAction<string[]>>;
  busy: boolean;
  onBusyChange: (busy: boolean) => void;
  error?: string;
  onErrorChange: (error?: string) => void;
  inputClassName: string;
};

export function DishPhotoSection({ photos, onPhotosChange, busy, onBusyChange, error, onErrorChange, inputClassName }: Props) {
  const [photoLink, setPhotoLink] = useState('');
  const isFull = photos.length >= MAX_PHOTOS;

  const processFiles = async (files: File[]) => {
    if (!files.length || busy) return;
    if (files.length + photos.length > MAX_PHOTOS) {
      onErrorChange('Можна додати не більше 5 фотографій.');
      return;
    }
    if (files.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > MAX_FILE_BYTES)) {
      onErrorChange('Оберіть JPG, PNG або WebP розміром до 1 МБ кожен.');
      return;
    }
    onBusyChange(true);
    try {
      const data = await Promise.all(files.map(readPhoto));
      onPhotosChange(current => [...current, ...data].slice(0, MAX_PHOTOS));
      onErrorChange();
    } catch {
      onErrorChange('Не вдалося прочитати фотографії.');
    } finally {
      onBusyChange(false);
    }
  };

  const addLink = () => {
    if (isFull) {
      onErrorChange('Можна додати не більше 5 фотографій.');
      return;
    }
    try {
      const url = new URL(photoLink.trim());
      if (!['http:', 'https:'].includes(url.protocol)) throw Error('protocol');
      onPhotosChange(current => [...current, photoLink.trim()]);
      setPhotoLink('');
      onErrorChange();
    } catch {
      onErrorChange('Вкажіть коректне посилання http:// або https://.');
    }
  };

  const removePhoto = (index: number) => onPhotosChange(current => current.filter((_, i) => i !== index));
  const setCover = (index: number) => onPhotosChange(current => [current[index], ...current.filter((_, i) => i !== index)]);

  return <div className="space-y-3">
    <DishPhotoHeading count={photos.length}/>
    <DishPhotoDropZone full={isFull} busy={busy} error={error} onFiles={files => void processFiles(files)}
      onDropFiles={files => { if (!isFull) void processFiles(files); }}/>
    <DishPhotoError error={error}/>
    <div className="flex flex-col gap-2 sm:flex-row">
      <input className={inputClassName} type="url" aria-label="Посилання на фотографію" value={photoLink}
        onChange={e => setPhotoLink(e.target.value)} placeholder="https://… (необов’язково)"/>
      <button type="button" onClick={addLink} disabled={!photoLink.trim() || isFull}
        className="shrink-0 rounded-xl border border-brand-700 px-4 py-2 text-sm font-semibold text-brand-700 disabled:opacity-40 dark:text-brand-400">Додати за посиланням</button>
    </div>
    <p className="page-subtitle text-xs">Головне фото буде показано в каталозі. Файли автоматично стискаються для збереження у браузері; поле посилання не замінює вже додані фото.</p>
    {photos.length > 0 && <DishPhotoGrid>
      {photos.map((url, index) => <DishPhotoTile key={`${index}-${url.slice(0,50)}`}
        caption={index === 0 ? 'Головне фото' : `Фото ${index + 1}`}
        image={<img src={url} alt={`Фотографія ${index + 1}`} className="h-full w-full object-cover"/>}>
        <button type="button" disabled={index === 0} onClick={() => setCover(index)} className={photoMainAction}><Star size={12}/>Головне</button>
        <button type="button" onClick={() => removePhoto(index)} className={photoRemoveAction}><Trash2 size={12}/>Прибрати</button>
      </DishPhotoTile>)}
    </DishPhotoGrid>}
  </div>;
}
