import { useState, type ReactNode } from 'react';
import { ImagePlus } from 'lucide-react';
import { FieldError } from '../ui/FieldError';

export const maxDishPhotos = 5;
export const photoMainAction = 'flex items-center gap-1 text-xs text-brand-700 disabled:opacity-40 dark:text-brand-400';
export const photoRemoveAction = 'flex items-center gap-1 text-xs text-[#d42323] dark:text-red-300';

export function DishPhotoHeading({ count }: { count: number }) {
  return <div className="flex items-center justify-between gap-2">
    <h3 className="text-lg font-semibold">Фотографії страви</h3>
    <span className="page-subtitle text-xs">{count} / {maxDishPhotos}</span>
  </div>;
}

export function DishPhotoDropZone({ full, busy, error, inputLabel, onFiles, onDropFiles = onFiles }: {
  full: boolean; busy: boolean; error?: string; inputLabel?: string;
  onFiles: (files: File[]) => void; onDropFiles?: (files: File[]) => void;
}) {
  const [isDragging, setIsDragging] = useState(false);
  return <label htmlFor="imageUrls"
    onDragEnter={event => {
      event.preventDefault();
      if (!busy) setIsDragging(true);
    }}
    onDragOver={event => {
      event.preventDefault();
      event.dataTransfer.dropEffect = full ? 'none' : 'copy';
    }}
    onDragLeave={event => {
      event.preventDefault();
      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDragging(false);
    }}
    onDrop={event => {
      event.preventDefault();
      event.stopPropagation();
      setIsDragging(false);
      onDropFiles(Array.from(event.dataTransfer.files));
    }}
    className={`flex min-h-[126px] cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-center transition-colors ${isDragging ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-500 dark:bg-brand-700/25' : 'hover:bg-white/50 dark:hover:bg-slate-700'} ${error ? 'border-2 border-[#d42323]' : 'border-brand-700/70'}`}>
    <ImagePlus size={25} className="text-brand-700 dark:text-brand-400"/>
    <span className="text-sm font-semibold">{busy ? 'Завантаження...' : isDragging ? 'Відпустіть фото, щоб додати' : 'Додайте фото готової страви'}</span>
    <span className="page-subtitle text-xs">Натисніть або перетягніть файли сюди · JPG, PNG, WebP · до 5 фото по 1 МБ</span>
    <input id="imageUrls" aria-label={inputLabel} aria-invalid={Boolean(error)} aria-describedby={error ? 'imageUrls-error' : undefined}
      type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={full || busy} className="sr-only"
      onChange={event => {
        const files = Array.from(event.target.files ?? []);
        event.target.value = '';
        onFiles(files);
      }}/>
  </label>;
}

export function DishPhotoError({ error }: { error?: string }) {
  return <FieldError id="imageUrls" message={error} className="mt-1.5 !leading-4 text-[#d42323] dark:text-[#ff9292]"/>;
}

export function DishPhotoGrid({ children }: { children: ReactNode }) {
  return <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{children}</div>;
}

export function DishPhotoTile({ image, caption, children, wrapActions = false }: {
  image: ReactNode; caption: string; children?: ReactNode; wrapActions?: boolean;
}) {
  return <div className="overflow-hidden rounded-xl border border-brand-700/40 bg-white dark:bg-[#1d2b3b]">
    <div className="relative aspect-[5/3] bg-blush">
      {image}
      <span className="absolute left-2 top-2 rounded bg-white/90 px-2 py-1 text-[11px] text-[#19273b]">{caption}</span>
    </div>
    {children && <div className={`flex justify-between gap-2 px-2 py-2${wrapActions ? ' flex-wrap' : ''}`}>{children}</div>}
  </div>;
}
