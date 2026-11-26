import type { FC } from 'react';
import { useTheme } from '../../context/ThemeContext';
export const ThemeToggle: FC = () => {
  const {theme,toggleTheme} = useTheme();
  return <div className="inline-flex shrink-0 bg-white dark:bg-[#182a32] border border-brand-700 rounded-[10px] p-[3px] gap-[2px]" role="group" aria-label="Тема інтерфейсу">
    {(['light','dark'] as const).map(t => <button type="button" key={t} onClick={() => {if(theme!==t)toggleTheme();}} aria-pressed={theme===t} className={`text-xs rounded-[7px] px-3 py-1.5 min-w-[64px] ${theme===t ? 'bg-brand-700 text-white' : 'text-[#19273b] dark:text-white'}`}>{t==='light'?'Світла':'Темна'}</button>)}
  </div>;
};
