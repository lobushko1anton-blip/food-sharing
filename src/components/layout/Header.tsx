import { useRef, useState } from 'react';
import { Link, NavLink, useNavigate } from 'react-router-dom';
import { Menu, X, LogOut, UserRound } from 'lucide-react';
import { useAuth } from '../../context/AuthContext';
import { ThemeToggle } from '../ui/ThemeToggle';
const roles = {buyer: 'Покупець',cook: 'Кухар',moderator: 'Модератор'};
export function Header() {
 const { mode, status, user, logout, logoutError } = useAuth();
 const [open, setOpen] = useState(false);
 const signingOut = useRef(false);
 const navigate = useNavigate();
 const profile = user ? [{ label: 'Профіль', to: '/profile' }] : [];
 const publicItems = [{ label: 'Каталог страв', to: '/' }, { label: 'Мапа', to: '/map' }];
 const items = mode === 'supabase' ? [
  ...publicItems,
  ...(user?.role === 'buyer' ? [{ label: 'Мої бронювання', to: '/my-bookings' }] : []),
  ...(user?.role === 'cook' ? [{ label: 'Мої оголошення', to: '/my-dishes' }, { label: 'Замовлення', to: '/orders' }] : []),
  ...(user?.role === 'moderator' ? [{ label: 'Модерація', to: '/moderation' }] : []),
  ...(user ? [{ label: 'Повідомлення', to: '/messages' }, { label: 'Сповіщення', to: '/notifications' }] : []),
  ...profile,
 ] : [
  ...publicItems,
  ...(user?.role === 'buyer' ? [{ label: 'Мої бронювання', to: '/my-bookings' }] : []),
  ...(user?.role === 'cook' ? [{ label: 'Мої страви', to: '/my-dishes' }, { label: 'Замовлення', to: '/orders' }] : []),
  ...(user?.role === 'moderator' ? [{ label: 'Модерація', to: '/moderation' }] : []),
  ...(user ? [{ label: 'Повідомлення', to: '/messages' }, { label: 'Сповіщення', to: '/notifications' }] : []),
  ...profile,
 ];
 async function signOut() {
  if (!user || signingOut.current) return;
  signingOut.current = true;
  try {
   const result = await logout();
   if (result.status === 'success') {
    setOpen(false);
    navigate('/login');
   }
  } finally {
   signingOut.current = false;
  }
 }
 const menu=<>{items.map(item=><NavLink key={item.to} to={item.to} end={item.to==='/'} onClick={()=>setOpen(false)} className={({isActive})=>`px-1.5 py-2 text-sm font-semibold whitespace-nowrap transition-colors ${isActive?'text-[#19273b] dark:text-white':'text-brand-700 dark:text-brand-400 hover:text-[#19273b] dark:hover:text-white'}`}>{item.label}</NavLink>)}{!user&&status!=='loading'&&<><NavLink to="/login" className="px-2 font-semibold text-brand-700">Увійти</NavLink><NavLink to="/register" className="btn-brand !py-2">Реєстрація</NavLink></>}</>;
 return <header className="sticky top-0 z-40 bg-blush dark:bg-[#273642] border-b border-brand-700/10">
 <div className="max-w-[1520px] mx-auto px-5 sm:px-8 lg:px-12 min-h-20 flex items-center justify-between gap-4">
  <Link to="/" className="text-[23px] font-semibold whitespace-nowrap">Food Sharing</Link>
  <nav aria-label="Основна навігація" className="hidden xl:flex items-center gap-4">{menu}</nav>
  <div className="flex items-center gap-2 shrink-0"><div className="hidden sm:block"><ThemeToggle/></div>{user&&<button type="button" onClick={signOut} title={`Вийти (${user.name}, ${roles[user.role]})`} className="hidden xl:inline-flex p-2 rounded-lg hover:bg-white/50" aria-label="Вийти"><LogOut size={18}/></button>}
  <button className="xl:hidden p-2 rounded-lg border border-brand-700/30" type="button" aria-expanded={open} aria-label={open?'Закрити меню':'Відкрити меню'} onClick={()=>setOpen(v=>!v)}>{open?<X size={21}/>:<Menu size={21}/>}</button></div>
 </div>{open&&<div className="xl:hidden px-6 pb-5 border-t border-brand-700/20 flex flex-col gap-1">{menu}<div className="mt-3 sm:hidden"><ThemeToggle/></div>{user&&<div className="flex items-center justify-between border-t border-brand-700/20 pt-3 mt-2"><span className="flex gap-2 items-center text-sm"><UserRound size={15}/>{user.name}</span><button type="button" onClick={signOut} className="text-brand-700 dark:text-brand-400">Вийти</button></div>}</div>}
 {logoutError && <p role="alert" className="mx-auto max-w-[1520px] px-5 pb-3 text-sm text-red-700 dark:text-red-300 sm:px-8 lg:px-12">{logoutError}</p>}
 </header>;
}
