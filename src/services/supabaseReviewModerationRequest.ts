import { isAuthSessionMissingError, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';

const messages = {
  unauthenticated: 'Увійдіть, щоб виконати цю дію.',
  account_changed: 'Обліковий запис змінився. Поверніться до акаунта, з якого почали дію.',
  forbidden: 'У вас немає прав для цієї дії.',
  not_found: 'Запис не знайдено або він недоступний.',
  invalid_input: 'Перевірте введені дані.',
  booking_not_received: 'Залишити відгук можна після отримання страви.',
  review_already_exists: 'Для цього бронювання вже є відгук з іншими оцінками або текстом.',
  idempotency_conflict: 'Цей UUID уже використано для іншого рішення модерації.',
  stale_submission: 'Оголошення подано повторно. Перегляньте нове подання перед ухваленням рішення.',
  dish_status_changed: 'Статус оголошення змінився. Оновіть дані модерації.',
  dish_unavailable: 'Оголошення недоступне для цієї дії.',
  dish_incomplete: 'Оголошення не готове до публікації. Перевірте дані, кількість порцій, координати, строк придатності й підтверджені фото.',
  previous_decision: 'Це рішення вже зафіксовано для попереднього стану оголошення.',
  network_error: 'Не вдалося отримати відповідь сервера. Для повтору використайте той самий запит.',
  configuration_error: 'Supabase не налаштовано.',
  unexpected_error: 'Не вдалося виконати операцію.',
};

export class SupabaseReviewModerationError extends Error {
  constructor(readonly code: keyof typeof messages, readonly outcomeUnknown = false) {
    super(messages[code]);
    this.name = 'SupabaseReviewModerationError';
  }
}

const serverErrors: ReadonlyMap<string, keyof typeof messages> = new Map([
  ['23514:Only received bookings can be reviewed', 'booking_not_received'],
  ['23505:This booking already has a different review', 'review_already_exists'],
  ['22023:Request UUID is already used for a different moderation decision', 'idempotency_conflict'],
  ['23514:Dish submission has changed', 'stale_submission'],
  ['23514:Dish is incomplete, expired or has unconfirmed photos', 'dish_incomplete'],
  ['23514:Decision already recorded for a previous dish state', 'previous_decision'],
  ['42501:Dish is unavailable for this operation', 'dish_unavailable'],
]);

type Result<T> = { data: T | null; error: unknown; status?: number };
type Query<T> = PromiseLike<Result<T>> & { setHeader(name: string, value: string): PromiseLike<Result<T>> };
export type ReviewModerationPage = { offset?: number; limit?: number };

function requestError(cause: unknown, status: number | undefined, write: boolean) {
  const error = (cause ?? {}) as { code?: string; message?: string; status?: number; name?: string };
  const http = status ?? error.status;
  const mapped = serverErrors.get(`${error.code}:${error.message}`);
  if (mapped) return new SupabaseReviewModerationError(mapped);
  if (http === 401 || isAuthSessionMissingError(cause)
    || ['PGRST301', 'PGRST303', 'session_not_found', 'refresh_token_not_found', 'refresh_token_already_used'].includes(error.code ?? '')) {
    return new SupabaseReviewModerationError('unauthenticated');
  }
  if (http === 403 || error.code === '42501') return new SupabaseReviewModerationError('forbidden');
  if (error.code?.startsWith('22') || error.code === '23514') return new SupabaseReviewModerationError('invalid_input');
  if (http === 0 || (http !== undefined && http >= 500) || cause instanceof TypeError
    || ['AbortError', 'TimeoutError', 'AuthRetryableFetchError'].includes(error.name ?? '')) {
    return new SupabaseReviewModerationError('network_error', write);
  }
  return new SupabaseReviewModerationError('unexpected_error', write);
}

async function runQuery<T>(run: () => PromiseLike<Result<T>>, write = false): Promise<T | null> {
  let result: Result<T>;
  try {
    result = await run();
  } catch (cause) {
    throw requestError(cause, undefined, write);
  }
  if (result.error) throw requestError(result.error, result.status, write);
  return result.data;
}

export function requireResult<T>(result: T | null, write = false): T {
  if (result === null) throw new SupabaseReviewModerationError('unexpected_error', write);
  return result;
}

export function requireId(id: string): void {
  if (!id.trim() || id.includes('\0')) throw new SupabaseReviewModerationError('invalid_input');
}

export function requireUuid(id: string): void {
  if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new SupabaseReviewModerationError('invalid_input');
  }
}

export function pageRange({ offset = 0, limit = 50 }: ReviewModerationPage): [number, number] {
  const last = offset + limit - 1;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit)
    || limit < 1 || limit > 100 || !Number.isSafeInteger(last)) {
    throw new SupabaseReviewModerationError('invalid_input');
  }
  return [offset, last];
}

type RequestContext<T extends string | null> = {
  client: SupabaseClient;
  accountId: T;
  query: <R>(build: () => Query<R>, write?: boolean) => Promise<R | null>;
};

type RequestOptions = { accountId?: string; write?: boolean; signal?: AbortSignal };

async function getSession(client: SupabaseClient) {
  const result = await runQuery<{ session: Session | null }>(() => client.auth.getSession());
  return result?.session ?? null;
}

export function createReviewModerationRequest(getClient: () => SupabaseClient = getSupabaseClient) {
  async function request<T>(
    run: (context: RequestContext<string | null>) => Promise<T>,
    { allowGuest = false, accountId, write = false, signal }: RequestOptions & { allowGuest?: boolean } = {},
  ): Promise<T> {
    signal?.throwIfAborted();
    let client: SupabaseClient;
    try {
      client = getClient();
    } catch {
      throw new SupabaseReviewModerationError('configuration_error');
    }
    const session = await getSession(client);
    signal?.throwIfAborted();
    const activeId = session?.user.id ?? null;
    if (!allowGuest && !session) throw new SupabaseReviewModerationError('unauthenticated');
    if (accountId !== undefined && accountId !== activeId) throw new SupabaseReviewModerationError('account_changed');
    const authorization = session ? `Bearer ${session.access_token}` : null;
    const result = await run({
      client, accountId: activeId,
      query: (build, isWrite) => runQuery(() => {
        signal?.throwIfAborted();
        const query = build();
        return authorization === null ? query : query.setHeader('Authorization', authorization);
      }, isWrite),
    });
    signal?.throwIfAborted();
    let latest: Session | null;
    try {
      latest = await getSession(client);
    } catch (cause) {
      if (cause instanceof SupabaseReviewModerationError) throw new SupabaseReviewModerationError(cause.code, write);
      throw cause;
    }
    signal?.throwIfAborted();
    if ((latest?.user.id ?? null) !== activeId) throw new SupabaseReviewModerationError('account_changed', write);
    return result;
  }

  return {
    publicRequest: <T>(run: (context: RequestContext<string | null>) => Promise<T>, signal?: AbortSignal) =>
      request(run, { allowGuest: true, signal }),
    signedRequest: <T>(run: (context: RequestContext<string>) => Promise<T>, options?: RequestOptions) =>
      request(context => {
        // Only a captured authenticated account can enter the signed callback.
        if (context.accountId === null) throw new SupabaseReviewModerationError('unauthenticated');
        return run({ ...context, accountId: context.accountId });
      }, options),
  };
}

export type SignedReviewModerationRequest = RequestContext<string>;
