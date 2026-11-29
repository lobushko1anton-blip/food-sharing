import { useRef, useState, type FormEvent } from 'react';
import { useAuth } from '../../context/AuthContext';
import { useDishPickup } from '../../hooks/useDishPickup';
import type { User } from '../../types/user';
import { formatAddress } from '../../utils/address';
import { getProfileErrors, isProfileLocation, MAX_BIO_LENGTH, profileName } from '../../utils/profile';
import { LocationField } from '../map/LocationField';
import { authFieldClass, FieldError } from '../ui/FieldError';

export function ProfileForm({ user, roleLabel, onSaved, onCancel }: {
  user: User; roleLabel: string; onSaved: () => void; onCancel: () => void;
}) {
  const auth = useAuth();
  const [name, setName] = useState(() => profileName(user));
  const [bio, setBio] = useState(user.bio ?? '');
  const [errors, setErrors] = useState<Partial<ReturnType<typeof getProfileErrors>>>({});
  const [saveError, setSaveError] = useState('');
  const [saving, setSaving] = useState(false);
  const submitting = useRef(false);
  const location = isProfileLocation(user.profileLocation) ? user.profileLocation : null;
  const pickup = useDishPickup(location ? {
    location: typeof location.address === 'string' ? location.address : formatAddress(location.address),
    pickupAddress: typeof location.address === 'object' ? location.address : undefined,
    latitude: location.latitude, longitude: location.longitude, source: location.source, accuracy: location.accuracy,
  } : undefined);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current) return;
    const input = { ...name, bio, profileLocation: pickup.confirmedLocation };
    const validation = getProfileErrors(input);
    if (pickup.needsConfirmation) validation.location = pickup.confirmationError;
    setErrors(validation);
    setSaveError('');
    if (validation.location) {
      pickup.requestConfirmation();
      return;
    }
    if (validation.firstName || validation.bio) {
      document.getElementById(validation.firstName ? 'profile-first-name' : 'profile-bio')?.focus();
      return;
    }
    if (auth.mode === 'local') {
      if (auth.updateProfile(input)) onSaved();
      else setSaveError('Не вдалося зберегти профіль у цьому браузері.');
      return;
    }

    submitting.current = true;
    setSaving(true);
    try {
      const result = await auth.updateProfile(input);
      if (result.status === 'saved') onSaved();
      else if (result.status === 'error') setSaveError(result.message);
    } finally {
      submitting.current = false;
      setSaving(false);
    }
  }

  return <form noValidate onSubmit={submit} aria-busy={saving || undefined}><fieldset disabled={saving} className="min-w-0 space-y-5">
    <div className="grid gap-4 sm:grid-cols-2">
      <div className="min-w-0">
        <label htmlFor="profile-first-name" className="text-sm font-bold">Ім’я <span aria-hidden="true">*</span></label>
        <input id="profile-first-name" type="text" autoComplete="given-name" required autoFocus
          className={authFieldClass(Boolean(errors.firstName))} value={name.firstName}
          aria-invalid={Boolean(errors.firstName)} aria-describedby={errors.firstName ? 'profile-first-name-error' : undefined}
          onChange={event => {
            setName({ ...name, firstName: event.target.value });
            setErrors(current => ({ ...current, firstName: undefined }));
          }}/>
        <FieldError id="profile-first-name" message={errors.firstName}/>
      </div>
      <div className="min-w-0">
        <label htmlFor="profile-last-name" className="text-sm font-bold">Прізвище</label>
        <input id="profile-last-name" type="text" autoComplete="family-name" className={authFieldClass(false)}
          value={name.lastName} onChange={event => setName({ ...name, lastName: event.target.value })}/>
      </div>
    </div>
    <dl className="grid gap-3 sm:grid-cols-2">
      <div className="min-w-0"><dt className="page-subtitle text-xs">Електронна пошта</dt><dd className="break-words font-medium">{user.email}</dd></div>
      <div><dt className="page-subtitle text-xs">Роль</dt><dd className="font-medium">{roleLabel}</dd></div>
    </dl>
    <div>
      <div className="flex flex-wrap items-baseline justify-between gap-x-3">
        <label htmlFor="profile-bio" className="text-sm font-bold">Про себе</label>
        <span id="profile-bio-count" className="text-xs text-slate-600 dark:text-slate-300">{bio.length} / {MAX_BIO_LENGTH}</span>
      </div>
      <textarea id="profile-bio" className={`${authFieldClass(Boolean(errors.bio))} !h-auto min-h-28 resize-y py-3`}
        value={bio} maxLength={MAX_BIO_LENGTH} rows={4}
        aria-invalid={Boolean(errors.bio)} aria-describedby={errors.bio ? 'profile-bio-count profile-bio-error' : 'profile-bio-count'}
        onChange={event => {
          setBio(event.target.value);
          setErrors(current => ({ ...current, bio: undefined }));
        }}/>
      <FieldError id="profile-bio" message={errors.bio}/>
    </div>
    <LocationField pickup={pickup} id="profile-location" label="Моє місцезнаходження"
      inputClassName={authFieldClass(Boolean(errors.location))} error={errors.location}
      onChange={() => setErrors(current => ({ ...current, location: undefined }))} clearable/>
    {saveError && <p role="alert" className="text-sm text-red-700 dark:text-red-200">{saveError}</p>}
    {saving && <p role="status" className="page-subtitle text-sm">Зберігаємо профіль…</p>}
    <div className="flex flex-wrap gap-3">
      <button type="submit" className="btn-brand disabled:opacity-60">Зберегти зміни</button>
      <button type="button" onClick={onCancel}
        className="min-h-12 rounded-xl border border-brand-700/60 bg-white px-5 text-sm font-semibold text-brand-700 dark:bg-slate-800 dark:text-brand-400">
        Скасувати
      </button>
    </div>
  </fieldset></form>;
}
