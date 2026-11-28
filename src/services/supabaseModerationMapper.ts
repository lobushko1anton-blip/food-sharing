import type { ModerationDecision } from './moderationService';
import {
  fromDishRow, fromDishWithPhotosRow, type DishRow, type DishWithPhotosRow,
  type SupabaseDish, type SupabaseDishWithPhotos,
} from './supabaseDishMapper';

export type ModerationDishRow = DishRow & { moderation_submission_id: string | null };
export type ModerationDishWithPhotosRow = DishWithPhotosRow & Pick<ModerationDishRow, 'moderation_submission_id'>;

export interface ModerationDecisionRow {
  id: string;
  dish_id: string;
  moderator_id: string;
  moderator_name: string;
  decision: ModerationDecision['decision'];
  previous_status: 'pending';
  new_status: 'published' | 'rejected';
  reason: string | null;
  decided_at: string;
  submission_id: string | null;
  request_id: string | null;
}

export type SupabaseModerationDish = SupabaseDish & { submissionId: string | null };
export type SupabaseModerationDishWithPhotos = SupabaseDishWithPhotos & Pick<SupabaseModerationDish, 'submissionId'>;
export type SupabaseModerationDecision = ModerationDecision & {
  previousStatus: ModerationDecisionRow['previous_status'];
  newStatus: ModerationDecisionRow['new_status'];
  submissionId: string | null;
  requestId: string | null;
};

export function fromModerationDishRow(row: ModerationDishRow): SupabaseModerationDish {
  return { ...fromDishRow(row), submissionId: row.moderation_submission_id };
}

export function fromModerationDishWithPhotosRow(row: ModerationDishWithPhotosRow): SupabaseModerationDishWithPhotos {
  return { ...fromDishWithPhotosRow(row), submissionId: row.moderation_submission_id };
}

export function fromModerationDecisionRow(row: ModerationDecisionRow): SupabaseModerationDecision {
  return {
    id: row.id, dishId: row.dish_id, moderatorId: row.moderator_id, moderatorName: row.moderator_name,
    decision: row.decision, previousStatus: row.previous_status, newStatus: row.new_status,
    reason: row.reason ?? undefined, decidedAt: row.decided_at, submissionId: row.submission_id, requestId: row.request_id,
  };
}
