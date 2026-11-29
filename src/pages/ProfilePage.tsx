import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ProfileLayout } from '../components/profile/ProfileLayout';
import { useAuth } from '../context/AuthContext';
import { BOOKINGS_STORAGE_KEY } from '../services/bookingStorage';
import { DISHES_STORAGE_KEY } from '../services/dishService';
import { MODERATION_DECISIONS_STORAGE_KEY } from '../services/moderationService';
import { getProfileActivity } from '../services/profileService';
import { REVIEWS_KEY } from '../services/reviewService';
import type { User } from '../types/user';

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
  const [, refresh] = useState(0);
  useEffect(() => {
    const onStorage = (event: StorageEvent) => {
      if (event.key === null || activityKeys.has(event.key)) refresh(value => value + 1);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const { metrics, reviews, rating } = getProfileActivity(user);
  return <ProfileLayout user={user} metrics={metrics} reviews={reviews}
    rating={rating === undefined ? undefined : { rating, count: reviews.length }} />;
}
