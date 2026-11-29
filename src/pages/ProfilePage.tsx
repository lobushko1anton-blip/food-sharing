import { useEffect, useState } from 'react';
import { LogOut, Mail, MapPin, Pencil, ShieldCheck } from 'lucide-react';
import { Link, useNavigate } from 'react-router-dom';
import { ProfileForm } from '../components/profile/ProfileForm';
import { ReviewsSection } from '../components/reviews/ReviewsSection';
import { useAuth } from '../context/AuthContext';
import { BOOKINGS_STORAGE_KEY } from '../services/bookingStorage';
import { DISHES_STORAGE_KEY } from '../services/dishService';
import { MODERATION_DECISIONS_STORAGE_KEY } from '../services/moderationService';
import { getProfileActivity } from '../services/profileService';
import { REVIEWS_KEY } from '../services/reviewService';
import type { User, UserRole } from '../types/user';
import { editablePickupAddress } from '../utils/pickupLocation';
import { isProfileLocation, profileName } from '../utils/profile';
import { formatRatingSummary } from '../utils/reviews';

const labels: Record<UserRole, string> = { buyer: 'Покупець', cook: 'Кухар – продавець', moderator: 'Модератор' };
const activityKeys = new Set([BOOKINGS_STORAGE_KEY, DISHES_STORAGE_KEY, MODERATION_DECISIONS_STORAGE_KEY, REVIEWS_KEY]);
const card = 'panel min-w-0 !border-brand-700/35 sm:p-5 dark:!border-brand-500/40';

export function ProfilePage() {
  const { user } = useAuth();
  if (!user) return <div className={card}>
    Увійдіть, щоб переглянути профіль. <Link to="/login" state={{ from: '/profile' }} className="font-semibold underline">Увійти</Link>
  </div>;
  return <AccountProfile key={user.id} user={user}/>;
}

function AccountProfile({ user }: { user: User }) {
  const { logout } = useAuth();
  const navigate = useNavigate();
  const [editing, setEditing] = useState(false);
  const [notice, setNotice] = useState('');
  const [, refresh] = useState(0);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || activityKeys.has(event.key)) refresh(value => value + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const roleLabel = labels[user.role];
  const { firstName, lastName } = profileName(user);
  const initials = [firstName, lastName].map(word => Array.from(word.trim())[0] ?? '').join('').toLocaleUpperCase('uk-UA');
  const location = isProfileLocation(user.profileLocation)
    ? editablePickupAddress(typeof user.profileLocation.address === 'string' ? user.profileLocation.address : '',
      typeof user.profileLocation.address === 'object' ? user.profileLocation.address : undefined) : '';
  const { metrics, reviews, rating } = getProfileActivity(user);
  const personal = [
    ['Ім’я', firstName], ['Прізвище', lastName || 'Не вказано'], ['Електронна пошта', user.email],
    ['Роль', roleLabel], ['Моє місцезнаходження', location || 'Не вказано'], ['Про себе', user.bio?.trim() ? user.bio : 'Не вказано'],
  ];

  return <div className="space-y-5">
    <header>
      <h1 className="text-3xl font-semibold sm:text-4xl">Профіль</h1>
      <p className="page-subtitle mt-1">Переглядайте інформацію, відгуки та керуйте своїм обліковим записом.</p>
    </header>
    <aside className="flex items-start gap-2.5 rounded-xl border border-brand-700/25 bg-brand-50 p-3 text-sm dark:border-brand-500/40 dark:bg-brand-700/20">
      <ShieldCheck size={18} className="mt-0.5 shrink-0 text-brand-700 dark:text-brand-400" aria-hidden="true"/>
      <div className="min-w-0">
        <p className="font-semibold">Особисті дані профілю доступні лише вам.</p>
        <p className="mt-0.5 text-xs text-slate-700 dark:text-slate-200">Інші користувачі можуть бачити ваше ім’я та публічну інформацію, пов’язану з оголошеннями й відгуками.</p>
      </div>
    </aside>
    {notice && <p role="status" className="rounded-xl border border-brand-700/50 bg-brand-50 p-3 text-sm text-brand-700 dark:bg-brand-700/25 dark:text-brand-300">{notice}</p>}
    <div className="grid gap-4 lg:grid-cols-[minmax(280px,400px)_minmax(0,1fr)] lg:items-start lg:gap-[22px]">
      <div className="contents lg:block lg:space-y-4">
        <section aria-label="Картка користувача" className={`${card} order-1 space-y-4`}>
          <div className="flex items-start gap-3 sm:gap-4">
            <div aria-hidden="true" className="grid size-16 shrink-0 place-items-center rounded-2xl border border-brand-700/65 bg-white text-2xl font-bold text-brand-700 sm:size-20 dark:bg-slate-800 dark:text-brand-400">{initials || '•'}</div>
            <div className="min-w-0 space-y-1">
              <h2 className="break-words text-xl font-semibold sm:text-2xl">{user.name}</h2>
              <p className="page-subtitle font-semibold">{roleLabel}</p>
              <p className="flex items-start gap-1.5 text-xs"><Mail size={15} className="shrink-0" aria-hidden="true"/><span className="min-w-0 break-all">{user.email}</span></p>
              <p className="flex items-start gap-1.5 text-xs"><MapPin size={15} className="shrink-0" aria-hidden="true"/><span className="min-w-0 break-words">{location || 'Місцезнаходження не вказано'}</span></p>
              {rating !== undefined && <p className="page-subtitle text-xs font-semibold">
                {formatRatingSummary({ rating, count: reviews.length })}
              </p>}
            </div>
          </div>
          <p className="line-clamp-4 whitespace-pre-wrap break-words text-sm text-slate-700 dark:text-slate-200">{user.bio?.trim() ? user.bio : 'Інформацію про себе ще не додано.'}</p>
          {!editing && <button type="button" className="btn-brand w-full gap-2" onClick={() => { setNotice(''); setEditing(true); }}>
            <Pencil size={17} aria-hidden="true"/> Редагувати профіль
          </button>}
        </section>
        <section className={`${card} order-2 space-y-3`}>
          <h2 className="text-xl font-semibold">Налаштування</h2>
          <button type="button" className="btn-brand w-full gap-2" onClick={async () => {
            if ((await logout()).status === 'success') navigate('/login');
          }}>
            <LogOut size={17} aria-hidden="true"/> Вийти з акаунта
          </button>
        </section>
      </div>

      <div className="contents lg:block lg:space-y-5">
        <section className={`${card} order-3 space-y-3`}>
          <h2 className="text-xl font-semibold">Статистика</h2>
          <dl className="grid grid-cols-2 gap-2 sm:gap-3">
            {metrics.map(({ label, value, detail }) => <div key={label}
              className="min-w-0 rounded-xl border border-brand-700/50 bg-white p-2.5 sm:p-4 dark:border-brand-500/55 dark:bg-slate-800">
              <dt className="page-subtitle break-words text-xs font-semibold">{label}</dt>
              <dd className={`mt-1 break-words font-bold ${detail && rating === null ? 'text-base' : 'text-xl sm:text-2xl'}`}>{value}</dd>
              {detail && <dd className="mt-1 break-words text-xs text-slate-600 dark:text-slate-300">{detail}</dd>}
            </div>)}
          </dl>
        </section>
        <section className={`${card} order-4 space-y-4`}>
          <h2 className="text-xl font-semibold">Особиста інформація</h2>
          {editing ? <ProfileForm user={user} roleLabel={roleLabel}
            onSaved={() => { setEditing(false); setNotice('Профіль збережено.'); }}
            onCancel={() => setEditing(false)}/> : <dl className="space-y-3">
            {personal.map(([label, value]) => <div key={label} className="min-w-0">
              <dt className="page-subtitle text-xs font-semibold">{label}</dt>
              <dd className="mt-0.5 whitespace-pre-wrap break-words text-sm font-medium">{value}</dd>
            </div>)}
          </dl>}
        </section>
        {user.role !== 'moderator' && <ReviewsSection reviews={reviews} title="Останні відгуки" showDishLink
          emptyMessage="Відгуків поки немає." className={`${card} order-5 space-y-3`}/>}
      </div>
    </div>
  </div>;
}
