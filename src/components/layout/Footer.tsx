import React from 'react';

export const Footer: React.FC = () => {
  return (
    <footer className="border-t border-slate-200 dark:border-slate-800 bg-blush dark:bg-[#273642] mt-auto">
      <div className="max-w-[1520px] mx-auto px-4 sm:px-6 lg:px-8 py-6 flex flex-col sm:flex-row items-center justify-between gap-2 text-sm text-slate-500 dark:text-slate-400">
        <p>© {new Date().getFullYear()} Food Sharing</p>
        <p>Локальна платформа обміну домашньою їжею</p>
      </div>
    </footer>
  );
};
