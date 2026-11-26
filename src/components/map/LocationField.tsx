import { useEffect, useRef, type ReactNode } from 'react';
import { CheckCircle2, MapPin } from 'lucide-react';
import type { useDishPickup } from '../../hooks/useDishPickup';
import { FieldError } from '../ui/FieldError';
import { DishLocationPicker } from './DishLocationPicker';
import { LocationSuggestions } from './LocationControls';

export function LocationField({ pickup, id, label, inputClassName, error, onChange, clearable, aside, description }: {
  pickup: ReturnType<typeof useDishPickup>; id: string; label: string; inputClassName: string;
  error?: string; onChange: () => void; clearable?: boolean; aside?: ReactNode; description?: string;
}) {
  const { confirmedPoint, open, pendingPoint, needsAddress, validationAttempt } = pickup;
  const addressInput = useRef<HTMLInputElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const confirmationHint = useRef<HTMLParagraphElement>(null);
  const handledAttempt = useRef(0);
  const message = error && !confirmedPoint ? pickup.confirmationError : error;
  useEffect(() => {
    if (!error || !open || validationAttempt === handledAttempt.current) return;
    handledAttempt.current = validationAttempt;
    const action = pendingPoint ? confirmButton.current : null;
    const target = action && !action.disabled ? action
      : pendingPoint && !needsAddress ? confirmationHint.current : addressInput.current;
    target?.focus({ preventScroll: true });
    const reduceMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    target?.scrollIntoView({ behavior: reduceMotion ? 'auto' : 'smooth', block: 'center' });
  }, [error, open, pendingPoint, needsAddress, validationAttempt]);
  const cancel = () => { pickup.cancel(); onChange(); };
  return <div className={`grid gap-4 ${aside ? 'sm:grid-cols-2' : ''}`}>
    <div className="min-w-0">
      <label htmlFor={id} className="mb-2 block text-sm font-bold">{label}</label>
      <input ref={addressInput} id={id} className={inputClassName} value={pickup.addressText}
        aria-invalid={Boolean(error)}
        aria-controls={pickup.open ? `${id}-results` : undefined}
        aria-describedby={[error && `${id}-error`, pickup.needsAddress && `${id}-hint`].filter(Boolean).join(' ') || undefined}
        onChange={event => { pickup.editAddress(event.target.value); onChange(); }}
        onKeyDown={event => {
          if (!pickup.open) return;
          if (event.key === 'Enter' || event.key === 'Escape') event.preventDefault();
          if (event.key === 'Escape') cancel();
        }}
        placeholder="Місто, вулиця, будинок"/>
      <FieldError id={id} message={message}/>
      {pickup.open && <LocationSuggestions selection={pickup.selection} id={`${id}-results`}/>}
      {pickup.needsAddress && <p id={`${id}-hint`} className="mt-1 text-xs text-slate-600 dark:text-slate-300">
        Адресу автоматично не визначено. Введіть відому вам адресу в цьому полі й перевірте маркер.
      </p>}
    </div>
    <div className={`space-y-2 rounded-xl border border-brand-700/30 p-3 ${aside ? 'sm:col-span-2' : ''}`}>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2 text-sm" role="status">
          {confirmedPoint ? <CheckCircle2 size={18} className="shrink-0 text-green-600" aria-hidden="true"/>
            : <MapPin size={18} className="shrink-0 text-orange-500" aria-hidden="true"/>}
          <span className={confirmedPoint ? 'text-brand-700 dark:text-brand-400' : 'text-slate-600 dark:text-slate-200'}>
            {confirmedPoint ? `Місцезнаходження підтверджено (${confirmedPoint.latitude.toFixed(5)}, ${confirmedPoint.longitude.toFixed(5)})`
              : pickup.needsConfirmation ? 'Потрібно підтвердити місцезнаходження' : 'Місцезнаходження не визначено'}
          </span>
        </div>
        <div className="flex flex-wrap gap-2">
          <button type="button" onClick={pickup.open ? cancel : pickup.openPicker} aria-expanded={pickup.open}
            className="rounded-lg border border-brand-700 px-3 py-2 text-sm font-semibold text-brand-700 dark:text-brand-400">
            {pickup.open ? 'Закрити мапу' : confirmedPoint ? 'Змінити точку на мапі' : 'Підтвердити адресу на мапі'}
          </button>
          {clearable && (pickup.addressText || pickup.confirmedPoint) && <button type="button"
            onClick={() => { pickup.clear(); onChange(); }}
            className="rounded-lg border border-brand-700/40 px-3 py-2 text-sm font-semibold text-brand-700 dark:text-brand-400">
            Очистити місцезнаходження
          </button>}
        </div>
      </div>
      {(pickup.offeredPoint || description) && <p className="page-subtitle text-xs">
        {pickup.offeredPoint ? 'Запропоновано адресу з профілю. Перевірте й підтвердьте точку для цього оголошення.' : description}
      </p>}
      {pickup.open && <DishLocationPicker pickup={pickup} confirmButtonRef={confirmButton} confirmationHintRef={confirmationHint}
        onCancel={cancel} onConfirm={() => { pickup.confirm(); onChange(); }}/>}
    </div>
    {aside && <div className="min-w-0 sm:col-start-2 sm:row-start-1">{aside}</div>}
  </div>;
}
