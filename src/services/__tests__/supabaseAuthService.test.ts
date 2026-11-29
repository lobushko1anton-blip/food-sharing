import { AuthApiError, AuthSessionMissingError, type AuthChangeEvent, type SupabaseClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { getSupabaseClient } from '../../lib/supabase';
import type { RegisterPayload } from '../../types/user';
import { supabaseAuthService } from '../supabaseAuthService';

vi.mock('../../lib/supabase', () => ({ getSupabaseClient: vi.fn() }));

const registration: RegisterPayload = {
  name: '  Марія Савченко  ',
  email: '  MARIA@example.test ',
  password: 'fixture-password',
  confirmPassword: 'fixture-password',
  role: 'cook',
};
const identity = {
  id: '00000000-0000-4000-8000-000000000001',
  email: 'maria@example.test',
  user_metadata: { role: 'moderator', name: 'Ім’я з метаданих' },
};
const session = { access_token: 'fixture-access-token', user: identity };
const profile = { first_name: 'Марія', last_name: 'Савченко', display_name: 'Марія Савченко', avatar_url: 'https://example.test/avatar.png' };
const details = {
  bio: 'Перший рядок\nДругий рядок',
  address: { street: 'Сумська', houseNumber: '45', locality: 'Харків' },
  latitude: 50.1,
  longitude: 36.2,
  location_source: 'gps',
  location_accuracy: 12,
};

function profileQuery() {
  const query = {
    select: vi.fn(),
    eq: vi.fn(),
    maybeSingle: vi.fn(),
    setHeader: vi.fn(),
    overrideTypes: vi.fn(),
  };
  query.select.mockReturnValue(query);
  query.eq.mockReturnValue(query);
  query.maybeSingle.mockReturnValue(query);
  query.setHeader.mockReturnValue(query);
  return query;
}

function mockClient() {
  const publicQuery = profileQuery();
  publicQuery.overrideTypes.mockResolvedValue({ data: profile, error: null });
  const privateQuery = profileQuery();
  privateQuery.overrideTypes.mockResolvedValue({ data: details, error: null });
  const roleHeader = vi.fn().mockResolvedValue({ data: 'cook', error: null });
  const unsubscribe = vi.fn();
  let listener: ((event: AuthChangeEvent, activeSession: typeof session | null) => void) | undefined;
  const client = {
    auth: {
      signUp: vi.fn().mockResolvedValue({ data: { user: identity, session: null }, error: null }),
      signInWithPassword: vi.fn().mockResolvedValue({ data: { user: identity, session }, error: null }),
      signOut: vi.fn().mockResolvedValue({ error: null }),
      getSession: vi.fn().mockResolvedValue({ data: { session }, error: null }),
      getUser: vi.fn().mockResolvedValue({ data: { user: identity }, error: null }),
      onAuthStateChange: vi.fn((callback: NonNullable<typeof listener>) => {
        listener = callback;
        return { data: { subscription: { unsubscribe } } };
      }),
    },
    from: vi.fn((table: string) => {
      if (table === 'profiles') return publicQuery;
      if (table === 'profile_private') return privateQuery;
      throw new Error('Unexpected table');
    }),
    rpc: vi.fn().mockReturnValue({ setHeader: roleHeader }),
  };
  vi.mocked(getSupabaseClient).mockReturnValue(client as unknown as SupabaseClient);
  return { ...client, publicQuery, privateQuery, roleHeader, unsubscribe,
    emit: (event: AuthChangeEvent, activeSession: typeof session | null = session) => listener?.(event, activeSession) };
}

let mock: ReturnType<typeof mockClient>;
beforeEach(() => {
  vi.resetAllMocks();
  mock = mockClient();
});
afterEach(() => vi.useRealTimers());

describe('supabaseAuthService', () => {
  it.each(['buyer', 'cook'] as const)('передає роль %s та очікує підтвердження, якщо сесії ще немає', async (role) => {
    const emailRedirectTo = 'https://example.test/auth/confirm';
    const result = await supabaseAuthService.register({ ...registration, role }, { emailRedirectTo });

    expect(mock.auth.signUp).toHaveBeenCalledWith({
      email: identity.email,
      password: registration.password,
      options: { data: { name: 'Марія Савченко', role }, emailRedirectTo },
    });
    expect(result).toEqual({ status: 'confirmation_required', email: identity.email });
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('завантажує профіль одразу, коли реєстрація повернула сесію', async () => {
    mock.auth.signUp.mockResolvedValue({ data: { user: identity, session }, error: null });
    expect(await supabaseAuthService.register(registration)).toMatchObject({
      status: 'authenticated', user: { id: identity.id, role: 'cook' },
    });
    expect(mock.rpc).toHaveBeenCalledWith('get_my_role');
  });

  it('блокує реєстрацію модератора й невідповідні паролі до звернення до Supabase', async () => {
    const invalid = { ...registration, role: 'moderator' } as unknown as RegisterPayload;
    expect(await supabaseAuthService.register(invalid)).toMatchObject({ status: 'error', code: 'invalid_role' });
    expect(await supabaseAuthService.register({ ...registration, confirmPassword: 'different' }))
      .toMatchObject({ status: 'error', code: 'invalid_input' });
    expect(mock.auth.signUp).not.toHaveBeenCalled();
  });

  it('формує сумісний профіль із двох таблиць та ігнорує роль і ім’я з метаданих', async () => {
    const result = await supabaseAuthService.login(registration.email, registration.password);
    expect(result).toEqual({
      status: 'authenticated',
      user: {
        id: identity.id,
        email: identity.email,
        name: profile.display_name,
        firstName: profile.first_name,
        lastName: profile.last_name,
        avatarUrl: profile.avatar_url,
        bio: details.bio,
        district: '',
        role: 'cook',
        profileLocation: { address: details.address, latitude: 50.1, longitude: 36.2, source: 'gps', accuracy: 12 },
      },
    });
    expect(mock.auth.signInWithPassword).toHaveBeenCalledWith({ email: identity.email, password: registration.password });
    expect(mock.publicQuery.eq).toHaveBeenCalledWith('id', identity.id);
    expect(mock.privateQuery.eq).toHaveBeenCalledWith('user_id', identity.id);
    for (const query of [mock.roleHeader, mock.publicQuery.setHeader, mock.privateQuery.setHeader]) {
      expect(query).toHaveBeenCalledWith('Authorization', 'Bearer ' + session.access_token);
    }
  });

  it.each(['invalid_credentials', 'email_not_confirmed'] as const)('повертає зрозумілу помилку входу %s', async (code) => {
    mock.auth.signInWithPassword.mockResolvedValue({
      data: { user: null, session: null },
      error: new AuthApiError('Raw SDK details', 400, code),
    });
    const result = await supabaseAuthService.login(identity.email, registration.password);
    expect(result).toMatchObject({ status: 'error', code, message: expect.any(String) });
    expect(JSON.stringify(result)).not.toContain('Raw SDK details');
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it('сприймає відсутню сесію як вихід без запиту профілю', async () => {
    mock.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    expect(await supabaseAuthService.restoreSession()).toEqual({ status: 'signed_out' });
    expect(mock.auth.getUser).not.toHaveBeenCalled();
    expect(mock.from).not.toHaveBeenCalled();
  });

  it('перевіряє ідентичність відновленої сесії та приймає роль модератора з RPC', async () => {
    mock.roleHeader.mockResolvedValue({ data: 'moderator', error: null });
    mock.privateQuery.overrideTypes.mockResolvedValue({ data: { ...details, latitude: null }, error: null });
    expect(await supabaseAuthService.getCurrentUser()).toMatchObject({
      status: 'authenticated', user: { role: 'moderator', profileLocation: null },
    });
    expect(mock.auth.getUser).toHaveBeenCalledWith(session.access_token);
  });

  it('відрізняє втрату сесії від збою відновлення', async () => {
    mock.auth.getUser
      .mockResolvedValueOnce({ data: { user: null }, error: new AuthSessionMissingError() })
      .mockRejectedValueOnce(new Error('Network'));
    expect(await supabaseAuthService.restoreSession()).toEqual({ status: 'signed_out' });
    expect(await supabaseAuthService.restoreSession()).toMatchObject({ status: 'error', code: 'auth_error' });
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it.each([null, 'administrator'] as const)('блокує вхід у застосунок без допустимої серверної ролі (%s)', async (role) => {
    mock.roleHeader.mockResolvedValue({ data: role, error: null });
    expect(await supabaseAuthService.restoreSession()).toMatchObject({ status: 'error', code: 'role_unavailable' });
  });

  it('окремо повідомляє про збій RPC ролі і відсутній приватний профіль', async () => {
    mock.roleHeader.mockResolvedValueOnce({ data: null, error: { code: '42501' } });
    expect(await supabaseAuthService.restoreSession()).toMatchObject({ status: 'error', code: 'role_unavailable' });
    mock.privateQuery.overrideTypes.mockResolvedValue({ data: null, error: null });
    expect(await supabaseAuthService.restoreSession()).toMatchObject({ status: 'error', code: 'profile_unavailable' });
  });

  it('завершує поточну сесію через SDK і не видає збій виходу за успіх', async () => {
    mock.auth.signOut.mockResolvedValueOnce({ error: null })
      .mockResolvedValueOnce({ error: new AuthApiError('Network', 503, undefined) });
    expect(await supabaseAuthService.logout()).toEqual({ status: 'signed_out' });
    expect(mock.auth.signOut).toHaveBeenCalledWith({ scope: 'local' });
    expect(await supabaseAuthService.logout()).toMatchObject({ status: 'error', code: 'auth_error' });
  });

  it('обробляє неналаштований клієнт для відновлення і підписки', async () => {
    vi.mocked(getSupabaseClient).mockImplementation(() => { throw new Error('Missing config'); });
    expect(await supabaseAuthService.restoreSession()).toMatchObject({ status: 'error', code: 'configuration_error' });

    const onState = vi.fn();
    const stop = supabaseAuthService.subscribe(onState);
    expect(onState).toHaveBeenNthCalledWith(1, { status: 'loading' });
    expect(onState).toHaveBeenNthCalledWith(2, expect.objectContaining({ status: 'error', code: 'configuration_error' }));
    expect(mock.auth.onAuthStateChange).not.toHaveBeenCalled();
    stop();
  });

  it('після завантаження публікує стан сесії та відписується від SDK', async () => {
    vi.useFakeTimers();
    const onState = vi.fn();
    const stop = supabaseAuthService.subscribe(onState);
    expect(onState.mock.calls).toEqual([[{ status: 'loading' }]]);

    mock.emit('INITIAL_SESSION');
    expect(mock.auth.getSession).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'authenticated' }));

    mock.emit('SIGNED_OUT');
    await vi.runAllTimersAsync();
    expect(onState).toHaveBeenLastCalledWith({ status: 'signed_out' });
    stop();
    mock.emit('SIGNED_IN');
    await vi.runAllTimersAsync();
    expect(onState).toHaveBeenCalledTimes(3);
    expect(mock.unsubscribe).toHaveBeenCalledOnce();
  });

  it('ігнорує запізнілий результат відновлення після виходу', async () => {
    vi.useFakeTimers();
    let resolveSession!: (value: { data: { session: typeof session }; error: null }) => void;
    mock.auth.getSession.mockReturnValue(new Promise(resolve => { resolveSession = resolve; }));
    const onState = vi.fn();
    const stop = supabaseAuthService.subscribe(onState);
    mock.emit('INITIAL_SESSION');
    await vi.runAllTimersAsync();
    mock.emit('SIGNED_OUT');
    await vi.runAllTimersAsync();
    resolveSession({ data: { session }, error: null });
    await vi.runAllTimersAsync();

    expect(onState.mock.calls).toEqual([[{ status: 'loading' }], [{ status: 'signed_out' }]]);
    stop();
  });

  it('прибирає старий профіль одразу при зміні UUID і відкидає запізнілу перевірку', async () => {
    vi.useFakeTimers();
    const onState = vi.fn();
    const stop = supabaseAuthService.subscribe(onState);
    mock.emit('INITIAL_SESSION');
    await vi.runAllTimersAsync();
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'authenticated', user: expect.objectContaining({ id: identity.id }) }));

    let release!: (result: { data: string; error: null }) => void;
    mock.roleHeader.mockReturnValueOnce(new Promise(resolve => { release = resolve; }));
    mock.emit('TOKEN_REFRESHED');
    expect(onState).toHaveBeenCalledTimes(2);
    await vi.runAllTimersAsync();

    const other = { ...identity, id: '00000000-0000-4000-8000-000000000002', email: 'other@example.test' };
    const nextSession = { user: other, access_token: 'second-fixture-token' };
    mock.auth.getSession.mockResolvedValue({ data: { session: nextSession }, error: null });
    mock.auth.getUser.mockResolvedValue({ data: { user: other }, error: null });
    mock.roleHeader.mockResolvedValue({ data: 'buyer', error: null });
    mock.emit('SIGNED_IN', nextSession);
    expect(onState).toHaveBeenLastCalledWith({ status: 'loading' });
    await vi.runAllTimersAsync();
    expect(onState).toHaveBeenLastCalledWith(expect.objectContaining({ status: 'authenticated', user: expect.objectContaining({ id: other.id, role: 'buyer' }) }));
    release({ data: 'cook', error: null });
    await vi.runAllTimersAsync();
    expect(onState).toHaveBeenCalledTimes(4);
    stop();
  });
});
