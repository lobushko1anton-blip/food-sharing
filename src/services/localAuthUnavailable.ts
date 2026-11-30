import type { authService as localAuthService } from './authService';

const unavailable = (): never => {
  throw new Error('Локальна авторизація недоступна в режимі Supabase.');
};

// Shared views still import helpers from legacy services. Those imports must never start local auth.
export const authService: typeof localAuthService = {
  getCurrentUser: unavailable,
  login: unavailable,
  register: unavailable,
  logout: unavailable,
  updateProfile: unavailable,
  getPublicDisplayNames: unavailable,
};
