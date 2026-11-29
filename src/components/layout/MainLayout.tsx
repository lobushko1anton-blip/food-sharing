import React, { useEffect, useRef, type ReactNode } from 'react';
import { Outlet, useMatch } from 'react-router-dom';
import { Header } from './Header';
import { Footer } from './Footer';
import { MapSessionProvider } from '../../context/MapSessionContext';
import { useAuth } from '../../context/AuthContext';

export const MainLayout: React.FC = () => {
  return <PageLayout><MapSessionProvider><Outlet /></MapSessionProvider></PageLayout>;
};

export function PageLayout({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const messagesWorkspace = Boolean(useMatch('/messages') && user);
  const layoutRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!messagesWorkspace) return;
    const layout = layoutRef.current;
    const viewport = window.visualViewport;
    if (!layout || !viewport) return;
    const updateHeight = () => {
      if (viewport.scale === 1 && viewport.height > 0) {
        layout.style.setProperty('--messages-viewport-height', `${viewport.height}px`);
      } else layout.style.removeProperty('--messages-viewport-height');
    };
    updateHeight();
    viewport.addEventListener('resize', updateHeight);
    return () => {
      viewport.removeEventListener('resize', updateHeight);
      layout.style.removeProperty('--messages-viewport-height');
    };
  }, [messagesWorkspace]);

  return (
    <div ref={layoutRef} className={`flex flex-col ${messagesWorkspace ? 'messages-layout overflow-hidden' : 'min-h-screen'}`}>
      <Header />
      <main className={`mx-auto w-full max-w-[1520px] flex-1 px-5 sm:px-8 lg:px-12 ${messagesWorkspace ? 'flex min-h-0 flex-col py-3 sm:py-4 lg:py-6' : 'py-6 sm:py-8'}`}>
        {children}
      </main>
      {messagesWorkspace ? <div className="messages-footer hidden shrink-0 md:block"><Footer /></div> : <Footer />}
    </div>
  );
}
