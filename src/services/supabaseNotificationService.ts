import type { SupabaseClient } from '@supabase/supabase-js';
import { fromNotificationRow, type NotificationRow } from './supabaseCommunicationMapper';
import {
  communicationQuery, communicationRange, createCommunicationRequest, requireCommunicationId,
  requireCommunicationResult, type CommunicationPage,
} from './supabaseCommunicationRequest';

export type { SupabaseNotification } from './supabaseCommunicationMapper';
export { SupabaseCommunicationError } from './supabaseCommunicationRequest';

// All embedded targets are filtered by their own RLS. A missing target produces no link.
const notificationSelect = `*,
  booking:bookings!notifications_booking_id_fkey(id,dish_id,buyer_id,seller_id),
  conversation:conversations!notifications_conversation_id_fkey(id,dish_id,booking_id,buyer_id,seller_id),
  dish:dishes!notifications_dish_id_fkey(id,owner_id)`;

export function createSupabaseNotificationService(getClient?: () => SupabaseClient) {
  const withSession = createCommunicationRequest(getClient);

  function markRead(notificationId?: string) {
    const args = notificationId === undefined ? {} : { p_notification_id: notificationId };
    return withSession(async ({ client, authorization }) => requireCommunicationResult(
      await communicationQuery<number>(() => client.rpc('mark_notifications_read', args)
        .setHeader('Authorization', authorization), true), true,
    ), { write: true });
  }

  return {
    async listNotifications(page: CommunicationPage = {}) {
      const range = communicationRange(page);
      return withSession(async ({ client, authorization, accountId }) => {
        const rows = await communicationQuery(() => client.from('notifications').select(notificationSelect)
          .eq('recipient_id', accountId).order('created_at', { ascending: false }).order('id').range(...range)
          .setHeader('Authorization', authorization).overrideTypes<NotificationRow[], { merge: false }>());
        return requireCommunicationResult(rows).map(fromNotificationRow);
      });
    },

    async markRead(notificationId: string) {
      requireCommunicationId(notificationId);
      return markRead(notificationId);
    },

    markAllRead() {
      return markRead();
    },

    unreadCount() {
      return withSession(async ({ client, authorization }) => requireCommunicationResult(
        await communicationQuery<number>(() => client.rpc('unread_notification_count')
          .setHeader('Authorization', authorization)),
      ));
    },

    refreshExpirationNotifications() {
      return withSession(async ({ client, authorization }) => requireCommunicationResult(
        await communicationQuery<number>(() => client.rpc('refresh_expiration_notifications')
          .setHeader('Authorization', authorization), true), true,
      ), { write: true });
    },
  };
}

export const supabaseNotificationService = createSupabaseNotificationService();
