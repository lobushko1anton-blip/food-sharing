import type { ReactNode } from 'react';
import { ThemeToggle } from '../ui/ThemeToggle';
import { MOCK_DISHES } from '../../data/mockDishes';

/** На вузьких екранах форма має пріоритет; промопанель з'являється на десктопі. */
export function AuthShell({ children, title, variant = 'login' }: {
  children: ReactNode; title: string; variant?: 'login' | 'register';
}) {
  return <main className="flex min-h-[100dvh] items-center justify-center px-4 py-4 sm:px-6 lg:h-[100dvh] lg:min-h-0 lg:overflow-hidden lg:px-8 lg:py-5">
    <div className="mx-auto grid w-full max-w-[1400px] min-w-0 gap-4 lg:h-full lg:max-h-[900px] lg:grid-cols-[minmax(0,5fr)_minmax(0,8fr)] lg:gap-5 lg:items-stretch">
      <section className={`flex min-w-0 flex-col justify-center gap-3 rounded-2xl bg-blush px-5 py-5 dark:bg-[#273642] sm:rounded-[24px] sm:px-7 sm:py-6 lg:justify-start lg:overflow-y-auto lg:px-8 ${variant === 'register' ? 'lg:gap-2 lg:py-5' : 'lg:gap-3 lg:py-7'}`} aria-label={title}>
        <h1 className="break-words text-[clamp(2rem,3.2vw,3.65rem)] font-semibold leading-[1.12] tracking-tight">Food Sharing</h1>
        <h2 className="text-lg font-semibold leading-tight sm:text-[23px]">{title}</h2>
        {children}
        <div className="mt-0.5"><ThemeToggle /></div>
      </section>
      <aside className="hidden min-h-0 min-w-0 flex-col gap-3 overflow-hidden rounded-[24px] bg-brand-700 p-5 text-white lg:flex lg:p-7">
        <div className="relative min-h-0 flex-1 overflow-hidden rounded-xl bg-[#fde2e4]">
          <img src={MOCK_DISHES[0].imageUrl} alt="Домашня їжа на столі" className="absolute inset-0 h-full w-full object-cover" onError={e => {e.currentTarget.style.display='none';e.currentTarget.parentElement?.classList.add('image-fallback');}}/>
        </div>
        <h2 className="shrink-0 text-xl font-semibold leading-tight sm:text-[28px]">Домашня їжа поруч</h2>
        <p className="shrink-0 text-xs font-semibold leading-snug sm:text-base">Знаходьте домашні страви поблизу, бронюйте порції та діліться їжею з іншими.</p>
      </aside>
    </div>
  </main>;
}
