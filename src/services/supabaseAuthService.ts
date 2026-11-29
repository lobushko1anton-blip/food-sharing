import { isAuthSessionMissingError, type AuthError, type AuthSession, type AuthUser, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';
import type { ProfileInput, ProfileLocation, RegisterPayload, User } from '../types/user';
import { normalizeAddressQuery } from '../utils/address';
import { getProfileErrors, isProfileLocation, profileName } from '../utils/profile';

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
export type ProfileSaveResult = { status: 'saved'; user: User } | { status: 'error'; message: string; user?: User } | { status: 'cancelled' };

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
type LoadedProfile = Authenticated & { publicProfile: ProfileRow; privateProfile: PrivateProfileRow };

const signedOut: SignedOut = { status: 'signed_out' };
const failure = (code: AuthFailure['code']): AuthFailure => ({ status: 'error', code, message: errorMessages[code] });
let profileWriteRevision = 0;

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

async function loadProfile(client: SupabaseClient, session: AuthSession, identity: AuthUser): Promise<LoadedProfile | AuthFailure> {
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
    publicProfile: profile,
    privateProfile: details,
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

async function loadAuthenticatedProfile(client: SupabaseClient, session: AuthSession, identity: AuthUser): Promise<Authenticated | AuthFailure> {
  const result = await loadProfile(client, session, identity);
  return result.status === 'authenticated' ? { status: 'authenticated', user: result.user } : result;
}

async function verifySession(client: SupabaseClient) {
  const { data: { session }, error } = await client.auth.getSession();
  if (error) return isMissingSession(error) ? signedOut : authFailure(error);
  if (!session) return signedOut;

  // getSession() supplies the token. Auth verifies the identity behind it.
  const { data, error: identityError } = await client.auth.getUser(session.access_token);
  if (identityError) return isMissingSession(identityError) ? signedOut : authFailure(identityError);
  return data.user ? { status: 'verified' as const, session, identity: data.user } : signedOut;
}

function restoreSession(): Promise<SupabaseSessionResult> {
  return withClient(async (client) => {
    const verified = await verifySession(client);
    return verified.status === 'verified' ? loadAuthenticatedProfile(client, verified.session, verified.identity) : verified;
  });
}

function privateProfileValues(bio: string, location: ProfileLocation | null | undefined): PrivateProfileRow {
  const address = location?.address;
  return {
    bio,
    address: typeof address === 'object' && address !== null
      ? { street: address.street, houseNumber: address.houseNumber, locality: address.locality, fullAddress: address.fullAddress }
      : address ?? null,
    latitude: location?.latitude ?? null,
    longitude: location?.longitude ?? null,
    location_source: location?.source ?? null,
    location_accuracy: location?.accuracy ?? null,
  };
}

const addressParts = ['street', 'houseNumber', 'locality', 'fullAddress'] as const;
// PostgreSQL may emit fewer digits for float8 in JSON. This tolerance is about 0.11 mm in latitude.
const COORDINATE_ROUNDTRIP_TOLERANCE = 1e-9;
const ACCURACY_ROUNDTRIP_TOLERANCE = 1e-6;

function addressesMatch(expected: unknown, actual: unknown): boolean {
  if (expected === null || actual === null) return expected === actual;
  if (typeof expected === 'string' && typeof actual === 'string') {
    return normalizeAddressQuery(expected) === normalizeAddressQuery(actual);
  }
  if (typeof expected !== 'object' || !expected || Array.isArray(expected)
    || typeof actual !== 'object' || !actual || Array.isArray(actual)) return false;

  const expectedFields = expected as Record<string, unknown>;
  const actualFields = actual as Record<string, unknown>;
  return addressParts.every(part => {
    const left = expectedFields[part] ?? '';
    const right = actualFields[part] ?? '';
    return typeof left === 'string' && typeof right === 'string' && normalizeAddressQuery(left) === normalizeAddressQuery(right);
  });
}

function numbersMatch(expected: number | null, actual: number | null, tolerance: number): boolean {
  if (expected === null || actual === null) return expected === actual;
  return Number.isFinite(actual) && Math.abs(expected - actual) <= tolerance;
}

function privateProfileMatches(expected: PrivateProfileRow, actual: PrivateProfileRow, allowRounding = false): boolean {
  const coordinateTolerance = allowRounding ? COORDINATE_ROUNDTRIP_TOLERANCE : 0;
  const accuracyTolerance = allowRounding ? ACCURACY_ROUNDTRIP_TOLERANCE : 0;
  return expected.bio === actual.bio && addressesMatch(expected.address, actual.address)
    && numbersMatch(expected.latitude, actual.latitude, coordinateTolerance)
    && numbersMatch(expected.longitude, actual.longitude, coordinateTolerance)
    && expected.location_source === actual.location_source
    && numbersMatch(expected.location_accuracy ?? null, actual.location_accuracy ?? null, accuracyTolerance);
}

async function updateOwnProfile(input: ProfileInput, original: User, signal: AbortSignal): Promise<ProfileSaveResult> {
  const validation = getProfileErrors(input);
  const invalid = validation.firstName ?? validation.bio ?? validation.location;
  if (invalid) return { status: 'error', message: invalid };

  const result = await withClient(async (client): Promise<ProfileSaveResult> => {
    const verified = await verifySession(client);
    if (signal.aborted) return { status: 'cancelled' };
    if (verified.status === 'error') return verified;
    if (verified.status !== 'verified' || verified.identity.id !== original.id) {
      return { status: 'error', message: 'Сесія профілю змінилася. Оновіть сторінку й повторіть дію.' };
    }

    const { session, identity } = verified;
    const authorization = `Bearer ${session.access_token}`;
    const firstName = input.firstName.trim();
    const lastName = input.lastName.trim();
    const oldName = profileName(original);
    const changeName = firstName !== oldName.firstName.trim() || lastName !== oldName.lastName.trim();
    const displayName = [firstName, lastName].filter(Boolean).join(' ');
    const privateValues = privateProfileValues(input.bio, input.profileLocation);
    const changePrivate = !privateProfileMatches(privateValues, privateProfileValues(original.bio ?? '', original.profileLocation));
    let nameWritten = false;
    let writeFailed = false;

    try {
      if (changeName) {
        const { data, error } = await client.from('profiles')
          .update({ first_name: firstName, last_name: lastName || null, display_name: displayName })
          .eq('id', identity.id).select('id').setHeader('Authorization', authorization).abortSignal(signal).maybeSingle();
        nameWritten = !error && data?.id === identity.id;
        writeFailed = !nameWritten;
      }
      if (changePrivate && !writeFailed && !signal.aborted) {
        const { data, error } = await client.from('profile_private')
          .update(privateValues).eq('user_id', identity.id).select('user_id')
          .setHeader('Authorization', authorization).abortSignal(signal).maybeSingle();
        writeFailed = Boolean(error || data?.user_id !== identity.id);
      }
    } catch {
      writeFailed = true;
    } finally {
      if (changeName || changePrivate) profileWriteRevision += 1;
    }

    if (signal.aborted) return { status: 'cancelled' };
    const refreshed = await loadProfile(client, session, identity).catch(() => failure('profile_unavailable'));
    if (signal.aborted) return { status: 'cancelled' };
    if (refreshed.status !== 'authenticated') {
      return { status: 'error', message: 'Не вдалося перевірити результат збереження. Оновіть сторінку, щоб перевірити профіль.' };
    }

    const { user, publicProfile, privateProfile } = refreshed;
    const nameMatches = publicProfile.first_name.trim() === firstName && (publicProfile.last_name ?? '').trim() === lastName
      && publicProfile.display_name.trim() === displayName;
    if (writeFailed) {
      const message = nameWritten && nameMatches ? 'Ім’я та прізвище збережено. Збереження приватних даних не підтверджено. Перевірте поля та повторіть спробу.'
        : 'Не вдалося підтвердити збереження профілю. Перевірте поля та повторіть спробу.';
      return { status: 'error', message, user };
    }
    if ((changeName && !nameMatches) || (changePrivate && (!privateProfileMatches(privateValues, privateProfile, true)
      || (input.profileLocation !== null && !user.profileLocation)))) {
      return { status: 'error', message: 'Значення на сервері відрізняються від надісланих. Перевірте поля та повторіть спробу.', user };
    }
    return { status: 'saved', user };
  });
  return signal.aborted ? { status: 'cancelled' } : result;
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
      let state: SupabaseSessionResult;
      let readRevision: number;
      do {
        readRevision = profileWriteRevision;
        state = await restoreSession();
      } while (subscribed && current === revision && state.status === 'authenticated' && readRevision !== profileWriteRevision);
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
      if (data.session) return loadAuthenticatedProfile(client, data.session, data.session.user);
      return data.user ? { status: 'confirmation_required', email } : failure('auth_error');
    });
  },

  async login(email: string, password: string): Promise<Authenticated | AuthFailure> {
    return withClient(async (client) => {
      const { data, error } = await client.auth.signInWithPassword({ email: email.trim().toLowerCase(), password });
      if (error) return authFailure(error);
      return data.session ? loadAuthenticatedProfile(client, data.session, data.session.user) : failure('auth_error');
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
  updateOwnProfile,
  subscribe,
};
