import { lazy, Suspense, type FC } from 'react';
import { BrowserRouter, Routes, Route, Outlet } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider, type DataMode } from './context/AuthContext';
import { MainLayout } from './components/layout/MainLayout';
import { SupabaseLayout } from './components/layout/SupabaseLayout';
import { RoleRoute } from './components/RoleRoute';
import { AuthCallbackPage } from './pages/AuthCallbackPage';
import { SupabaseAccountPage } from './pages/SupabaseAccountPage';
import { CatalogPage } from './pages/CatalogPage';
import { DishDetailsPage } from './pages/DishDetailsPage';
import { LoginPage } from './pages/LoginPage';
import { RegisterPage } from './pages/RegisterPage';
import { BookingPage } from './pages/BookingPage';
import { MyBookingsPage } from './pages/MyBookingsPage';
import { MyDishesPage } from './pages/MyDishesPage';
import { DishFormPage } from './pages/DishFormPage';
import { ModerationPage } from './pages/ModerationPage';
import { ModerationDetailsPage } from './pages/ModerationDetailsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { MapPage } from './pages/MapPage';
import { OrdersPage } from './pages/OrdersPage';
import { MessagesPage } from './pages/MessagesPage';
import { NotificationsPage } from './pages/NotificationsPage';
import { ProfilePage } from './pages/ProfilePage';
import { ReviewPage } from './pages/ReviewPage';
import { authCallbackPath } from './utils/authNavigation';
import { SupabaseMapSessionProvider } from './context/MapSessionContext';
import { SupabaseCatalogLayout, SupabaseCatalogPage, SupabaseMapPage } from './pages/SupabaseCatalogPages';
import { SupabaseDishDetailsPage } from './pages/SupabaseDishDetailsPage';

const SupabaseMyDishesPage = lazy(() => import('./pages/SupabaseMyDishesPage').then(module => ({ default: module.SupabaseMyDishesPage })));
const SupabaseCookDishFormPage = lazy(() => import('./pages/SupabaseCookDishFormPage').then(module => ({ default: module.SupabaseCookDishFormPage })));
const SupabaseBookingPage = lazy(() => import('./pages/SupabaseBookingPage').then(module => ({ default: module.SupabaseBookingPage })));
const SupabaseBookingHistoryPage = lazy(() => import('./pages/SupabaseBookingHistoryPage').then(module => ({ default: module.SupabaseBookingHistoryPage })));
const SupabaseModerationPage = lazy(() => import('./pages/SupabaseModerationPages').then(module => ({ default: module.SupabaseModerationPage })));
const SupabaseModerationDetailsPage = lazy(() => import('./pages/SupabaseModerationPages').then(module => ({ default: module.SupabaseModerationDetailsPage })));
const SupabaseMessagesPage = lazy(() => import('./pages/SupabaseMessagesPage').then(module => ({ default: module.SupabaseMessagesPage })));
const SupabaseNotificationsPage = lazy(() => import('./pages/SupabaseNotificationsPage').then(module => ({ default: module.SupabaseNotificationsPage })));
const SupabaseReviewPage = lazy(() => import('./pages/SupabaseReviewPage').then(module => ({ default: module.SupabaseReviewPage })));

function LocalRoutes() {
  return <Routes>
    <Route path="/login" element={<LoginPage />} />
    <Route path="/register" element={<RegisterPage />} />
    <Route element={<MainLayout />}>
      <Route path="/" element={<CatalogPage />} />
      <Route path="/dishes/:id" element={<DishDetailsPage />} />
      <Route path="/map" element={<MapPage />} />
      <Route path="/messages" element={<MessagesPage />} />
      <Route path="/notifications" element={<NotificationsPage />} />
      <Route path="/profile" element={<ProfilePage />} />
      <Route path="/review/:id" element={<ReviewPage />} />
      <Route path="/dishes/:id/book" element={<BookingPage />} />
      <Route path="/my-bookings" element={<MyBookingsPage />} />
      <Route element={<RoleRoute allowedRole="cook" />}>
        <Route path="/orders" element={<OrdersPage />} />
        <Route path="/my-dishes" element={<MyDishesPage />} />
        <Route path="/my-dishes/new" element={<DishFormPage />} />
        <Route path="/my-dishes/:id/edit" element={<DishFormPage />} />
      </Route>
      <Route element={<RoleRoute allowedRole="moderator" />}>
        <Route path="/moderation" element={<ModerationPage />} />
        <Route path="/moderation/:id" element={<ModerationDetailsPage />} />
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Route>
  </Routes>;
}

function SupabaseRoutes() {
  return <Routes>
    <Route path="/login" element={<LoginPage />} />
    <Route path="/register" element={<RegisterPage />} />
    <Route path={authCallbackPath} element={<AuthCallbackPage />} />
    <Route element={<SupabaseLayout />}>
      <Route element={<SupabaseMapSessionProvider><Outlet /></SupabaseMapSessionProvider>}>
        <Route element={<SupabaseCatalogLayout />}>
          <Route path="/" element={<SupabaseCatalogPage />} />
          <Route path="/map" element={<SupabaseMapPage />} />
        </Route>
        <Route path="/dishes/:id" element={<SupabaseDishDetailsPage />} />
      </Route>
      <Route element={<RoleRoute />}>
        <Route path="/profile" element={<SupabaseAccountPage />} />
        <Route path="/messages" element={<Suspense fallback={<p role="status" className="panel">Завантажуємо повідомлення…</p>}><SupabaseMessagesPage /></Suspense>} />
        <Route path="/notifications" element={<Suspense fallback={<p role="status" className="panel">Завантажуємо сповіщення…</p>}><SupabaseNotificationsPage /></Suspense>} />
      </Route>
      <Route element={<RoleRoute allowedRole="buyer" />}>
        <Route element={<Suspense fallback={<p role="status" className="panel">Завантажуємо бронювання…</p>}><Outlet /></Suspense>}>
          <Route path="/dishes/:id/book" element={<SupabaseBookingPage />} />
          <Route path="/my-bookings" element={<SupabaseBookingHistoryPage role="buyer" />} />
        </Route>
        <Route path="/review/:id" element={<Suspense fallback={<p role="status" className="panel">Завантажуємо відгук…</p>}><SupabaseReviewPage /></Suspense>} />
      </Route>
      <Route element={<RoleRoute allowedRole="cook" />}>
        <Route element={<Suspense fallback={<p role="status" className="panel">Завантажуємо кабінет кухаря…</p>}><Outlet /></Suspense>}>
          <Route path="/my-dishes" element={<SupabaseMyDishesPage />} />
          <Route path="/my-dishes/new" element={<SupabaseCookDishFormPage />} />
          <Route path="/my-dishes/:id/edit" element={<SupabaseCookDishFormPage />} />
        </Route>
        <Route path="/orders" element={<Suspense fallback={<p role="status" className="panel">Завантажуємо замовлення…</p>}><SupabaseBookingHistoryPage role="cook" /></Suspense>} />
      </Route>
      <Route element={<RoleRoute allowedRole="moderator" />}>
        <Route element={<Suspense fallback={<p role="status" className="panel">Завантажуємо модерацію…</p>}><Outlet /></Suspense>}>
          <Route path="/moderation" element={<SupabaseModerationPage />} />
          <Route path="/moderation/:id" element={<SupabaseModerationDetailsPage />} />
        </Route>
      </Route>
      <Route path="*" element={<NotFoundPage />} />
    </Route>
  </Routes>;
}

export function AppRoutes({ mode }: { mode: DataMode }) {
  return mode === 'local' ? <LocalRoutes /> : <SupabaseRoutes />;
}

export const App: FC = () => {
  const mode = import.meta.env.VITE_DATA_MODE ?? 'local';
  if (mode !== 'local' && mode !== 'supabase') return <main className="mx-auto max-w-3xl px-5 py-8">
    <p className="panel" role="alert">Некоректна конфігурація VITE_DATA_MODE. Вкажіть local або supabase.</p>
  </main>;

  return <ThemeProvider mode={mode}>
    <AuthProvider mode={mode}>
      <BrowserRouter><AppRoutes mode={mode} /></BrowserRouter>
    </AuthProvider>
  </ThemeProvider>;
};

export default App;
