import type { SupabaseClient } from '@supabase/supabase-js';
import type { NoticeType } from './notificationService';
import { fromNotificationRow, type NotificationRow } from './supabaseCommunicationMapper';
import {
  communicationQuery, communicationRange, createCommunicationRequest, requireCommunicationId,
  requireCommunicationResult, type CommunicationPage, type CommunicationRequestOptions,
} from './supabaseCommunicationRequest';

export type { SupabaseNotification } from './supabaseCommunicationMapper';
export { SupabaseCommunicationError } from './supabaseCommunicationRequest';

// All embedded targets are filtered by their own RLS. A missing target produces no link.
const notificationSelect = `*,
  booking:bookings!notifications_booking_id_fkey(id,dish_id,buyer_id,seller_id),
  conversation:conversations!notifications_conversation_id_fkey(id,dish_id,booking_id,buyer_id,seller_id),
  dish:dishes!notifications_dish_id_fkey(id,owner_id,public_code,status,expires_at,portions_available,deleted_at)`;

export const notificationKinds = {
  booking: ['booking_created', 'booking_cancelled', 'booking_received'],
  message: ['message_received'],
  moderation: ['dish_approved', 'dish_rejected'],
  expiration: ['dish_expiring'],
  review: ['review'],
} satisfies Record<NoticeType, NotificationRow['kind'][]>;

type NotificationPage = CommunicationPage & {
  filter?: 'all' | 'unread' | NoticeType;
  before?: { id: string; createdAt: string };
};

export function createSupabaseNotificationService(getClient?: () => SupabaseClient) {
  const withSession = createCommunicationRequest(getClient);

  function markRead(options: CommunicationRequestOptions, notificationId?: string) {
    const args = notificationId === undefined ? {} : { p_notification_id: notificationId };
    return withSession(async ({ client, authorization }) => requireCommunicationResult(
      await communicationQuery<number>(() => {
        const rpc = client.rpc('mark_notifications_read', args).setHeader('Authorization', authorization);
        return options.signal ? rpc.abortSignal(options.signal) : rpc;
      }, true), true,
    ), { ...options, write: true });
  }

  return {
    async listNotifications(page: NotificationPage = {}, options: CommunicationRequestOptions = {}) {
      const range = communicationRange(page);
      const { before, filter = 'all', limit = 50 } = page;
      return withSession(async ({ client, authorization, accountId }) => {
        function ordered() {
          const query = client.from('notifications').select(notificationSelect).eq('recipient_id', accountId)
            .order('created_at', { ascending: false }).order('id').setHeader('Authorization', authorization);
          if (filter === 'unread') return query.eq('is_read', false);
          return filter === 'all' ? query : query.in('kind', notificationKinds[filter]);
        }
        function read(query: ReturnType<typeof ordered>) {
          options.signal?.throwIfAborted();
          return communicationQuery(() => (options.signal ? query.abortSignal(options.signal) : query)
            .overrideTypes<NotificationRow[], { merge: false }>()).then(result => requireCommunicationResult(result));
        }
        if (!before) return (await read(ordered().range(...range))).map(fromNotificationRow);
        const ties = await read(ordered().eq('created_at', before.createdAt).gt('id', before.id).limit(limit));
        const older = ties.length < limit ? await read(ordered().lt('created_at', before.createdAt).limit(limit - ties.length)) : [];
        return [...ties, ...older].map(fromNotificationRow);
      }, options);
    },

    async availableExtraTypes(options: CommunicationRequestOptions) {
      return withSession(async ({ client, authorization, accountId }) => {
        const types = ['moderation', 'expiration', 'review'] as const;
        const present = await Promise.all(types.map(type => communicationQuery(() => {
          const query = client.from('notifications').select('id').eq('recipient_id', accountId)
            .in('kind', notificationKinds[type]).limit(1).setHeader('Authorization', authorization);
          return options.signal ? query.abortSignal(options.signal) : query;
        }).then(rows => requireCommunicationResult(rows).length > 0)));
        return new Set(types.filter((_, index) => present[index]));
      }, options);
    },

    async markRead(notificationId: string, options: CommunicationRequestOptions = {}) {
      requireCommunicationId(notificationId);
      return markRead(options, notificationId);
    },

    markAllRead(options: CommunicationRequestOptions = {}) {
      return markRead(options);
    },

    unreadCount(options: CommunicationRequestOptions = {}) {
      return withSession(async ({ client, authorization }) => requireCommunicationResult(
        await communicationQuery<number>(() => {
          const rpc = client.rpc('unread_notification_count').setHeader('Authorization', authorization);
          return options.signal ? rpc.abortSignal(options.signal) : rpc;
        }),
      ), options);
    },

    refreshExpirationNotifications(options: CommunicationRequestOptions = {}) {
      return withSession(async ({ client, authorization }) => requireCommunicationResult(
        await communicationQuery<number>(() => {
          const rpc = client.rpc('refresh_expiration_notifications').setHeader('Authorization', authorization);
          return options.signal ? rpc.abortSignal(options.signal) : rpc;
        }, true), true,
      ), { ...options, write: true });
    },
  };
}

export const supabaseNotificationService = createSupabaseNotificationService();
