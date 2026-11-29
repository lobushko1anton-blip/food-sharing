import { Outlet } from 'react-router-dom';
import { Footer } from './Footer';
import { Header } from './Header';

export function SupabaseLayout() {
  return <div className="flex min-h-screen flex-col">
    <Header />
    <main className="mx-auto w-full max-w-[1520px] flex-1 px-5 py-6 sm:px-8 sm:py-8 lg:px-12">
      <Outlet />
    </main>
    <Footer />
  </div>;
}
