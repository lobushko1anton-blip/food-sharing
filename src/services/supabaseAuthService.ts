import { isAuthSessionMissingError, type AuthError, type AuthSession, type AuthUser, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';
import type { RegisterPayload, User } from '../types/user';
import { isProfileLocation } from '../utils/profile';

const errorMessages = {
  invalid_input: 'Перевірте ім’я, електронну пошту та пароль. Паролі мають збігатися й містити щонайменше 6 символів.',
  invalid_role: 'Для реєстрації оберіть роль покупця або продавця.',
  invalid_credentials: 'Невірна електронна пошта або пароль.',
  email_not_confirmed: 'Підтвердьте електронну пошту за посиланням у листі.',
  weak_password: 'Оберіть пароль, який відповідає вимогам безпеки.',
  rate_limited: 'Забагато спроб. Спробуйте пізніше.',
  configuration_error: 'Supabase не налаштовано. Перевірте URL проєкту й публічний ключ.',
  auth_error: 'Не вдалося завершити дію з обліковим записом. Спробуйте ще раз.',
  profile_unavailable: 'Не вдалося завантажити профіль. Спробуйте ще раз.',
  role_unavailable: 'Не вдалося підтвердити роль користувача. Спробуйте ще раз.',
} as const;

type AuthFailure = { status: 'error'; code: keyof typeof errorMessages; message: string };
type Authenticated = { status: 'authenticated'; user: User };
type SignedOut = { status: 'signed_out' };

export type SupabaseSessionResult = Authenticated | SignedOut | AuthFailure;
export type SupabaseRegistrationResult = Authenticated | { status: 'confirmation_required'; email: string } | AuthFailure;
export type SupabaseAuthState = { status: 'loading' } | SupabaseSessionResult;

type ProfileRow = {
  first_name: string;
  last_name: string | null;
  display_name: string;
  avatar_url: string | null;
};

type PrivateProfileRow = {
  bio: string;
  address: unknown;
  latitude: number | null;
  longitude: number | null;
  location_source: string | null;
  location_accuracy: number | null;
};

const signedOut: SignedOut = { status: 'signed_out' };
const failure = (code: AuthFailure['code']): AuthFailure => ({ status: 'error', code, message: errorMessages[code] });

function authFailure(error: AuthError): AuthFailure {
  switch (error.code) {
    case 'invalid_credentials':
      return failure('invalid_credentials');
    case 'email_not_confirmed':
      return failure('email_not_confirmed');
    case 'weak_password':
      return failure('weak_password');
    case 'over_request_rate_limit':
    case 'over_email_send_rate_limit':
      return failure('rate_limited');
    default:
      return failure(error.status === 429 ? 'rate_limited' : 'auth_error');
  }
}

function isMissingSession(error: AuthError): boolean {
  return isAuthSessionMissingError(error) || error.code === 'session_not_found'
    || error.code === 'refresh_token_not_found' || error.code === 'refresh_token_already_used';
}

async function withClient<T>(run: (client: SupabaseClient) => Promise<T>): Promise<T | AuthFailure> {
  let client: SupabaseClient;
  try {
    client = getSupabaseClient();
  } catch {
    return failure('configuration_error');
  }

  try {
    return await run(client);
  } catch {
    return failure('auth_error');
  }
}

async function loadProfile(client: SupabaseClient, session: AuthSession, identity: AuthUser): Promise<Authenticated | AuthFailure> {
  if (!identity.email) return failure('profile_unavailable');

  // Keep the role and both profile reads on the same session snapshot.
  const authorization = `Bearer ${session.access_token}`;
  const [roleResult, publicResult, privateResult] = await Promise.all([
    client.rpc('get_my_role').setHeader('Authorization', authorization),
    client.from('profiles')
      .select('first_name,last_name,display_name,avatar_url')
      .eq('id', identity.id)
      .maybeSingle()
      .setHeader('Authorization', authorization)
      .overrideTypes<ProfileRow, { merge: false }>(),
    client.from('profile_private')
      .select('bio,address,latitude,longitude,location_source,location_accuracy')
      .eq('user_id', identity.id)
      .maybeSingle()
      .setHeader('Authorization', authorization)
      .overrideTypes<PrivateProfileRow, { merge: false }>(),
  ]);

  const role: unknown = roleResult.data;
  if (roleResult.error || (role !== 'buyer' && role !== 'cook' && role !== 'moderator')) {
    return failure('role_unavailable');
  }

  const profile = publicResult.data;
  const details = privateResult.data;
  if (publicResult.error || privateResult.error || !profile || !details) return failure('profile_unavailable');

  const location = {
    address: details.address,
    latitude: details.latitude,
    longitude: details.longitude,
    source: details.location_source,
    accuracy: details.location_accuracy ?? undefined,
  };
  return {
    status: 'authenticated',
    user: {
      id: identity.id,
      email: identity.email,
      role,
      name: profile.display_name,
      firstName: profile.first_name,
      lastName: profile.last_name ?? undefined,
      avatarUrl: profile.avatar_url ?? undefined,
      bio: details.bio,
      profileLocation: isProfileLocation(location) ? location : null,
      district: '',
    },
  };
}

function restoreSession(): Promise<SupabaseSessionResult> {
  return withClient(async (client) => {
    const { data: { session }, error } = await client.auth.getSession();
    if (error) return isMissingSession(error) ? signedOut : authFailure(error);
    if (!session) return signedOut;

    // getSession() supplies the token. Auth verifies the identity behind it.
    const { data, error: identityError } = await client.auth.getUser(session.access_token);
    if (identityError) return isMissingSession(identityError) ? signedOut : authFailure(identityError);
    return data.user ? loadProfile(client, session, data.user) : signedOut;
  });
}

function subscribe(onChange: (state: SupabaseAuthState) => void): () => void {
  onChange({ status: 'loading' });
  let client: SupabaseClient;
  try {
    client = getSupabaseClient();
  } catch {
    onChange(failure('configuration_error'));
    return () => {};
  }

  let subscribed = true;
  let revision = 0;
  let verifiedUserId: string | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
    if (!subscribed) return;
    const current = ++revision;
    clearTimeout(timer);
    if (event === 'SIGNED_OUT') {
      verifiedUserId = undefined;
      onChange(signedOut);
      return;
    }
    if (event !== 'INITIAL_SESSION' && (!session || session.user.id !== verifiedUserId)) {
      verifiedUserId = undefined;
      onChange({ status: 'loading' });
    }
    // Leave the SDK callback before reading Auth or PostgREST.
    timer = setTimeout(async () => {
      const state = await restoreSession();
      if (subscribed && current === revision) {
        verifiedUserId = state.status === 'authenticated' ? state.user.id : undefined;
        onChange(state);
      }
    }, 0);
  });

  return () => {
    subscribed = false;
    clearTimeout(timer);
    subscription.unsubscribe();
  };
}

export const supabaseAuthService = {
  async register(payload: RegisterPayload, options?: { emailRedirectTo?: string }): Promise<SupabaseRegistrationResult> {
    const name = payload.name.trim();
    const email = payload.email.trim().toLowerCase();
    if (payload.role !== 'buyer' && payload.role !== 'cook') return failure('invalid_role');
    if (!name || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
        payload.password.length < 6 || payload.password !== payload.confirmPassword) {
      return failure('invalid_input');
    }

    return withClient(async (client) => {
      const { data, error } = await client.auth.signUp({
        email,
        password: payload.password,
        options: {
          data: { name, role: payload.role },
          emailRedirectTo: options?.emailRedirectTo,
        },
      });
      if (error) return authFailure(error);
      if (data.session) return loadProfile(client, data.session, data.session.user);
      return data.user ? { status: 'confirmation_required', email } : failure('auth_error');
    });
  },

  async login(email: string, password: string): Promise<Authenticated | AuthFailure> {
    return withClient(async (client) => {
      const { data, error } = await client.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
      if (error) return authFailure(error);
      return data.session ? loadProfile(client, data.session, data.session.user) : failure('auth_error');
    });
  },

  async logout(): Promise<SignedOut | AuthFailure> {
    return withClient(async (client) => {
      const { error } = await client.auth.signOut({ scope: 'local' });
      return error && !isMissingSession(error) ? authFailure(error) : signedOut;
    });
  },

  restoreSession,
  getCurrentUser: restoreSession,
  subscribe,
};
