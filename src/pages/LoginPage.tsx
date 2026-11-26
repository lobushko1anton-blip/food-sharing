import { useState, type FormEvent } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { AuthShell } from '../components/auth/AuthShell';
import { FieldError, authFieldClass } from '../components/ui/FieldError';
import { useAuth } from '../context/AuthContext';

type Errors = Partial<Record<'email' | 'password', string>>;
export function LoginPage() {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errors, setErrors] = useState<Errors>({});
  const { login } = useAuth();
  const navigate = useNavigate();
  const location = useLocation();
  const from = (location.state as { from?: string } | null)?.from || '/';

  const clear = (key: keyof Errors) => setErrors(e => ({...e, [key]: undefined}));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const next: Errors = {};
    if (!email.trim()) next.email = 'Введіть електронну пошту.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) next.email = 'Введіть коректну адресу електронної пошти.';
    if (!password) next.password = 'Введіть пароль.';
    if (Object.keys(next).length) { setErrors(next); return; }
    if (login(email, password)) navigate(from, { replace: true });
    else setErrors({ password: 'Невірна електронна пошта або пароль.' });
  };

  return <AuthShell title="Вхід до облікового запису">
    <form noValidate onSubmit={submit} className="flex flex-col gap-3 sm:gap-4">
      <div><label htmlFor="login-email" className="block text-sm font-bold">Електронна пошта</label>
        <input id="login-email" className={authFieldClass(Boolean(errors.email))} aria-invalid={Boolean(errors.email)} aria-describedby={errors.email ? 'login-email-error' : undefined} type="email" autoComplete="email" placeholder="Введіть електронну пошту" value={email} onChange={e => {setEmail(e.target.value);clear('email');}} />
        <FieldError id="login-email" message={errors.email}/>
      </div>
      <div><label htmlFor="login-password" className="block text-sm font-bold">Пароль</label>
        <input id="login-password" className={authFieldClass(Boolean(errors.password))} aria-invalid={Boolean(errors.password)} aria-describedby={errors.password ? 'login-password-error' : undefined} type="password" autoComplete="current-password" placeholder="Введіть пароль" value={password} onChange={e => {setPassword(e.target.value);clear('password');}} />
        <FieldError id="login-password" message={errors.password}/>
      </div>
      <button type="submit" className="btn-brand w-full">Увійти</button>
    </form>
    <p className="text-sm font-semibold">Немає облікового запису? <Link className="text-brand-700 underline dark:text-brand-400" to="/register">Зареєструватися</Link></p>
  </AuthShell>;
}
