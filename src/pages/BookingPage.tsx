import type { FC, FormEvent } from 'react';
import { useRef, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { ArrowLeft, Minus, Plus, Lock, AlertCircle, CheckCircle2, MapPin } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { dishService } from '../services/dishService';
import { bookingService } from '../services/bookingService';
import { useNow } from '../hooks/useNow';
import { formatDishAddress } from '../utils/address';
import { formatLocalPickup, validatePickup } from '../utils/pickupValidation';
import { FieldError, invalidFieldClass } from '../components/ui/FieldError';
import type { BookingActionResult } from '../types/booking';
import type { Dish } from '../types/dish';
import type { User } from '../types/user';
import { getExpirationInfo } from '../utils/expiration';

const fieldErrorClass = 'mt-2 font-sans font-normal text-[#d42323]';

const defaultPickup = () => {
  const local = formatLocalPickup(new Date(Date.now() + 10 * 60_000));
  return { date: local.slice(0, 10), time: local.slice(11, 16) };
};

export const BookingPage: FC = () => {
  const { id } = useParams<{ id: string }>();
  const { user } = useAuth();
  const dish = id ? dishService.getById(id) : undefined;
  return <BookingForm dish={dish} user={user} save={user && dish
    ? (portions, pickupAt, comment) => bookingService.createBooking(user, dish.id, portions, { pickupAt, comment })
    : undefined} />;
};

type BookingFormResult = BookingActionResult & { retrySameRequest?: boolean; accountId?: string; bookedTitle?: string; ignore?: boolean };
type SaveBooking = (portions: number, pickupAt: string, comment: string) => BookingFormResult | Promise<BookingFormResult>;

export function BookingForm({ dish, user, save, cover, server = false }: {
  dish?: Dish; user: User | null; save?: SaveBooking; cover?: ReactNode; server?: boolean;
}) {
  const navigate = useNavigate();
  const location = useLocation();
  const now = useNow(30_000);
  const saving = useRef(false);
  const [pending, setPending] = useState(false);
  const [retrySameRequest, setRetrySameRequest] = useState(false);
  const locked = pending || retrySameRequest;
  const [portions, setPortions] = useState(1);
  const [error, setError] = useState('');
  const [pickup] = useState(defaultPickup);
  const [pickupDate, setPickupDate] = useState(pickup.date);
  const [pickupTime, setPickupTime] = useState(pickup.time);
  const [comment, setComment] = useState('');
  const [confirmedIngredients, setConfirmedIngredients] = useState(false);
  const [pickupTouched, setPickupTouched] = useState(false);
  const [submittedAt, setSubmittedAt] = useState<number | null>(null);
  const [servicePickupError, setServicePickupError] = useState('');
  const [serviceFieldError, setServiceFieldError] = useState<{ field: NonNullable<BookingActionResult['field']>; message: string }>();

  if (!dish) {
    return (
      <div className="text-center py-16 space-y-4">
        <h1 className="text-2xl font-bold">Страву не знайдено</h1>
        <p className="text-slate-500 dark:text-slate-400">
          Можливо, оголошення було видалено або посилання некоректне.
        </p>
        <Link to="/" className="inline-flex items-center gap-2 text-brand-700 dark:text-brand-400 font-medium hover:underline">
          <ArrowLeft className="w-4 h-4" />
          Повернутися до каталогу
        </Link>
      </div>
    );
  }

  if (!user) {
    return (
      <div className="max-w-lg mx-auto py-8">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-full bg-brand-50 dark:bg-brand-700/20 text-brand-700 dark:text-brand-400 mx-auto flex items-center justify-center">
            <Lock className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold text-slate-900 dark:text-white">
            Потрібна авторизація
          </h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Щоб забронювати страву <strong>«{dish.title}»</strong>, увійдіть в акаунт із роллю Покупця.
            Після входу ви автоматично повернетеся на цю сторінку.
          </p>
          <div className="flex flex-col sm:flex-row gap-3 pt-2 justify-center">
            <Link
              to="/login"
              state={{ from: location.pathname }}
              className="px-5 py-2.5 rounded-xl bg-brand-700 hover:bg-brand-600 text-white font-medium text-sm transition-colors"
            >
              Перейти до входу
            </Link>
            <Link
              to={`/dishes/${dish.id}`}
              className="px-5 py-2.5 rounded-xl border border-slate-300 dark:border-slate-700 text-sm font-medium hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              Назад до страви
            </Link>
          </div>
        </div>
      </div>
    );
  }

  if (user.role !== 'buyer') {
    return (
      <div className="max-w-lg mx-auto py-8">
        <div className="rounded-2xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 p-6 sm:p-8 text-center space-y-4 shadow-sm">
          <div className="w-12 h-12 rounded-full bg-blush dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 mx-auto flex items-center justify-center">
            <AlertCircle className="w-6 h-6" />
          </div>
          <h1 className="text-xl font-bold">Бронювання доступне лише Покупцям</h1>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            Ви увійшли як <strong>{user.name}</strong>. Щоб оформити бронювання, увійдіть під обліковим
            записом із роллю «Покупець».
          </p>
          <Link
            to={`/dishes/${dish.id}`}
            className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl bg-brand-700 hover:bg-brand-600 text-white font-medium text-sm transition-colors"
          >
            <ArrowLeft className="w-4 h-4" />
            Повернутися до страви
          </Link>
        </div>
      </div>
    );
  }

  const canBook = dish.status === 'published' && dish.portionsAvailable > 0 && !getExpirationInfo(dish.expiresAt, now).isExpired;
  const safePortions = Math.min(Math.max(portions, 1), Math.max(dish.portionsAvailable, 1));
  const totalPrice = dish.isFree ? 0 : dish.price * safePortions;
  const priceLabel = dish.isFree ? 'Безкоштовно' : `${server ? Number(totalPrice.toFixed(2)) : totalPrice} грн`;
  const pickupFields = { date: pickupDate, time: pickupTime, confirmed: confirmedIngredients };
  const { errors } = validatePickup(pickupFields, dish.expiresAt, Math.max(now, submittedAt ?? now));
  const showPickupErrors = !retrySameRequest && (pickupTouched || submittedAt !== null);
  const dateError = showPickupErrors ? errors.date : undefined;
  const timeError = showPickupErrors ? errors.time || (!dateError ? servicePickupError : undefined) : undefined;
  const confirmationError = submittedAt !== null ? errors.confirmed : undefined;
  const portionsError = serviceFieldError?.field === 'portions' ? serviceFieldError.message : undefined;
  const commentError = serviceFieldError?.field === 'comment' ? serviceFieldError.message : undefined;
  const clearServiceFieldError = (field: BookingActionResult['field']) => {
    setServiceFieldError(current => current?.field === field ? undefined : current);
  };
  const clearPickupServiceError = () => {
    setServicePickupError('');
    setError('');
  };

  const handleConfirm = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (!save || saving.current || (!canBook && !retrySameRequest)) return;
    const form = event.currentTarget;
    clearPickupServiceError();
    setServiceFieldError(undefined);
    const submitted = Date.now();
    setSubmittedAt(submitted);
    const { pickupAt, errors } = validatePickup(pickupFields, dish.expiresAt, submitted);
    if (!pickupAt && !retrySameRequest) {
      const selector = errors.date ? '#pickup-date' : errors.time ? '#pickup-time' : '#confirm-ingredients';
      form.querySelector<HTMLInputElement>(selector)?.focus();
      return;
    }
    saving.current = true;
    let result: BookingFormResult;
    try {
      const operation = save(safePortions, pickupAt ?? '', comment);
      if (operation instanceof Promise) {
        setPending(true);
        result = await operation;
      } else result = operation;
    } finally {
      saving.current = false;
      setPending(false);
    }
    if (result.ignore) return;
    setRetrySameRequest(Boolean(result.retrySameRequest));
    if (result.ok) {
      navigate('/my-bookings', { state: { justBookedTitle: result.bookedTitle ?? dish.title, bookingMessageWarning: result.commentError, accountId: result.accountId } });
    } else if (result.pickupIssue) {
      setSubmittedAt(Date.now());
      setServicePickupError(result.error || 'Перевірте дату й час отримання.');
      form.querySelector<HTMLInputElement>('#pickup-time')?.focus();
    } else if (result.field && result.error) {
      setServiceFieldError({ field: result.field, message: result.error });
      const fieldId = result.field === 'portions' ? 'booking-portions' : 'seller-comment';
      form.querySelector<HTMLElement>(`#${fieldId}`)?.focus();
    } else setError(result.error || 'Не вдалося створити бронювання.');
  };

  const fieldClass = 'input-brand min-w-0 bg-white text-[#19273b] dark:bg-[#1d2b3b] dark:text-white';
  return (
    <section className="space-y-5">
      <Link to={`/dishes/${dish.id}`} className="inline-flex items-center gap-2 text-sm text-brand-700 dark:text-brand-400">
        <ArrowLeft size={16}/> До деталей страви
      </Link>
      <div><h1 className="text-2xl font-semibold sm:text-3xl">Бронювання страви</h1>
        <p className="page-subtitle mt-1">Оберіть кількість порцій і зручний час отримання.</p>
      </div>
      <form noValidate onSubmit={handleConfirm} className="grid items-start gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(280px,3.6fr)]">
        <fieldset disabled={locked} className="panel min-w-0 space-y-5 border !border-brand-700/40 p-5 sm:p-6">
          <h2 className="text-xl font-semibold">Дані бронювання</h2>
          <div className="space-y-2"><p id="booking-portions-label" className="text-sm font-bold">Кількість порцій</p>
            <div id="booking-portions" role="group" tabIndex={-1} aria-labelledby="booking-portions-label"
              aria-invalid={Boolean(portionsError)} aria-describedby={portionsError ? 'booking-portions-error' : undefined}
              className={`flex flex-wrap items-center gap-3 rounded-xl ${portionsError ? 'outline outline-2 outline-[#d42323]' : ''}`}>
              <button type="button" className="flex h-11 w-11 items-center justify-center rounded-xl border border-brand-700 bg-white text-brand-700 disabled:opacity-40 dark:bg-[#1d2b3b]" aria-label="Зменшити кількість порцій" disabled={!canBook || safePortions <= 1} onClick={()=>{setPortions(v=>Math.max(1,v-1));clearServiceFieldError('portions');}}><Minus size={16}/></button>
              <span className="min-w-6 text-center font-semibold">{canBook ? safePortions : 0}</span>
              <button type="button" className="flex h-11 w-11 items-center justify-center rounded-xl border border-brand-700 bg-white text-brand-700 disabled:opacity-40 dark:bg-[#1d2b3b]" aria-label="Збільшити кількість порцій" disabled={!canBook || safePortions >= dish.portionsAvailable} onClick={()=>{setPortions(v=>Math.min(dish.portionsAvailable,v+1));clearServiceFieldError('portions');}}><Plus size={16}/></button>
              <span className="page-subtitle text-xs">Доступно {dish.portionsAvailable} порцій</span>
            </div>
            <FieldError id="booking-portions" message={portionsError} className={fieldErrorClass}/>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <div>
              <label htmlFor="pickup-date" className="mb-2 block text-sm font-bold">Дата отримання</label>
              <input id="pickup-date" type="date" required value={pickupDate} min={formatLocalPickup(new Date(now)).slice(0, 10)}
                className={`block ${fieldClass} ${dateError ? invalidFieldClass : ''}`} aria-invalid={Boolean(dateError)}
                aria-describedby={dateError ? 'pickup-date-error' : undefined} onBlur={() => setPickupTouched(true)}
                onChange={event => { setPickupDate(event.target.value); clearPickupServiceError(); }}/>
              <FieldError id="pickup-date" message={dateError} className={fieldErrorClass}/>
            </div>
            <div>
              <label htmlFor="pickup-time" className="mb-2 block text-sm font-bold">Час отримання</label>
              <input id="pickup-time" type="time" required value={pickupTime} className={`block ${fieldClass} ${timeError ? invalidFieldClass : ''}`}
                aria-invalid={Boolean(timeError)} aria-describedby={timeError ? 'pickup-time-error' : undefined}
                onBlur={() => setPickupTouched(true)} onChange={event => { setPickupTime(event.target.value); clearPickupServiceError(); }}/>
              <FieldError id="pickup-time" message={timeError} className={fieldErrorClass}/>
            </div>
          </div>
          <div><label htmlFor="seller-comment" className="mb-2 block text-sm font-bold">Коментар продавцю</label>
            <textarea id="seller-comment" rows={3} maxLength={1000} className={`block ${fieldClass} h-auto resize-y py-3 ${commentError ? invalidFieldClass : ''}`}
              value={comment} aria-invalid={Boolean(commentError)} aria-describedby={commentError ? 'seller-comment-error' : 'seller-comment-hint'}
              onChange={event => { setComment(event.target.value); clearServiceFieldError('comment'); }} placeholder="Наприклад, зручний час зустрічі"/>
            <FieldError id="seller-comment" message={commentError} className={fieldErrorClass}/>
            {!commentError && <p id="seller-comment-hint" className="page-subtitle mt-1 text-xs">Коментар буде надіслано продавцю в діалог після оформлення бронювання.</p>}
          </div>
          <div>
            <label htmlFor="confirm-ingredients" className="flex items-start gap-2 text-sm text-brand-700 dark:text-brand-400">
              <input id="confirm-ingredients" type="checkbox" required checked={confirmedIngredients} aria-invalid={Boolean(confirmationError)}
                aria-describedby={confirmationError ? 'confirm-ingredients-error' : undefined}
                onChange={event => { setConfirmedIngredients(event.target.checked); setError(''); }}
                className={`mt-0.5 h-4 w-4 shrink-0 accent-brand-700 ${confirmationError ? 'outline outline-2 outline-[#d42323] outline-offset-1' : ''}`}/>
              Я перевірив склад страви, алергени та час отримання.
            </label>
            <FieldError id="confirm-ingredients" message={confirmationError} className={fieldErrorClass}/>
          </div>
          {!canBook && !retrySameRequest && !portionsError && <p role="alert" className="rounded-xl border border-red-500 p-3 text-sm text-red-600 dark:text-red-300">Ця пропозиція вже недоступна для бронювання.</p>}
          {error && <p role="alert" aria-live="assertive" className="rounded-xl border border-[#d42323] bg-red-50 p-3 text-sm text-[#b91c1c] dark:bg-red-950/40 dark:text-red-200">{error}</p>}
        </fieldset>
        <aside className="panel flex flex-col gap-4 border !border-brand-700/40 p-5 sm:p-6 lg:min-h-[420px]">
          <h2 className="text-xl font-semibold">Ваше бронювання</h2>
          <div className="flex items-start gap-3">
            {cover ?? <img src={dish.imageUrl} alt={dish.title} className="h-20 w-20 shrink-0 rounded-xl bg-white object-cover"/>}
            <div className="min-w-0"><h3 className="font-bold">{dish.title}</h3><p className="page-subtitle mt-1 text-sm">{dish.seller.name} — домашня кухня</p><p className="mt-1 text-sm">{safePortions} порц.</p></div>
          </div>
          <p className="page-subtitle flex items-start gap-2 text-sm"><MapPin size={16} className="shrink-0"/><span className="min-w-0 break-words">{formatDishAddress(dish)}</span></p>
          <div className="flex items-center justify-between gap-3 text-sm"><span>{safePortions} {safePortions === 1 ? 'порція' : 'порції'}</span><span className="font-semibold">{priceLabel}</span></div>
          <div className="flex items-center justify-between gap-3 border-t border-brand-700/20 pt-3 text-lg font-bold"><span>Разом</span><span>{priceLabel}</span></div>
          {!dish.isFree && <p className="w-fit rounded-lg bg-white px-2.5 py-2 text-xs text-brand-700 dark:bg-slate-800 dark:text-brand-400">Оплата при отриманні</p>}
          <div className="mt-auto space-y-2"><button disabled={pending || (!canBook && !retrySameRequest)} type="submit" className="btn-brand w-full disabled:cursor-not-allowed disabled:opacity-40"><CheckCircle2 size={18}/> {pending ? 'Зберігаємо…' : retrySameRequest ? 'Повторити бронювання' : 'Підтвердити бронювання'}</button><p className="page-subtitle text-xs">Надішліть запит продавцю для погодження отримання.</p></div>
        </aside>
      </form>
    </section>
  );
}
