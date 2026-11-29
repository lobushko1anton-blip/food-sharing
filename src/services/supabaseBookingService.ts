import { isAuthSessionMissingError, type Session, type SupabaseClient } from '@supabase/supabase-js';
import { getSupabaseClient } from '../lib/supabase';
import { fromBookingRow, type BookingRow } from './supabaseBookingMapper';

export type { SupabaseBooking } from './supabaseBookingMapper';

export interface SupabaseBookingInput {
  dishId: string;
  portions: number;
  pickupAt?: string | null;
  comment?: string | null;
}

// Retain one prepared request per booking attempt until its outcome is known.
export type SupabaseBookingRequest = Readonly<SupabaseBookingInput & { requestId: string; accountId: string }>;

const messages = {
  unauthenticated: 'Увійдіть, щоб працювати з бронюваннями.',
  account_changed: 'Повторіть бронювання з того самого облікового запису, з якого почали.',
  forbidden: 'Ви не маєте доступу до цієї дії з бронюванням.',
  invalid_input: 'Перевірте дані бронювання, кількість порцій і коментар.',
  invalid_pickup: 'Виберіть майбутній час отримання до завершення терміну придатності.',
  dish_unavailable: 'Оголошення недоступне або його термін придатності минув.',
  insufficient_portions: 'Доступних порцій недостатньо. Оновіть оголошення.',
  idempotency_conflict: 'Цей запит уже використано для бронювання з іншими параметрами.',
  invalid_transition: 'Завершену або скасовану заявку не можна змінити.',
  handoff_deadline: 'Перше підтвердження видачі доступне лише до спливу підтвердженого терміну придатності.',
  network_error: 'Не вдалося отримати відповідь сервера. Повторіть ту саму дію.',
  configuration_error: 'Supabase не налаштовано для роботи з бронюваннями.',
  unexpected_error: 'Не вдалося виконати операцію з бронюванням.',
} as const;

export class SupabaseBookingError extends Error {
  constructor(
    readonly code: keyof typeof messages,
    readonly cause?: unknown,
    readonly outcomeUnknown = false,
  ) {
    super(messages[code]);
    this.name = 'SupabaseBookingError';
  }
}

const checkViolations: ReadonlyMap<string, SupabaseBookingError['code']> = new Map([
  ['Dish is unavailable for booking', 'dish_unavailable'],
  ['Not enough portions are available', 'insufficient_portions'],
  ['Pickup must be in the future and before expiration', 'invalid_pickup'],
  ['A completed or cancelled booking cannot change status', 'invalid_transition'],
  ['Receipt cannot be first recorded after the verified expiration deadline or without one', 'handoff_deadline'],
]);

type ServiceFailure = { code?: string; message?: string; status?: number; statusCode?: string; originalError?: unknown };
type Response<T> = { data: T | null; error: unknown; status?: number };
type SignedRequest = { client: SupabaseClient; authorization: string; accountId: string };
type AccountRequest = { accountId?: string; signal?: AbortSignal };
type BookingPage = AccountRequest & { offset?: number; limit?: number };

function asServiceFailure(cause: unknown): ServiceFailure {
  return typeof cause === 'object' && cause !== null ? cause as ServiceFailure : {};
}

function isNetworkFailure(cause: unknown): boolean {
  return cause instanceof TypeError
    || (cause instanceof Error && ['AbortError', 'TimeoutError', 'AuthRetryableFetchError'].includes(cause.name));
}

function classifyError(cause: unknown, status?: number, write = false): SupabaseBookingError {
  const failure = asServiceFailure(cause);
  const http = status ?? failure.status ?? Number(failure.statusCode);
  if (http === 401 || isAuthSessionMissingError(cause)
    || ['PGRST301', 'session_not_found', 'refresh_token_not_found', 'refresh_token_already_used'].includes(failure.code ?? '')) {
    return new SupabaseBookingError('unauthenticated', cause);
  }
  if (http === 403 || failure.code === '42501') return new SupabaseBookingError('forbidden', cause);
  // Several deliberate business rejections share a SQLSTATE. Match the verified RPC messages too.
  if (failure.code === '23514') {
    return new SupabaseBookingError(checkViolations.get(failure.message ?? '') ?? 'invalid_input', cause);
  }
  if (failure.code === '22023' && failure.message === 'Request UUID is already used for different booking details') {
    return new SupabaseBookingError('idempotency_conflict', cause);
  }
  if (failure.code?.startsWith('22')) return new SupabaseBookingError('invalid_input', cause);
  if (http === 0 || http >= 500 || isNetworkFailure(cause) || isNetworkFailure(failure.originalError)) {
    return new SupabaseBookingError('network_error', cause, write);
  }
  return new SupabaseBookingError('unexpected_error', cause, write);
}

async function query<T>(run: () => PromiseLike<Response<T>>, write = false): Promise<T | null> {
  let response: Response<T>;
  try {
    response = await run();
  } catch (cause) {
    throw classifyError(cause, undefined, write);
  }
  if (response.error) throw classifyError(response.error, response.status, write);
  return response.data;
}

function validateInput(input: SupabaseBookingInput): void {
  if (!input.dishId.trim() || !Number.isInteger(input.portions) || input.portions < 1
    || input.portions > 2_147_483_647 || (input.comment?.trim().length ?? 0) > 1000) {
    throw new SupabaseBookingError('invalid_input');
  }
}

function requireBookingId(bookingId: string): void {
  if (!bookingId.trim()) throw new SupabaseBookingError('invalid_input');
}

function pageRange({ offset = 0, limit = 50 }: BookingPage): [number, number] {
  const last = offset + limit - 1;
  if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isInteger(limit) || limit < 1 || limit > 100
    || !Number.isSafeInteger(last)) {
    throw new SupabaseBookingError('invalid_input');
  }
  return [offset, last];
}

async function writeBooking({ client, authorization }: SignedRequest,
  action: 'create_booking' | 'cancel_booking' | 'mark_booking_received', args: Record<string, string | number | null>,
  signal?: AbortSignal) {
  const request = client.rpc(action, args).setHeader('Authorization', authorization);
  const row = await query(() => (signal ? request.abortSignal(signal) : request).single<BookingRow>(), true);
  if (!row) throw new SupabaseBookingError('unexpected_error', undefined, true);
  return fromBookingRow(row);
}

function readBooking({ client, authorization }: SignedRequest, bookingId: string, signal?: AbortSignal) {
  requireBookingId(bookingId);
  const request = client.from('bookings').select('*').eq('id', bookingId).setHeader('Authorization', authorization);
  return query(() => (signal ? request.abortSignal(signal) : request).maybeSingle<BookingRow>());
}

export function createSupabaseBookingService(getClient: () => SupabaseClient = getSupabaseClient) {
  async function signedRequest({ accountId, signal }: AccountRequest = {}): Promise<SignedRequest> {
    signal?.throwIfAborted();
    let client: SupabaseClient;
    try {
      client = getClient();
    } catch (cause) {
      throw new SupabaseBookingError('configuration_error', cause);
    }
    const data = await query<{ session: Session | null }>(() => client.auth.getSession());
    signal?.throwIfAborted();
    if (!data?.session) throw new SupabaseBookingError('unauthenticated');
    if (accountId && accountId !== data.session.user.id) throw new SupabaseBookingError('account_changed');
    return { client, authorization: `Bearer ${data.session.access_token}`, accountId: data.session.user.id };
  }

  async function listBookings(party: 'buyer_id' | 'seller_id', page: BookingPage) {
    const range = pageRange(page);
    const { client, authorization, accountId } = await signedRequest(page);
    const request = client.from('bookings').select('*').eq(party, accountId)
      .order('created_at', { ascending: false, nullsFirst: false }).order('id')
      .range(...range).setHeader('Authorization', authorization);
    const rows = await query(() => (page.signal ? request.abortSignal(page.signal) : request)
      .overrideTypes<BookingRow[], { merge: false }>());
    if (!rows) throw new SupabaseBookingError('unexpected_error');
    return rows.map(fromBookingRow);
  }

  return {
    async prepareBooking(input: SupabaseBookingInput, options?: AccountRequest): Promise<SupabaseBookingRequest> {
      validateInput(input);
      const details = {
        dishId: input.dishId, portions: input.portions, pickupAt: input.pickupAt || null,
        comment: input.comment?.trim() || null,
      };
      const { accountId } = await signedRequest(options);
      return Object.freeze({ ...details, accountId, requestId: crypto.randomUUID() });
    },

    async createBooking(request: SupabaseBookingRequest, options?: AccountRequest) {
      validateInput(request);
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(request.requestId)) {
        throw new SupabaseBookingError('invalid_input');
      }
      const signed = await signedRequest(options);
      // Idempotency is scoped to the authenticated buyer. Never send a retry under another account.
      if (request.accountId !== signed.accountId) throw new SupabaseBookingError('account_changed');
      return writeBooking(signed, 'create_booking', {
        p_dish_id: request.dishId, p_portions: request.portions, p_request_id: request.requestId,
        p_pickup_at: request.pickupAt || null, p_comment: request.comment ?? null,
      }, options?.signal);
    },

    listBuyerBookings: (page: BookingPage = {}) => listBookings('buyer_id', page),
    listSellerBookings: (page: BookingPage = {}) => listBookings('seller_id', page),

    async getById(bookingId: string, options: AccountRequest = {}) {
      const row = await readBooking(await signedRequest(options), bookingId, options.signal);
      return row ? fromBookingRow(row) : null;
    },

    async cancelBooking(bookingId: string, options?: AccountRequest) {
      requireBookingId(bookingId);
      return writeBooking(await signedRequest(options), 'cancel_booking', { p_booking_id: bookingId }, options?.signal);
    },

    async confirmReceived(bookingId: string, options?: AccountRequest) {
      requireBookingId(bookingId);
      return writeBooking(await signedRequest(options), 'mark_booking_received', { p_booking_id: bookingId }, options?.signal);
    },

    async downloadCoverPhoto(bookingId: string, options: AccountRequest = {}) {
      const { signal } = options;
      const signed = await signedRequest(options);
      const booking = await readBooking(signed, bookingId, signal);
      if (!booking?.cover_photo_id) return null;
      signal?.throwIfAborted();
      const { client, authorization } = signed;
      const request = client.from('dish_photos').select('storage_path')
        .eq('dish_id', booking.dish_id).eq('id', booking.cover_photo_id)
        .setHeader('Authorization', authorization);
      const meta = await query(() => (signal ? request.abortSignal(signal) : request).maybeSingle<{ storage_path: string }>());
      if (!meta) return null;
      signal?.throwIfAborted();
      return query(async () => {
        const result = await client.storage.from('dish-photos').setHeader('Authorization', authorization)
          .download(meta.storage_path, {}, signal ? { cache: 'no-store', signal } : { cache: 'no-store' });
        // Visibility can change between reading the metadata and requesting the blob.
        const error = asServiceFailure(result.error);
        return result.error && ([error.status, Number(error.statusCode)].some(status => status === 403 || status === 404)
          || error.code === 'NoSuchKey' || error.code === 'AccessDenied')
          ? { data: null, error: null } : result;
      });
    },
  };
}

export const supabaseBookingService = createSupabaseBookingService();
