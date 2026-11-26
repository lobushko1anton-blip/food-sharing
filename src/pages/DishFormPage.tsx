import { useMemo, useState, type ChangeEvent, type DragEvent, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Camera, ImagePlus, Trash2, Star } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { DISHES_STORAGE_KEY, dishService, getDishImages, getDishInputErrors, hasDraftContent } from '../services/dishService';
import { moderationService } from '../services/moderationService';
import type { DishInput } from '../types/dish';
import { LocationField } from '../components/map/LocationField';
import { DishPublicCode } from '../components/dishes/DishPublicCode';
import { useDishPickup } from '../hooks/useDishPickup';
import { isProfileLocation } from '../utils/profile';

const CATEGORIES = ['Перші страви', 'Основні страви', 'Салати', 'Випічка', 'Десерти', 'Напої', 'Інше'];
const MAX_PHOTOS = 5;
const MAX_FILE_BYTES = 1_000_000;

type FieldName = keyof Pick<DishInput, 'title' | 'description' | 'category' | 'ingredients' | 'portionsAvailable' | 'price' | 'location' | 'expiresAt'> | 'imageUrls';
type FieldErrors = Partial<Record<FieldName, string>>;

const toLocalDateTimeInput = (iso: string): string => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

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

function FieldError({ children, id }: { children?: string; id: string }) {
  return children ? <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs text-[#d42323] dark:text-[#ff9292]">{children}</p> : null;
}

const inputClasses = (invalid?: string) => `w-full min-w-0 rounded-xl border bg-white px-3.5 py-3 text-sm text-[#19273b] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500 dark:bg-[#1d2b3b] dark:text-white dark:placeholder:text-slate-400 ${invalid ? 'border-2 border-[#d42323] focus:ring-red-500' : 'border-brand-700/70 dark:border-brand-500/70'}`;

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

  const [title, setTitle] = useState(existingDish?.title ?? '');
  const [description, setDescription] = useState(existingDish?.description ?? '');
  const [category, setCategory] = useState(existingDish?.category ?? '');
  const [ingredientsText, setIngredientsText] = useState(existingDish?.ingredients.join(', ') ?? '');
  const [allergensText, setAllergensText] = useState(existingDish?.allergens.join(', ') ?? '');
  const [portionsAvailable, setPortionsAvailable] = useState(existingDish?.portionsAvailable ? String(existingDish.portionsAvailable) : '');
  const [isFree, setIsFree] = useState(existingDish?.isFree ?? false);
  const [price, setPrice] = useState(existingDish?.price ? String(existingDish.price) : '');
  const offeredLocation = !isEdit && isProfileLocation(user?.profileLocation) ? user.profileLocation : null;
  const pickup = useDishPickup(existingDish, offeredLocation);
  const [expiresAt, setExpiresAt] = useState(toLocalDateTimeInput(existingDish?.expiresAt ?? ''));
  const [photos, setPhotos] = useState<string[]>(() => existingDish ? getDishImages(existingDish) : []);
  const [photoLink, setPhotoLink] = useState('');
  const [errors, setErrors] = useState<FieldErrors>({});
  const [generalError, setGeneralError] = useState('');
  const [busy, setBusy] = useState(false);
  const [saving, setSaving] = useState(false);
  const [isDragging, setIsDragging] = useState(false);

  if (!user) return null;
  if (isEdit && (!existingDish || existingDish.ownerId !== user.id)) {
    return <section className="mx-auto max-w-xl p-8 text-center"><h1 className="text-xl font-bold">Оголошення не знайдено або недоступне для редагування</h1><Link to="/my-dishes" className="mt-4 inline-block text-brand-700 underline">До моїх страв</Link></section>;
  }

  const clearField = (field: FieldName) => {
    setErrors(current => { if (!current[field]) return current; const next = { ...current }; delete next[field]; return next; });
    setGeneralError('');
  };

  const payload = (): DishInput => ({
    title, description, category,
    ingredients: ingredientsText.split(',').map(s => s.trim()).filter(Boolean),
    allergens: allergensText.split(',').map(s => s.trim()).filter(Boolean),
    portionsAvailable: portionsAvailable.trim() ? Number(portionsAvailable) : 0,
    price: isFree ? 0 : (price.trim() ? Number(price) : 0), isFree,
    ...pickup.payload,
    imageUrl: photos[0] ?? '', imageUrls: photos,
    expiresAt: expiresAt && Number.isFinite(new Date(expiresAt).getTime()) ? new Date(expiresAt).toISOString() : '',
  });

  const save = async (status: 'draft' | 'pending') => {
    if (saving) return;
    const input = payload();
    setGeneralError('');
    if (status === 'pending') {
      const fieldErrors = getDishInputErrors(pickup.offeredPoint ? { ...input, location: pickup.addressText } : input) as FieldErrors;
      setErrors(fieldErrors);
      const first = Object.keys(fieldErrors)[0];
      if (first) {
        setGeneralError('Перевірте обов’язкові поля, позначені червоним. Після виправлення можна надіслати страву на модерацію.');
        if (fieldErrors.location) {
          pickup.requestConfirmation();
        } else {
          const element = document.getElementById(first);
          element?.focus();
          element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        }
        return;
      }
    } else {
      setErrors({});
      if (!hasDraftContent(input)) { setGeneralError('Заповніть хоча б одне поле, щоб зберегти чернетку.'); return; }
    }
    const persist = () => isEdit && id
      ? dishService.updateDish(user, id, input, status)
      : dishService.createDish(user, input, status);
    setSaving(true);
    try {
      const result = navigator.locks ? await navigator.locks.request(DISHES_STORAGE_KEY, persist) : persist();
      if (!result.ok) { setGeneralError(result.error ?? 'Не вдалося зберегти оголошення.'); return; }
      navigate('/my-dishes');
    } catch {
      setGeneralError('Не вдалося зберегти оголошення. Спробуйте ще раз.');
    } finally {
      setSaving(false);
    }
  };

  const processFiles = async (files: File[]) => {
    if (!files.length || busy) return;
    if (files.length + photos.length > MAX_PHOTOS) {
      setErrors(current => ({ ...current, imageUrls: 'Можна додати не більше 5 фотографій.' })); return;
    }
    if (files.some(file => !['image/png', 'image/jpeg', 'image/webp'].includes(file.type) || file.size > MAX_FILE_BYTES)) {
      setErrors(current => ({ ...current, imageUrls: 'Оберіть JPG, PNG або WebP розміром до 1 МБ кожен.' })); return;
    }
    setBusy(true);
    try {
      const data = await Promise.all(files.map(readPhoto));
      setPhotos(current => [...current, ...data].slice(0, MAX_PHOTOS));
      clearField('imageUrls');
    } catch {
      setErrors(current => ({ ...current, imageUrls: 'Не вдалося прочитати фотографії.' }));
    } finally { setBusy(false); }
  };

  const addFiles = (event: ChangeEvent<HTMLInputElement>) => {
    const files = Array.from(event.target.files ?? []);
    event.target.value = ''; // дозволяє повторно вибрати той самий файл
    void processFiles(files);
  };
  const onPhotoDrop = (event: DragEvent<HTMLLabelElement>) => {
    event.preventDefault();
    event.stopPropagation();
    setIsDragging(false);
    if (photos.length >= MAX_PHOTOS || busy) return;
    void processFiles(Array.from(event.dataTransfer.files));
  };

  const addLink = () => {
    if (photos.length >= MAX_PHOTOS) { setErrors(current => ({ ...current, imageUrls: 'Можна додати не більше 5 фотографій.' })); return; }
    try {
      const url = new URL(photoLink.trim());
      if (!['http:', 'https:'].includes(url.protocol)) throw Error('protocol');
      setPhotos(current => [...current, photoLink.trim()]);
      setPhotoLink('');
      clearField('imageUrls');
    } catch { setErrors(current => ({ ...current, imageUrls: 'Вкажіть коректне посилання http:// або https://.' })); }
  };

  const removePhoto = (index: number) => setPhotos(current => current.filter((_, i) => i !== index));
  const setCover = (index: number) => setPhotos(current => [current[index], ...current.filter((_, i) => i !== index)]);
  const isInvalid = (field: FieldName) => Boolean(errors[field]);
  const fieldProps = (field: FieldName) => ({ id: field, 'aria-invalid': isInvalid(field), 'aria-describedby': isInvalid(field) ? `${field}-error` : undefined });

  return <section className="mx-auto max-w-[1380px] px-3 py-5 sm:px-6 lg:px-8 lg:py-8">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl sm:text-[32px] font-semibold">{isEdit ? 'Редагувати страву' : 'Додати страву'}</h1>
        <DishPublicCode code={existingDish?.publicCode} className="mt-1"/>
        <p className="page-subtitle mt-1 text-xs">Заповніть інформацію, щоб покупці могли знайти та забронювати ваші порції.</p></div>
      <Link to="/my-dishes" className="inline-flex items-center gap-1 text-sm text-brand-700 dark:text-brand-400"><ArrowLeft size={16}/>Назад до «Мої страви»</Link>
    </div>
    {latestRejection?.decision === 'rejected' && latestRejection.reason && <div className="mb-4 rounded-xl border border-red-500 p-3 text-sm text-[#d42323]" role="alert"><b>Оголошення відхилено:</b> {latestRejection.reason}</div>}

    <form noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); save('pending'); }} className="grid gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(280px,0.8fr)] lg:items-start">
      <div className="min-w-0 space-y-5 rounded-2xl border border-brand-700/70 bg-blush p-4 sm:p-6 dark:bg-[#273642]">
        <h2 className="text-xl font-semibold">Основна інформація</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><label htmlFor="title" className="mb-2 block text-sm font-bold">Назва страви *</label><input {...fieldProps('title')} className={inputClasses(errors.title)} value={title} onChange={e => {setTitle(e.target.value); clearField('title');}} placeholder="Наприклад, борщ домашній"/><FieldError id="title">{errors.title}</FieldError></div>
          <div><label htmlFor="category" className="mb-2 block text-sm font-bold">Категорія *</label><select {...fieldProps('category')} className={inputClasses(errors.category)} value={category} onChange={e => {setCategory(e.target.value); clearField('category');}}><option value="">Оберіть категорію</option>{CATEGORIES.map(c => <option key={c}>{c}</option>)}</select><FieldError id="category">{errors.category}</FieldError></div>
        </div>
        <div><label htmlFor="description" className="mb-2 block text-sm font-bold">Короткий опис *</label><textarea {...fieldProps('description')} className={inputClasses(errors.description)} rows={3} value={description} onChange={e => {setDescription(e.target.value); clearField('description');}} placeholder="Розкажіть про страву, приготування та особливості..."/><FieldError id="description">{errors.description}</FieldError></div>

        <div className="space-y-3"><div className="flex items-center justify-between gap-2"><h3 className="text-lg font-semibold">Фотографії страви</h3><span className="page-subtitle text-xs">{photos.length} / {MAX_PHOTOS}</span></div>
          <label htmlFor="imageUrls" onDragEnter={event => {event.preventDefault(); if (!busy) setIsDragging(true);}} onDragOver={event => {event.preventDefault();event.dataTransfer.dropEffect = photos.length >= MAX_PHOTOS ? 'none' : 'copy';}} onDragLeave={event => {event.preventDefault(); if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setIsDragging(false);}} onDrop={onPhotoDrop} className={`flex min-h-[126px] cursor-pointer flex-col items-center justify-center gap-2 rounded-xl border border-dashed p-4 text-center transition-colors ${isDragging ? 'border-brand-600 bg-brand-50 ring-2 ring-brand-500 dark:bg-brand-700/25' : 'hover:bg-white/50 dark:hover:bg-slate-700'} ${errors.imageUrls ? 'border-2 border-[#d42323]' : 'border-brand-700/70'}`}>
            <ImagePlus size={25} className="text-brand-700 dark:text-brand-400"/><span className="text-sm font-semibold">{busy ? 'Завантаження...' : isDragging ? 'Відпустіть фото, щоб додати' : 'Додайте фото готової страви'}</span><span className="page-subtitle text-xs">Натисніть або перетягніть файли сюди · JPG, PNG, WebP · до 5 фото по 1 МБ</span>
            <input id="imageUrls" aria-invalid={isInvalid('imageUrls')} aria-describedby={isInvalid('imageUrls') ? 'imageUrls-error' : undefined} type="file" multiple accept="image/jpeg,image/png,image/webp" disabled={photos.length >= MAX_PHOTOS || busy} onChange={addFiles} className="sr-only"/>
          </label><FieldError id="imageUrls">{errors.imageUrls}</FieldError>
          <div className="flex flex-col gap-2 sm:flex-row"><input className={inputClasses()} type="url" aria-label="Посилання на фотографію" value={photoLink} onChange={e => setPhotoLink(e.target.value)} placeholder="https://… (необов’язково)"/><button type="button" onClick={addLink} disabled={!photoLink.trim() || photos.length >= MAX_PHOTOS} className="shrink-0 rounded-xl border border-brand-700 px-4 py-2 text-sm font-semibold text-brand-700 disabled:opacity-40 dark:text-brand-400">Додати за посиланням</button></div>
          <p className="page-subtitle text-xs">Головне фото буде показано в каталозі. Файли автоматично стискаються для збереження у браузері; поле посилання не замінює вже додані фото.</p>
          {photos.length > 0 && <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">{photos.map((url, index) => <div key={`${index}-${url.slice(0,50)}`} className="overflow-hidden rounded-xl border border-brand-700/40 bg-white dark:bg-[#1d2b3b]"><div className="relative aspect-[5/3] bg-blush"><img src={url} alt={`Фотографія ${index + 1}`} className="h-full w-full object-cover"/><span className="absolute left-2 top-2 rounded bg-white/90 px-2 py-1 text-[11px] text-[#19273b]">{index === 0 ? 'Головне фото' : `Фото ${index+1}`}</span></div><div className="flex justify-between gap-2 px-2 py-2"><button type="button" disabled={index === 0} onClick={() => setCover(index)} className="flex items-center gap-1 text-xs text-brand-700 disabled:opacity-40 dark:text-brand-400"><Star size={12}/>Головне</button><button type="button" onClick={() => removePhoto(index)} className="flex items-center gap-1 text-xs text-[#d42323] dark:text-red-300"><Trash2 size={12}/>Прибрати</button></div></div>)}</div>}
        </div>
        <h2 className="text-lg font-semibold">Склад та безпека</h2>
        <div><label htmlFor="ingredients" className="mb-2 block text-sm font-bold">Інгредієнти *</label><input {...fieldProps('ingredients')} className={inputClasses(errors.ingredients)} value={ingredientsText} onChange={e => {setIngredientsText(e.target.value); clearField('ingredients');}} placeholder="Буряк, картопля, морква, м’ясо..."/><FieldError id="ingredients">{errors.ingredients}</FieldError></div>
        <div><label htmlFor="allergens" className="mb-2 block text-sm font-bold">Алергени</label><input id="allergens" className={inputClasses()} value={allergensText} onChange={e => setAllergensText(e.target.value)} placeholder="Наприклад, глютен, молоко..."/></div>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><label htmlFor="portionsAvailable" className="mb-2 block text-sm font-bold">Кількість порцій *</label><input {...fieldProps('portionsAvailable')} className={inputClasses(errors.portionsAvailable)} type="number" min={1} step={1} value={portionsAvailable} onChange={e => {setPortionsAvailable(e.target.value); clearField('portionsAvailable');}} placeholder="Кількість"/><FieldError id="portionsAvailable">{errors.portionsAvailable}</FieldError></div>
          <div><label htmlFor="price" className="mb-2 block text-sm font-bold">Ціна за порцію (₴)</label><input {...fieldProps('price')} className={inputClasses(errors.price)} type="number" min={0} step="0.01" disabled={isFree} value={isFree ? '0' : price} onChange={e => {setPrice(e.target.value); clearField('price');}} placeholder="0"/><FieldError id="price">{errors.price}</FieldError></div>
        </div>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={isFree} onChange={e => {setIsFree(e.target.checked); clearField('price');}}/>Віддати безкоштовно</label>
        <LocationField pickup={pickup} id="location" label="Адреса отримання *" inputClassName={inputClasses(errors.location)}
          error={errors.location} onChange={() => clearField('location')} description="Для надсилання на модерацію підтвердьте місцезнаходження."
          aside={<>
            <label htmlFor="expiresAt" className="mb-2 block text-sm font-bold">Придатна до (дата і час) *</label>
            <input {...fieldProps('expiresAt')} type="datetime-local" className={inputClasses(errors.expiresAt)} value={expiresAt}
              onChange={e => { setExpiresAt(e.target.value); clearField('expiresAt'); }}/>
            <FieldError id="expiresAt">{errors.expiresAt}</FieldError>
          </>}/>
        <p className="page-subtitle text-xs">Для чернетки достатньо одного заповненого поля. Для модерації потрібні всі обов’язкові дані.</p>
        {generalError && <p role="alert" aria-live="assertive" className="rounded-xl border border-[#d42323] bg-red-50 p-3 text-sm text-[#b91c1c] dark:bg-red-950/40 dark:text-red-200">{generalError}</p>}
        <div className="flex flex-wrap justify-end gap-3"><button type="button" onClick={() => save('draft')} disabled={busy || saving} className="rounded-xl border border-brand-700 px-4 py-3 text-sm font-semibold text-brand-700 dark:text-brand-400">Зберегти чернетку</button><button type="submit" disabled={busy || saving} className="btn-brand text-sm">Надіслати на модерацію</button></div>
      </div>
      <aside className="min-w-0 space-y-4 rounded-2xl border border-brand-700/70 bg-blush p-4 dark:bg-[#273642] lg:sticky lg:top-24"><div><h2 className="text-xl font-semibold">Попередній перегляд</h2><p className="page-subtitle mt-1 text-xs">Так покупці побачать вашу страву</p></div><div className="rounded-xl border border-brand-700/70 bg-white p-3 dark:bg-[#1e2c39]"><div className="aspect-[5/3] overflow-hidden rounded-lg bg-blush dark:bg-slate-700">{photos.length ? <img src={photos[0]} alt="Головне фото страви" className="h-full w-full object-cover"/> : <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-brand-700 dark:text-brand-400"><Camera/><span>Фото страви</span></div>}</div><h3 className="mt-3 font-semibold break-words">{title || 'Назва страви'}</h3><div className="mt-1 flex flex-wrap justify-between gap-2 text-sm"><span className="font-bold">{isFree ? 'Безкоштовно' : price ? `${price} грн за порцію` : 'Ціна не вказана'}</span><span className="page-subtitle">{portionsAvailable || '—'} порцій</span></div>{photos.length > 1 && <p className="mt-2 page-subtitle text-xs">Фотографій: {photos.length}</p>}<p className="mt-2 page-subtitle text-xs">Алергени: {allergensText.trim() || 'уточнюйте склад'}</p></div><div className="rounded-xl bg-white p-3 text-sm text-[#19273b] dark:bg-[#1e2c39] dark:text-white"><h3 className="font-bold">Індикатор свіжості</h3><p className="mt-1 page-subtitle text-xs">Після публікації час до завершення придатності оновлюватиметься автоматично.</p></div></aside>
    </form>
  </section>;
}
