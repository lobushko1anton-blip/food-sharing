import { useAuth } from '../../context/AuthContext';

export function AuthSessionNotice() {
  const auth = useAuth();
  if (auth.status === 'loading') return <p role="status">Перевіряємо сесію…</p>;
  if (auth.status !== 'error') return null;

  return <div className="space-y-2">
    <p role="alert" className="text-sm text-red-700 dark:text-red-300">{auth.message}</p>
    <button type="button" className="font-semibold underline" onClick={auth.retrySession}>Повторити перевірку сесії</button>
  </div>;
}
