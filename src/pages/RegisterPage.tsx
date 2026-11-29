import { useRef, useState, type FormEvent } from 'react';
import { Link, Navigate, useNavigate } from 'react-router-dom';
import { ChefHat, ShoppingBag } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { AuthShell } from '../components/auth/AuthShell';
import { AuthSessionNotice } from '../components/auth/AuthSessionNotice';
import { FieldError, authFieldClass } from '../components/ui/FieldError';
import type { RegisterableRole } from '../types/user';

type Fields = 'name' | 'email' | 'password' | 'confirm';
type Errors = Partial<Record<Fields, string>>;

export function RegisterPage() {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [role, setRole] = useState<RegisterableRole>('buyer');
  const [errors, setErrors] = useState<Errors>({});
  const [formError, setFormError] = useState('');
  const [pending, setPending] = useState(false);
  const [confirmationRequired, setConfirmationRequired] = useState(false);
  const submitting = useRef(false);
  const { mode, status, register } = useAuth();
  const navigate = useNavigate();
  const clear = (key: Fields) => {setErrors(e => ({...e,[key]:undefined}));setFormError('');};

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (submitting.current || confirmationRequired || status === 'loading') return;
    setFormError('');
    const next: Errors = {};
    if (!name.trim()) next.name = 'Введіть ваше ім’я.';
    if (!email.trim()) next.email = 'Введіть електронну пошту.';
    else if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) next.email = 'Введіть коректну адресу електронної пошти.';
    if (!password) next.password = 'Введіть пароль.';
    else if (password.length < 6) next.password = 'Пароль має містити щонайменше 6 символів.';
    if (!confirmPassword) next.confirm = 'Підтвердіть пароль.';
    else if (password !== confirmPassword) next.confirm = 'Паролі не збігаються.';
    if (Object.keys(next).length) {setErrors(next);return;}
    submitting.current = true;
    setPending(true);
    try {
      const result = await register({name,email,password,confirmPassword,role});
      if (result.status === 'error') {
        if (mode === 'local' && result.message.includes('поштою')) setErrors({email: result.message});
        else setFormError(result.message);
        return;
      }
      setPassword('');
      setConfirmPassword('');
      if (result.status === 'confirmation_required') setConfirmationRequired(true);
      else if (mode === 'local') navigate('/');
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  const field = (id: Fields, label: string, type: string, value: string, update: (v:string)=>void, placeholder: string, autoComplete: string) =>
    <div className="min-w-0"><label className="block text-sm font-bold" htmlFor={`register-${id}`}>{label}</label>
      <input className={authFieldClass(Boolean(errors[id]))} id={`register-${id}`} aria-invalid={Boolean(errors[id])} aria-describedby={errors[id] ? `register-${id}-error` : undefined} type={type} autoComplete={autoComplete} value={value} onChange={e=>{update(e.target.value);clear(id);}} placeholder={placeholder}/>
      <FieldError id={`register-${id}`} message={errors[id]}/>
    </div>;

  if (mode === 'supabase' && status === 'authenticated') return <Navigate to="/profile" replace />;

  return <AuthShell title="Створення облікового запису" variant="register">
    <AuthSessionNotice />
    {confirmationRequired ? <p role="status" className="text-sm">
      Перевірте електронну пошту та відкрийте посилання для підтвердження. Потім увійдіть зі своїм паролем.
    </p> :
    <form noValidate onSubmit={submit} aria-busy={pending} className="flex flex-col gap-2.5 sm:gap-3">
      {field('name', 'Ім’я', 'text', name, setName, 'Як вас звати?', 'name')}
      {field('email', 'Електронна пошта', 'email', email, setEmail, 'Введіть електронну пошту', 'email')}
      {field('password', 'Пароль', 'password', password, setPassword, 'Мінімум 6 символів', 'new-password')}
      {field('confirm', 'Підтвердження пароля', 'password', confirmPassword, setConfirmPassword, 'Повторіть пароль', 'new-password')}
      <fieldset><legend className="mb-2 text-sm font-bold">Оберіть вашу роль</legend>
        <div className="grid grid-cols-2 gap-2">
          <button type="button" aria-pressed={role==='buyer'} onClick={()=>setRole('buyer')} className={`flex min-w-0 items-center justify-center gap-2 rounded-xl border px-2 py-2 text-xs font-semibold sm:text-sm ${role==='buyer'?'border-brand-700 bg-brand-50 text-brand-700 dark:bg-brand-700/25 dark:text-brand-400':'border-brand-700/40'}`}><ShoppingBag size={17}/>Покупець</button>
          <button type="button" aria-pressed={role==='cook'} onClick={()=>setRole('cook')} className={`flex min-w-0 items-center justify-center gap-2 rounded-xl border px-2 py-2 text-xs font-semibold sm:text-sm ${role==='cook'?'border-brand-700 bg-brand-50 text-brand-700 dark:bg-brand-700/25 dark:text-brand-400':'border-brand-700/40'}`}><ChefHat size={17}/>Кухар (Продавець)</button>
        </div>
      </fieldset>
      {formError&&<p role="alert" className="text-sm text-[#d42323] dark:text-red-300">{formError}</p>}
      <button type="submit" disabled={pending || status === 'loading'} className="btn-brand w-full disabled:opacity-60">Зареєструватися</button>
    </form>}
    <p className="text-sm font-semibold">Вже маєте обліковий запис? <Link to="/login" className="text-brand-700 underline dark:text-brand-400">Увійти</Link></p>
  </AuthShell>;
}
