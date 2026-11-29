import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { authService } from '../services/authService';
import type { SupabaseAuthState, supabaseAuthService } from '../services/supabaseAuthService';
import type { ProfileInput, RegisterPayload, User } from '../types/user';
import { authCallbackPath } from '../utils/authNavigation';

export type DataMode = 'local' | 'supabase';
type AuthState =
  | { status: 'loading' | 'unauthenticated'; user: null }
  | { status: 'authenticated'; user: User }
  | { status: 'error'; user: null; message: string };
type AuthResult = { status: 'success' } | { status: 'error'; message: string; code?: string };
type RegistrationResult = AuthResult | { status: 'confirmation_required' };

type AuthContextValue = AuthState & {
  mode: DataMode;
  logoutError: string | null;
  login: (email: string, password: string) => Promise<AuthResult>;
  register: (payload: RegisterPayload) => Promise<RegistrationResult>;
  logout: () => Promise<AuthResult>;
  updateProfile: (input: ProfileInput) => boolean;
  retrySession: () => void;
};

const AuthContext = createContext<AuthContextValue | undefined>(undefined);
const loading: AuthState = { status: 'loading', user: null };
const unauthenticated: AuthState = { status: 'unauthenticated', user: null };
const success = { status: 'success' } as const;
const moduleLoadError = { status: 'error', message: 'Не вдалося завантажити серверну авторизацію. Спробуйте ще раз.' } as const;

function LocalAuthProvider({ children }: { children: ReactNode }) {
  const [user, setUser] = useState(() => authService.getCurrentUser());
  const state: AuthState = user ? { status: 'authenticated', user } : unauthenticated;

  return <AuthContext.Provider value={{
    ...state,
    mode: 'local',
    logoutError: null,
    async login(email, password) {
      const account = authService.login(email, password);
      if (!account) return { status: 'error', code: 'invalid_credentials', message: 'Невірна електронна пошта або пароль.' };
      setUser(account);
      return success;
    },
    async register(payload) {
      const result = authService.register(payload);
      if (!result.ok || !result.user) return { status: 'error', message: result.error ?? 'Не вдалося зареєструватися.' };
      setUser(result.user);
      return success;
    },
    async logout() {
      authService.logout();
      setUser(null);
      return success;
    },
    updateProfile(input) {
      if (!user) return false;
      const next = authService.updateProfile(user, input);
      if (!next) return false;
      setUser(next);
      return true;
    },
    retrySession() {},
  }}>{children}</AuthContext.Provider>;
}

function fromSupabaseState(state: SupabaseAuthState): AuthState {
  switch (state.status) {
    case 'loading': return loading;
    case 'signed_out': return unauthenticated;
    case 'authenticated': return state;
    case 'error': return { status: 'error', user: null, message: state.message };
  }
}

function SupabaseAuthProvider({ children }: { children: ReactNode }) {
  const [state, setState] = useState<AuthState>(loading);
  const service = useRef<typeof supabaseAuthService | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [logoutFailure, setLogoutFailure] = useState<{ accountId: string | undefined } | null>(null);
  const pendingLogout = useRef<Promise<AuthResult> | null>(null);
  const [subscription, setSubscription] = useState(0);
  const revision = useRef(0);

  useEffect(() => {
    const current = ++revision.current;
    let unsubscribe: (() => void) | undefined;
    void import('../services/supabaseAuthService').then(({ supabaseAuthService }) => {
      if (revision.current !== current) return;
      service.current = supabaseAuthService;
      unsubscribe = supabaseAuthService.subscribe(next => {
        if (revision.current === current) setState(fromSupabaseState(next));
      });
    }).catch(() => {
      if (revision.current === current) setState({ ...moduleLoadError, user: null });
    });
    return () => {
      revision.current += 1;
      unsubscribe?.();
    };
  }, [subscription]);

  function retrySession() {
    revision.current += 1;
    setState(loading);
    setSubscription(value => value + 1);
  }

  return <AuthContext.Provider value={{
    ...(signingOut ? loading : state),
    mode: 'supabase',
    logoutError: !logoutFailure ? null : state.status === 'unauthenticated'
      ? 'Локальну сесію завершено. Сервер не підтвердив відкликання сесії.'
      : state.user?.id === logoutFailure.accountId ? 'Не вдалося вийти з акаунта. Спробуйте ще раз.' : null,
    // Only the verified subscription publishes a user. A finished form request may belong to an older session.
    async login(email, password) {
      setLogoutFailure(null);
      if (!service.current) return moduleLoadError;
      const result = await service.current.login(email, password);
      return result.status === 'authenticated' ? success : result;
    },
    async register(payload) {
      setLogoutFailure(null);
      if (!service.current) return moduleLoadError;
      const emailRedirectTo = new URL(authCallbackPath, window.location.origin).href;
      const result = await service.current.register(payload, { emailRedirectTo });
      if (result.status === 'confirmation_required') return { status: 'confirmation_required' };
      return result.status === 'authenticated' ? success : result;
    },
    logout() {
      if (pendingLogout.current) return pendingLogout.current;
      if (!service.current) return Promise.resolve(moduleLoadError);
      const accountId = state.user?.id;
      setLogoutFailure(null);
      setSigningOut(true);
      const request = service.current.logout().then(result => {
        if (result.status === 'error') {
          setLogoutFailure({ accountId });
          return result;
        }
        retrySession();
        return success;
      }).finally(() => {
        pendingLogout.current = null;
        setSigningOut(false);
      });
      pendingLogout.current = request;
      return request;
    },
    updateProfile: () => false,
    retrySession,
  }}>{children}</AuthContext.Provider>;
}

export function AuthProvider({ children, mode = 'local' }: { children: ReactNode; mode?: DataMode }) {
  return mode === 'supabase'
    ? <SupabaseAuthProvider>{children}</SupabaseAuthProvider>
    : <LocalAuthProvider>{children}</LocalAuthProvider>;
}

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth має використовуватися всередині AuthProvider');
  return context;
}
