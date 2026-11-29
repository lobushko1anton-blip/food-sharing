import { isAuthSessionMissingError, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';

const messages = {
  unauthenticated: 'Увійдіть, щоб переглянути повідомлення та сповіщення.',
  account_changed: 'Обліковий запис змінився. Повторіть дію в потрібному акаунті.',
  forbidden: 'Ця дія або розмова вам недоступна.',
  invalid_input: 'Перевірте дані запиту. Повідомлення має містити від 1 до 1000 символів.',
  idempotency_conflict: 'Цей запит уже використано для іншого повідомлення.',
  network_error: 'Не вдалося отримати відповідь сервера. Повторіть ту саму дію.',
  configuration_error: 'Supabase не налаштовано для роботи з повідомленнями.',
  unexpected_error: 'Не вдалося виконати дію з повідомленнями або сповіщеннями.',
};

export class SupabaseCommunicationError extends Error {
  constructor(readonly code: keyof typeof messages, readonly outcomeUnknown = false) {
    super(messages[code]);
    this.name = 'SupabaseCommunicationError';
  }
}

type Result<T> = { data: T | null; error: unknown; status?: number };
type RequestContext = { client: SupabaseClient; authorization: string; accountId: string };
export type CommunicationPage = { offset?: number; limit?: number };
export type CommunicationRequestOptions = { accountId?: string; signal?: AbortSignal };

function requestError(cause: unknown, status: number | undefined, write: boolean) {
  const error = (cause ?? {}) as { code?: string; message?: string; status?: number; name?: string };
  const http = status ?? error.status;
  if (http === 401 || isAuthSessionMissingError(cause)
    || ['PGRST301', 'session_not_found', 'refresh_token_not_found', 'refresh_token_already_used'].includes(error.code ?? '')) {
    return new SupabaseCommunicationError('unauthenticated');
  }
  if (http === 403 || error.code === '42501') return new SupabaseCommunicationError('forbidden');
  if (error.code === '22023' && error.message === 'Request UUID is already used for a different message') {
    return new SupabaseCommunicationError('idempotency_conflict');
  }
  if (error.code?.startsWith('22') || error.code === '23514') return new SupabaseCommunicationError('invalid_input');
  if (http === 0 || (http !== undefined && http >= 500) || cause instanceof TypeError
    || ['AbortError', 'TimeoutError', 'AuthRetryableFetchError'].includes(error.name ?? '')) {
    return new SupabaseCommunicationError('network_error', write);
  }
  return new SupabaseCommunicationError('unexpected_error', write);
}

export async function communicationQuery<T>(run: () => PromiseLike<Result<T>>, write = false): Promise<T | null> {
  let result: Result<T>;
  try {
    result = await run();
  } catch (cause) {
    throw requestError(cause, undefined, write);
  }
  if (result.error) throw requestError(result.error, result.status, write);
  return result.data;
}

export function requireCommunicationResult<T>(result: T | null, write = false): T {
  if (result === null) throw new SupabaseCommunicationError('unexpected_error', write);
  return result;
}

export function requireCommunicationId(id: string): void {
  if (!id.trim()) throw new SupabaseCommunicationError('invalid_input');
}

export function communicationRange({ offset = 0, limit = 50 }: CommunicationPage): [number, number] {
  const last = offset + limit - 1;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit)
    || limit < 1 || limit > 100 || !Number.isSafeInteger(last)) {
    throw new SupabaseCommunicationError('invalid_input');
  }
  return [offset, last];
}

async function currentSession(client: SupabaseClient) {
  const result = await communicationQuery<{ session: Session | null }>(() => client.auth.getSession());
  return result?.session ?? null;
}

export function createCommunicationRequest(getClient: () => SupabaseClient = getSupabaseClient) {
  return async function withSession<T>(
    run: (context: RequestContext) => Promise<T>,
    { write = false, accountId, signal }: CommunicationRequestOptions & { write?: boolean } = {},
  ): Promise<T> {
    signal?.throwIfAborted();
    let client: SupabaseClient;
    try {
      client = getClient();
    } catch {
      throw new SupabaseCommunicationError('configuration_error');
    }
    const session = await currentSession(client);
    signal?.throwIfAborted();
    if (!session) throw new SupabaseCommunicationError('unauthenticated');
    if (accountId !== undefined && accountId !== session.user.id) {
      throw new SupabaseCommunicationError('account_changed');
    }
    // Pin the bearer to this account, including when the SDK resolves a query after an auth change.
    const result = await run({
      client, accountId: session.user.id, authorization: `Bearer ${session.access_token}`,
    });
    signal?.throwIfAborted();
    let latest: Session | null;
    try {
      latest = await currentSession(client);
    } catch (error) {
      if (error instanceof SupabaseCommunicationError) throw new SupabaseCommunicationError(error.code, write);
      throw error;
    }
    signal?.throwIfAborted();
    if (latest?.user.id !== session.user.id) throw new SupabaseCommunicationError('account_changed', write);
    return result;
  };
}
