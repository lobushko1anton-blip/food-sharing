import { useState, type FormEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ArrowLeft, Camera } from 'lucide-react';
import type { Dish, DishInput } from '../../types/dish';
import type { ProfileLocation } from '../../types/user';
import { LocationField } from '../map/LocationField';
import { DishPublicCode } from './DishPublicCode';
import { useDishPickup } from '../../hooks/useDishPickup';

const CATEGORIES = ['Перші страви', 'Основні страви', 'Салати', 'Випічка', 'Десерти', 'Напої', 'Інше'];

type FieldName = keyof Pick<DishInput, 'title' | 'description' | 'category' | 'ingredients' | 'portionsAvailable' | 'price' | 'location' | 'expiresAt'> | 'imageUrls';
export type FieldErrors = Partial<Record<FieldName, string>>;

const toLocalDateTimeInput = (iso: string): string => {
  if (!iso) return '';
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth()+1)}-${pad(date.getDate())}T${pad(date.getHours())}:${pad(date.getMinutes())}`;
};

function FieldError({ children, id }: { children?: string; id: string }) {
  return children ? <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs text-[#d42323] dark:text-[#ff9292]">{children}</p> : null;
}

const inputClasses = (invalid?: string) => `w-full min-w-0 rounded-xl border bg-white px-3.5 py-3 text-sm text-[#19273b] placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-brand-500 dark:bg-[#1d2b3b] dark:text-white dark:placeholder:text-slate-400 ${invalid ? 'border-2 border-[#d42323] focus:ring-red-500' : 'border-brand-700/70 dark:border-brand-500/70'}`;

type SaveMode = 'draft' | 'pending';
type EditorProps = {
  existingDish?: Dish;
  rejectionReason?: string | null;
  suggestedLocation?: ProfileLocation | null;
  photos?: string[];
  photoCount: number;
  photoPreview?: ReactNode;
  renderPhotos: (error: string | undefined, onErrorChange: (error?: string) => void, saving: boolean, inputClass: string) => ReactNode;
  prepareSave: (input: DishInput, mode: SaveMode) => { errors?: FieldErrors; message?: string };
  onSave: (input: DishInput, mode: SaveMode) => Promise<string | void>;
  photoBusy?: boolean;
  notice?: ReactNode;
  readOnly?: boolean;
};

export function DishEditForm({
  existingDish, rejectionReason, suggestedLocation, photos = [], photoCount, photoPreview,
  renderPhotos, prepareSave, onSave, photoBusy, notice, readOnly,
}: EditorProps) {
  const isEdit = Boolean(existingDish);
  const categories = existingDish?.category && !CATEGORIES.includes(existingDish.category) ? [...CATEGORIES, existingDish.category] : CATEGORIES;
  const [title, setTitle] = useState(existingDish?.title ?? '');
  const [description, setDescription] = useState(existingDish?.description ?? '');
  const [category, setCategory] = useState(existingDish?.category ?? '');
  const [ingredientsText, setIngredientsText] = useState(existingDish?.ingredients.join(', ') ?? '');
  const [allergensText, setAllergensText] = useState(existingDish?.allergens.join(', ') ?? '');
  const [portionsAvailable, setPortionsAvailable] = useState(existingDish?.portionsAvailable ? String(existingDish.portionsAvailable) : '');
  const [isFree, setIsFree] = useState(existingDish?.isFree ?? false);
  const [price, setPrice] = useState(existingDish?.price ? String(existingDish.price) : '');
  const pickup = useDishPickup(existingDish, isEdit ? null : suggestedLocation);
  const [expiresAt, setExpiresAt] = useState(toLocalDateTimeInput(existingDish?.expiresAt ?? ''));
  const [errors, setErrors] = useState<FieldErrors>({});
  const [generalError, setGeneralError] = useState('');
  const [saving, setSaving] = useState(false);

  const clearField = (field: FieldName) => {
    setErrors(current => { if (!current[field]) return current; const next = { ...current }; delete next[field]; return next; });
    setGeneralError('');
  };

  const changePhotoError = (message?: string) => {
    if (message) setErrors(current => ({ ...current, imageUrls: message }));
    else clearField('imageUrls');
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

  const save = async (mode: SaveMode) => {
    if (saving || photoBusy || readOnly) return;
    const input = payload();
    const validationInput = pickup.offeredPoint ? { ...input, location: pickup.addressText } : input;
    const validation = prepareSave(mode === 'pending' ? validationInput : input, mode);
    const fieldErrors = validation.errors ?? {};
    setErrors(fieldErrors);
    setGeneralError(validation.message ?? '');
    const first = Object.keys(fieldErrors)[0];
    if (first) {
      if (fieldErrors.location) pickup.requestConfirmation();
      else {
        const element = document.getElementById(first);
        element?.focus();
        element?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
    if (first || validation.message) return;
    setSaving(true);
    try {
      const issue = await onSave(input, mode);
      if (issue) setGeneralError(issue);
    } catch {
      setGeneralError('Не вдалося зберегти оголошення. Спробуйте ще раз.');
    } finally {
      setSaving(false);
    }
  };

  const isInvalid = (field: FieldName) => Boolean(errors[field]);
  const fieldProps = (field: FieldName) => ({ id: field, 'aria-invalid': isInvalid(field), 'aria-describedby': isInvalid(field) ? `${field}-error` : undefined });

  return <section className="mx-auto max-w-[1380px] px-3 py-5 sm:px-6 lg:px-8 lg:py-8">
    <div className="mb-5 flex flex-wrap items-center justify-between gap-3">
      <div><h1 className="text-2xl sm:text-[32px] font-semibold">{isEdit ? readOnly ? 'Деталі оголошення' : 'Редагувати страву' : 'Додати страву'}</h1>
        <DishPublicCode code={existingDish?.publicCode} className="mt-1"/>
        <p className="page-subtitle mt-1 text-xs">Заповніть інформацію, щоб покупці могли знайти та забронювати ваші порції.</p></div>
      <Link to="/my-dishes" className="inline-flex items-center gap-1 text-sm text-brand-700 dark:text-brand-400"><ArrowLeft size={16}/>Назад до «Мої страви»</Link>
    </div>
    {rejectionReason && <div className="mb-4 rounded-xl border border-red-500 p-3 text-sm text-[#d42323]" role="alert"><b>Оголошення відхилено:</b> {rejectionReason}</div>}

    {notice}
    <form noValidate onSubmit={(e: FormEvent) => { e.preventDefault(); save('pending'); }} className="grid gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(280px,0.8fr)] lg:items-start">
      <fieldset disabled={saving || readOnly} className="min-w-0 space-y-5 rounded-2xl border border-brand-700/70 bg-blush p-4 sm:p-6 dark:bg-[#273642]">
        <h2 className="text-xl font-semibold">Основна інформація</h2>
        <div className="grid gap-4 sm:grid-cols-2">
          <div><label htmlFor="title" className="mb-2 block text-sm font-bold">Назва страви *</label><input {...fieldProps('title')} className={inputClasses(errors.title)} value={title} onChange={e => {setTitle(e.target.value); clearField('title');}} placeholder="Наприклад, борщ домашній"/><FieldError id="title">{errors.title}</FieldError></div>
          <div><label htmlFor="category" className="mb-2 block text-sm font-bold">Категорія *</label><select {...fieldProps('category')} className={inputClasses(errors.category)} value={category} onChange={e => {setCategory(e.target.value); clearField('category');}}><option value="">Оберіть категорію</option>{categories.map(c => <option key={c}>{c}</option>)}</select><FieldError id="category">{errors.category}</FieldError></div>
        </div>
        <div><label htmlFor="description" className="mb-2 block text-sm font-bold">Короткий опис *</label><textarea {...fieldProps('description')} className={inputClasses(errors.description)} rows={3} value={description} onChange={e => {setDescription(e.target.value); clearField('description');}} placeholder="Розкажіть про страву, приготування та особливості..."/><FieldError id="description">{errors.description}</FieldError></div>

        {renderPhotos(errors.imageUrls, changePhotoError, saving, inputClasses())}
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
        {!readOnly && <p className="page-subtitle text-xs">Для чернетки достатньо одного заповненого поля. Для модерації потрібні всі обов’язкові дані.</p>}
        {generalError && <p role="alert" aria-live="assertive" className="rounded-xl border border-[#d42323] bg-red-50 p-3 text-sm text-[#b91c1c] dark:bg-red-950/40 dark:text-red-200">{generalError}</p>}
        {!readOnly && <div className="flex flex-wrap justify-end gap-3">
          <button type="button" onClick={() => save('draft')} disabled={photoBusy || saving} className="rounded-xl border border-brand-700 px-4 py-3 text-sm font-semibold text-brand-700 dark:text-brand-400">Зберегти чернетку</button>
          <button type="submit" disabled={photoBusy || saving} className="btn-brand text-sm">Надіслати на модерацію</button>
        </div>}
      </fieldset>
      <aside className="min-w-0 space-y-4 rounded-2xl border border-brand-700/70 bg-blush p-4 dark:bg-[#273642] lg:sticky lg:top-24">
        <div><h2 className="text-xl font-semibold">Попередній перегляд</h2><p className="page-subtitle mt-1 text-xs">Так покупці побачать вашу страву</p></div>
        <div className="rounded-xl border border-brand-700/70 bg-white p-3 dark:bg-[#1e2c39]">
          <div className="aspect-[5/3] overflow-hidden rounded-lg bg-blush dark:bg-slate-700">
            {photoPreview ?? (photos.length ? <img src={photos[0]} alt="Головне фото страви" className="h-full w-full object-cover"/>
              : <div className="flex h-full flex-col items-center justify-center gap-2 text-sm text-brand-700 dark:text-brand-400"><Camera/><span>Фото страви</span></div>)}
          </div>
          <h3 className="mt-3 font-semibold break-words">{title || 'Назва страви'}</h3>
          <div className="mt-1 flex flex-wrap justify-between gap-2 text-sm">
            <span className="font-bold">{isFree ? 'Безкоштовно' : price ? `${price} грн за порцію` : 'Ціна не вказана'}</span>
            <span className="page-subtitle">{portionsAvailable || '—'} порцій</span>
          </div>
          {photoCount > 1 && <p className="mt-2 page-subtitle text-xs">Фотографій: {photoCount}</p>}
          <p className="mt-2 page-subtitle text-xs">Алергени: {allergensText.trim() || 'уточнюйте склад'}</p>
        </div>
        <div className="rounded-xl bg-white p-3 text-sm text-[#19273b] dark:bg-[#1e2c39] dark:text-white">
          <h3 className="font-bold">Індикатор свіжості</h3>
          <p className="mt-1 page-subtitle text-xs">Після публікації час до завершення придатності оновлюватиметься автоматично.</p>
        </div>
      </aside>
    </form>
  </section>;
}
