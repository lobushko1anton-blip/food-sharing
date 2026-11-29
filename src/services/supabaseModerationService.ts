import type { SupabaseClient } from '@supabase/supabase-js';
import type { DishStatus } from '../types/dish';
import {
  fromModerationDecisionRow, fromModerationDishRow, fromModerationDishWithPhotosRow,
  type ModerationDecisionRow, type ModerationDishRow, type ModerationDishWithPhotosRow,
} from './supabaseModerationMapper';
import {
  createReviewModerationRequest, pageRange, requireId, requireResult, requireUuid, SupabaseReviewModerationError,
  type ReviewModerationPage, type SignedReviewModerationRequest,
} from './supabaseReviewModerationRequest';

export type {
  SupabaseModerationDecision, SupabaseModerationDish, SupabaseModerationDishWithPhotos,
} from './supabaseModerationMapper';
export { SupabaseReviewModerationError } from './supabaseReviewModerationRequest';

type DishSubmission = { dishId: string; submissionId: string };
export type SupabaseDecisionInput = DishSubmission & (
  { action: 'approve'; reason?: never } | { action: 'reject'; reason: string }
);

// Keep the same request after an uncertain response. A new decision requires the current submission.
export type SupabaseDecisionRequest = Readonly<SupabaseDecisionInput & { requestId: string; accountId: string }>;
export type ModerationQueuePage = ReviewModerationPage & { status?: Exclude<DishStatus, 'draft'> | 'all' };
type ModerationRequestOptions = { accountId?: string; signal?: AbortSignal };

const dishWithPhotos = '*,dish_photos(id,dish_id,position,storage_path,uploaded_at,created_at,removed_at)';

function validateDecision(input: SupabaseDecisionInput): string | null {
  requireId(input.dishId);
  requireUuid(input.submissionId);
  if (input.action === 'approve' && input.reason === undefined) return null;
  if (input.action === 'reject' && typeof input.reason === 'string') {
    const reason = input.reason.trim();
    if (reason && !reason.includes('\0')) return reason;
  }
  throw new SupabaseReviewModerationError('invalid_input');
}

async function requireModerator({ client, query }: SignedReviewModerationRequest, signal?: AbortSignal) {
  const role = await query<string>(() => {
    const request = client.rpc('get_my_role');
    return signal ? request.abortSignal(signal) : request;
  });
  if (role !== 'moderator') throw new SupabaseReviewModerationError('forbidden');
}

async function explainDishState(context: SignedReviewModerationRequest, request: SupabaseDecisionRequest, error: unknown,
  signal?: AbortSignal): Promise<never> {
  if (!(error instanceof SupabaseReviewModerationError)
    || (error.code !== 'dish_unavailable' && error.code !== 'previous_decision')) throw error;

  // The RPC intentionally combines absent and non-pending dishes. Diagnose only RLS-visible state.
  const { client, query } = context;
  const current = await query(() => {
    const read = client.from('dishes').select('moderation_submission_id').eq('id', request.dishId);
    return (signal ? read.abortSignal(signal) : read).maybeSingle<Pick<ModerationDishRow, 'moderation_submission_id'>>();
  });
  if (current && current.moderation_submission_id !== request.submissionId.toLowerCase()) {
    throw new SupabaseReviewModerationError('stale_submission');
  }
  if (current || error.code === 'previous_decision') throw new SupabaseReviewModerationError('dish_status_changed');
  throw new SupabaseReviewModerationError('not_found');
}

export function createSupabaseModerationService(getClient?: () => SupabaseClient) {
  const { signedRequest } = createReviewModerationRequest(getClient);

  return {
    async listQueue({ status = 'pending', ...page }: ModerationQueuePage = {}, options: ModerationRequestOptions = {}) {
      if (!['pending', 'published', 'rejected', 'paused', 'all'].includes(status)) {
        throw new SupabaseReviewModerationError('invalid_input');
      }
      const range = pageRange(page);
      return signedRequest(async context => {
        await requireModerator(context, options.signal);
        const { client, query } = context;
        const rows = await query(() => {
          const read = client.from('dishes').select(dishWithPhotos).is('deleted_at', null);
          if (status === 'all') read.neq('status', 'draft');
          else read.eq('status', status);
          const page = read.order('created_at', { ascending: false }).order('id')
            .order('position', { referencedTable: 'dish_photos' }).range(...range);
          return (options.signal ? page.abortSignal(options.signal) : page)
            .overrideTypes<ModerationDishWithPhotosRow[], { merge: false }>();
        });
        return requireResult(rows).map(fromModerationDishWithPhotosRow);
      }, options);
    },

    async getDish(dishId: string, options: ModerationRequestOptions = {}) {
      requireId(dishId);
      return signedRequest(async context => {
        await requireModerator(context, options.signal);
        const { client, query } = context;
        const row = await query(() => {
          const read = client.from('dishes').select(dishWithPhotos).eq('id', dishId)
            .neq('status', 'draft').is('deleted_at', null).order('position', { referencedTable: 'dish_photos' });
          return (options.signal ? read.abortSignal(options.signal) : read).maybeSingle<ModerationDishWithPhotosRow>();
        });
        return row ? fromModerationDishWithPhotosRow(row) : null;
      }, options);
    },

    async getSellerNames(sellerIds: readonly string[], options: ModerationRequestOptions = {}) {
      const ids = [...new Set(sellerIds)];
      ids.forEach(requireUuid);
      const names = new Map<string, string>();
      if (ids.length === 0) return names;
      return signedRequest(async context => {
        const { client, query } = context;
        await requireModerator(context, options.signal);
        for (let offset = 0; offset < ids.length; offset += 8) {
          const batch = await Promise.all(ids.slice(offset, offset + 8).map(async id => {
            const profile = await query(() => {
              const read = client.rpc('get_profile_summary', { profile_id: id }).select('display_name');
              return (options.signal ? read.abortSignal(options.signal) : read).maybeSingle<{ display_name: string }>();
            });
            return [id, profile?.display_name] as const;
          }));
          for (const [id, name] of batch) if (name) names.set(id, name);
        }
        return names;
      }, options);
    },

    async prepareDecision(input: SupabaseDecisionInput, options: ModerationRequestOptions = {}): Promise<SupabaseDecisionRequest> {
      const reason = validateDecision(input);
      const { dishId, submissionId } = input;
      return signedRequest(async context => {
        await requireModerator(context, options.signal);
        const base = { dishId, submissionId, accountId: context.accountId, requestId: crypto.randomUUID() };
        return Object.freeze(reason === null ? { ...base, action: 'approve' } : { ...base, action: 'reject', reason });
      }, options);
    },

    async submitDecision(request: SupabaseDecisionRequest, signal?: AbortSignal) {
      const reason = validateDecision(request);
      requireUuid(request.requestId);
      requireId(request.accountId);
      const { action, dishId, submissionId, requestId, accountId } = request;
      return signedRequest(async context => {
        const { client, query } = context;
        try {
          const row = await query(() => {
            const write = client.rpc('write_dish', {
              action, dish_id: dishId, details: { submission_id: submissionId, request_id: requestId },
              ...(reason === null ? {} : { rejection_reason: reason }),
            });
            return (signal ? write.abortSignal(signal) : write).single<ModerationDishRow>();
          }, true);
          return fromModerationDishRow(requireResult(row, true));
        } catch (error) {
          return explainDishState(context, request, error, signal);
        }
      }, { accountId, signal, write: true });
    },

    async listDecisionHistory(dishId?: string, page: ReviewModerationPage = {}, options: ModerationRequestOptions = {}) {
      if (dishId !== undefined) requireId(dishId);
      const range = pageRange(page);
      return signedRequest(async context => {
        await requireModerator(context, options.signal);
        const { client, query } = context;
        const rows = await query(() => {
          const read = client.from('moderation_decisions').select('*');
          if (dishId !== undefined) read.eq('dish_id', dishId);
          const page = read.order('decided_at', { ascending: false }).order('id').range(...range);
          return (options.signal ? page.abortSignal(options.signal) : page)
            .overrideTypes<ModerationDecisionRow[], { merge: false }>();
        });
        return requireResult(rows).map(fromModerationDecisionRow);
      }, options);
    },

    async getOwnRejectionReason(dishId: string) {
      requireId(dishId);
      return signedRequest(async ({ client, accountId, query }) => {
        const row = await query(() => client.from('dishes').select('moderation_reason').eq('id', dishId)
          .eq('owner_id', accountId).eq('status', 'rejected').is('deleted_at', null)
          .maybeSingle<{ moderation_reason: string | null }>());
        return row?.moderation_reason ?? null;
      });
    },
  };
}

export const supabaseModerationService = createSupabaseModerationService();
