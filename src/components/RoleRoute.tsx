import { Fragment, type ReactNode } from 'react';
import { Navigate, Outlet, useLocation } from 'react-router-dom';
import { useAuth } from '../context/AuthContext';
import type { UserRole } from '../types/user';
import { AuthSessionNotice } from './auth/AuthSessionNotice';

interface RoleRouteProps {
  allowedRole?: UserRole;
  children?: ReactNode;
}

export function RoleRoute({ allowedRole, children }: RoleRouteProps) {
  const { mode, status, user } = useAuth();
  const { pathname, search } = useLocation();

  if (status === 'loading' || status === 'error') return <div className="panel"><AuthSessionNotice /></div>;

  if (!user) {
    return <Navigate to="/login" replace state={mode === 'supabase' ? { from: pathname + search } : undefined} />;
  }

  if (allowedRole && user.role !== allowedRole) {
    return mode === 'local' ? <Navigate to="/" replace /> : <section className="panel">
      <h1 className="text-xl font-semibold">Доступ обмежено</h1>
      <p className="page-subtitle mt-1">Цей розділ недоступний для вашої ролі.</p>
    </section>;
  }

  return <Fragment key={mode === 'supabase' ? user.id : 'local'}>{children ?? <Outlet />}</Fragment>;
}
