import { useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useLocation, useNavigate } from 'react-router-dom';
import { AuthShell } from '../components/auth/AuthShell';
import { AuthSessionNotice } from '../components/auth/AuthSessionNotice';
import { FieldError, authFieldClass } from '../components/ui/FieldError';
import { useAuth } from '../context/AuthContext';
import { loginDestination } from '../utils/authNavigation';

type Errors = Partial<Record<'email' | 'password', string>>;
export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);
  const [startedSignIn, setStartedSignIn] = useState(false);
  const submitting = useRef(false);
  const { mode, status, login, logoutError } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const returnState = location.state as { from?: unknown; emailConfirmation?: 'failed' | 'sign_in' } | null;
  const from = loginDestination(returnState?.from, mode === 'local' ? '/' : '/profile');
  const confirmation = !startedSignIn && returnState?.emailConfirmation;

  const clear = (key: keyof Errors) => {
    setErrors(e => ({...e, [key]: undefined}));
    setFormError('');
  };
  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting.current || status === 'loading') return;
    setFormError('');
    const next: Errors = {};
    if (!email.trim()) next.email = 'Введіть електронну пошту.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) next.email = 'Введіть коректну адресу електронної пошти.';
    if (!password) next.password = 'Введіть пароль.';
    if (Object.keys(next).length) { setErrors(next); return; }
    submitting.current = true;
    setStartedSignIn(true);
    setPending(true);
    try {
      const result = await login(email, password);
      if (result.status === 'success') {
        setPassword('');
        if (mode === 'local') navigate(from, { replace: true });
      } else if (result.code === 'invalid_credentials') setErrors({ password: result.message });
      else setFormError(result.message);
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  if (mode === 'supabase' && status === 'authenticated' && confirmation !== 'failed') {
    return <Navigate to={from} replace />;
  }

  return <AuthShell title="Вхід до облікового запису">
    <AuthSessionNotice />
    {logoutError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{logoutError}</p>}
    {confirmation && <p role="status" className="text-sm">
      {confirmation === 'failed' ? 'Не вдалося підтвердити пошту за цим посиланням. Якщо пошту вже підтверджено, увійдіть зі своїм паролем.'
        : 'Після підтвердження електронної пошти увійдіть зі своїм паролем.'}
    </p>}
    {confirmation && status === 'authenticated' ?
      <Link to="/profile" className="font-semibold underline">До профілю</Link> :
    <form noValidate onSubmit={submit} aria-busy={pending} className="flex flex-col gap-3 sm:gap-4">
      <div><label htmlFor="login-email" className="block text-sm font-bold">Електронна пошта</label>
        <input id="login-email" className={authFieldClass(Boolean(errors.email))} aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? 'login-email-error' : undefined} type="email" autoComplete="email" placeholder="Введіть електронну пошту" value={email} onChange={e => {setEmail(e.target.value);clear('email');}} />
        <FieldError id="login-email" message={errors.email}/>
      </div>
      <div><label htmlFor="login-password" className="block text-sm font-bold">Пароль</label>
        <input id="login-password" className={authFieldClass(Boolean(errors.password))} aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? 'login-password-error' : undefined} type="password" autoComplete="current-password" placeholder="Введіть пароль" value={password} onChange={e => {setPassword(e.target.value);clear('password');}} />
        <FieldError id="login-password" message={errors.password}/>
      </div>
      {formError && <p role="alert" className="text-sm text-red-700 dark:text-red-300">{formError}</p>}
      <button type="submit" disabled={pending || status === 'loading'} className="btn-brand w-full disabled:opacity-60">Увійти</button>
    </form>}
    <p className="text-sm font-semibold">Немає облікового запису? <Link className="text-brand-700 underline dark:text-brand-400" to="/register">Зареєструватися</Link></p>
  </AuthShell>;
}
