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

async function requireModerator({ client, query }: SignedReviewModerationRequest) {
  const role = await query<string>(() => client.rpc('get_my_role'));
  if (role !== 'moderator') throw new SupabaseReviewModerationError('forbidden');
}

async function explainDishState(context: SignedReviewModerationRequest, request: SupabaseDecisionRequest, error: unknown): Promise<never> {
  if (!(error instanceof SupabaseReviewModerationError)
    || (error.code !== 'dish_unavailable' && error.code !== 'previous_decision')) throw error;

  // The RPC intentionally combines absent and non-pending dishes. Diagnose only RLS-visible state.
  const { client, query } = context;
  const current = await query(() => client.from('dishes').select('moderation_submission_id').eq('id', request.dishId)
    .maybeSingle<Pick<ModerationDishRow, 'moderation_submission_id'>>());
  if (current && current.moderation_submission_id !== request.submissionId.toLowerCase()) {
    throw new SupabaseReviewModerationError('stale_submission');
  }
  if (current || error.code === 'previous_decision') throw new SupabaseReviewModerationError('dish_status_changed');
  throw new SupabaseReviewModerationError('not_found');
}

export function createSupabaseModerationService(getClient?: () => SupabaseClient) {
  const { signedRequest } = createReviewModerationRequest(getClient);

  return {
    async listQueue({ status = 'pending', ...page }: ModerationQueuePage = {}) {
      if (!['pending', 'published', 'rejected', 'paused', 'all'].includes(status)) {
        throw new SupabaseReviewModerationError('invalid_input');
      }
      const range = pageRange(page);
      return signedRequest(async context => {
        await requireModerator(context);
        const { client, query } = context;
        const rows = await query(() => {
          const read = client.from('dishes').select(dishWithPhotos).is('deleted_at', null);
          if (status === 'all') read.neq('status', 'draft');
          else read.eq('status', status);
          return read.order('created_at', { ascending: false }).order('id')
            .order('position', { referencedTable: 'dish_photos' }).range(...range)
            .overrideTypes<ModerationDishWithPhotosRow[], { merge: false }>();
        });
        return requireResult(rows).map(fromModerationDishWithPhotosRow);
      });
    },

    async getDish(dishId: string) {
      requireId(dishId);
      return signedRequest(async context => {
        await requireModerator(context);
        const { client, query } = context;
        const row = await query(() => client.from('dishes').select(dishWithPhotos).eq('id', dishId)
          .neq('status', 'draft').is('deleted_at', null).order('position', { referencedTable: 'dish_photos' })
          .maybeSingle<ModerationDishWithPhotosRow>());
        return row ? fromModerationDishWithPhotosRow(row) : null;
      });
    },

    async prepareDecision(input: SupabaseDecisionInput): Promise<SupabaseDecisionRequest> {
      const reason = validateDecision(input);
      const { dishId, submissionId } = input;
      return signedRequest(async context => {
        await requireModerator(context);
        const base = { dishId, submissionId, accountId: context.accountId, requestId: crypto.randomUUID() };
        return Object.freeze(reason === null ? { ...base, action: 'approve' } : { ...base, action: 'reject', reason });
      });
    },

    async submitDecision(request: SupabaseDecisionRequest) {
      const reason = validateDecision(request);
      requireUuid(request.requestId);
      requireId(request.accountId);
      const { action, dishId, submissionId, requestId, accountId } = request;
      return signedRequest(async context => {
        const { client, query } = context;
        try {
          const row = await query(() => client.rpc('write_dish', {
            action, dish_id: dishId, details: { submission_id: submissionId, request_id: requestId },
            ...(reason === null ? {} : { rejection_reason: reason }),
          }).single<ModerationDishRow>(), true);
          return fromModerationDishRow(requireResult(row, true));
        } catch (error) {
          return explainDishState(context, request, error);
        }
      }, { accountId, write: true });
    },

    async listDecisionHistory(dishId?: string, page: ReviewModerationPage = {}) {
      if (dishId !== undefined) requireId(dishId);
      const range = pageRange(page);
      return signedRequest(async context => {
        await requireModerator(context);
        const { client, query } = context;
        const rows = await query(() => {
          const read = client.from('moderation_decisions').select('*');
          if (dishId !== undefined) read.eq('dish_id', dishId);
          return read.order('decided_at', { ascending: false }).order('id').range(...range)
            .overrideTypes<ModerationDecisionRow[], { merge: false }>();
        });
        return requireResult(rows).map(fromModerationDecisionRow);
      });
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
