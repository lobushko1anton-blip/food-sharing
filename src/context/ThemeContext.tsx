import React, { createContext, useContext, useEffect, useState } from 'react';
import { storageService } from '../services/storageService';

type Theme = 'light' | 'dark';

interface ThemeContextValue {
  theme: Theme;
  toggleTheme: () => void;
}

const ThemeContext = createContext<ThemeContextValue | undefined>(undefined);

export const ThemeProvider: React.FC<{ children: React.ReactNode; mode?: 'local' | 'supabase' }> = ({ children, mode = 'local' }) => {
  const themeKey = mode === 'supabase' ? 'food_sharing_supabase_theme' : 'food_sharing_theme';
  const [theme, setTheme] = useState<Theme>(() => {
    const saved = storageService.get<Theme | null>(themeKey, null);
    if (saved === 'light' || saved === 'dark') return saved;
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  });

  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    storageService.set(themeKey, theme);
  }, [theme, themeKey]);

  const toggleTheme = () => setTheme((prev) => (prev === 'light' ? 'dark' : 'light'));

  return (
    <ThemeContext.Provider value={{ theme, toggleTheme }}>
      {children}
    </ThemeContext.Provider>
  );
};

export const useTheme = (): ThemeContextValue => {
  const ctx = useContext(ThemeContext);
  if (!ctx) throw new Error('useTheme має використовуватися всередині ThemeProvider');
  return ctx;
};
