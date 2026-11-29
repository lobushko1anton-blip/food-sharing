import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../types/user';
import { formatAddress } from '../utils/address';
import { profileName } from '../utils/profile';

const labels: Record<UserRole, string> = { buyer: 'Покупець', cook: 'Кухар (Продавець)', moderator: 'Модератор' };

export function SupabaseAccountPage() {
  const { user } = useAuth();
  if (!user) return null;

  const { firstName, lastName } = profileName(user);
  const address = user.profileLocation?.address;
  const location = typeof address === 'string' ? address : address ? formatAddress(address) : '';
  const details = [
    ['Ім’я', firstName], ['Прізвище', lastName], ['Електронна пошта', user.email],
    ['Роль', labels[user.role]], ['Моє місцезнаходження', location], ['Про себе', user.bio],
  ];

  return <div className="space-y-5">
    <h1 className="text-3xl font-semibold sm:text-4xl">Профіль</h1>
    <section className="panel max-w-3xl space-y-4">
      <h2 className="break-words text-xl font-semibold">{user.name}</h2>
      <dl className="grid gap-4 sm:grid-cols-2">
        {details.map(([label, value]) => <div key={label} className="min-w-0">
          <dt className="page-subtitle text-sm font-semibold">{label}</dt>
          <dd className="mt-0.5 whitespace-pre-wrap break-words">{value?.trim() ? value : 'Не вказано'}</dd>
        </div>)}
      </dl>
    </section>
  </div>;
}
