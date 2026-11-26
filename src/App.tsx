import type { FC } from 'react';
import { BrowserRouter, Routes, Route } from 'react-router-dom';
import { ThemeProvider } from './context/ThemeContext';
import { AuthProvider } from './context/AuthContext';
import { MainLayout } from './components/layout/MainLayout';
import { RoleRoute } from './components/RoleRoute';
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

export const App: FC = () => {
  return (
    <ThemeProvider>
      <AuthProvider>
        <BrowserRouter>
          <Routes>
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
              <Route path="/orders" element={<RoleRoute allowedRole="cook"><OrdersPage /></RoleRoute>} />
              <Route path="/dishes/:id/book" element={<BookingPage />} />
              <Route path="/my-bookings" element={<MyBookingsPage />} />
              <Route
                path="/my-dishes"
                element={
                  <RoleRoute allowedRole="cook">
                    <MyDishesPage />
                  </RoleRoute>
                }
              />
              <Route
                path="/my-dishes/new"
                element={
                  <RoleRoute allowedRole="cook">
                    <DishFormPage />
                  </RoleRoute>
                }
              />
              <Route
                path="/my-dishes/:id/edit"
                element={
                  <RoleRoute allowedRole="cook">
                    <DishFormPage />
                  </RoleRoute>
                }
              />
              <Route
                path="/moderation"
                element={
                  <RoleRoute allowedRole="moderator">
                    <ModerationPage />
                  </RoleRoute>
                }
              />
              <Route
                path="/moderation/:id"
                element={
                  <RoleRoute allowedRole="moderator">
                    <ModerationDetailsPage />
                  </RoleRoute>
                }
              />
              <Route path="*" element={<NotFoundPage />} />
            </Route>
          </Routes>
        </BrowserRouter>
      </AuthProvider>
    </ThemeProvider>
  );
};

export default App;