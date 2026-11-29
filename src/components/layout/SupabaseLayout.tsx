import { Outlet } from 'react-router-dom';
import { PageLayout } from './MainLayout';

export function SupabaseLayout() {
  return <PageLayout><Outlet /></PageLayout>;
}
