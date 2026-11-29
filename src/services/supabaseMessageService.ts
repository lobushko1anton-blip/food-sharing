import type { SupabaseClient } from '@supabase/supabase-js';
import type { MessageTarget } from '../utils/messageLinks';
import { fromConversationRow, fromMessageRow, type ConversationRow, type MessageRow } from './supabaseCommunicationMapper';
import { fromBookingRow, type BookingRow } from './supabaseBookingMapper';
import { fromDishPhotoRow, type DishPhotoRow } from './supabaseDishMapper';
import {
  communicationQuery, communicationRange, createCommunicationRequest, requireCommunicationId,
  requireCommunicationResult, SupabaseCommunicationError, type CommunicationPage, type CommunicationRequestOptions,
} from './supabaseCommunicationRequest';

export type { SupabaseConversation, SupabaseMessage } from './supabaseCommunicationMapper';
export { SupabaseCommunicationError } from './supabaseCommunicationRequest';

// Keep this request while delivery is uncertain. An intentional new message gets a new request.
export type SupabaseMessageRequest = Readonly<{
  conversationId: string;
  body: string;
  requestId: string;
  accountId: string;
}>;

type ConversationSummaryRow = ConversationRow & {
  booking: BookingRow | null;
  dish: { title: string; public_code: string; dish_photos: DishPhotoRow[] } | null;
  last: MessageRow[];
};

const conversationSelect = '*,booking:bookings(*),dish:dishes(title,public_code,dish_photos(*)),last:messages(*)';

function conversationSummaryQuery(client: SupabaseClient) {
  return client.from('conversations').select(conversationSelect)
    .order('created_at', { referencedTable: 'last', ascending: false })
    .order('id', { referencedTable: 'last', ascending: false }).limit(1, { referencedTable: 'last' });
}

function messageHistoryQuery(client: SupabaseClient, conversationId: string, authorization: string) {
  return client.from('messages').select('*').eq('conversation_id', conversationId)
    .order('created_at', { ascending: false }).order('id', { ascending: false }).setHeader('Authorization', authorization);
}

function fromSummary(row: ConversationSummaryRow, accountId: string) {
  const photos = (row.dish?.dish_photos ?? []).filter(photo => photo.uploaded_at !== null && photo.removed_at === null)
    .sort((a, b) => a.position - b.position);
  const cover = photos.find(photo => photo.id === row.booking?.cover_photo_id) ?? photos[0];
  return {
    conversation: fromConversationRow(row, accountId),
    booking: row.booking ? fromBookingRow(row.booking) : null,
    dish: row.dish ? { title: row.dish.title, publicCode: row.dish.public_code } : null,
    cover: cover ? fromDishPhotoRow(cover) : undefined,
    last: row.last[0] ? fromMessageRow(row.last[0]) : undefined,
  };
}

export type SupabaseConversationSummary = ReturnType<typeof fromSummary>;

function normalizeMessage(conversationId: string, body: string) {
  requireCommunicationId(conversationId);
  const text = body.trim();
  if (!text || text.length > 1000 || text.includes('\0')) throw new SupabaseCommunicationError('invalid_input');
  return text;
}

export function createSupabaseMessageService(getClient?: () => SupabaseClient) {
  const withSession = createCommunicationRequest(getClient);

  return {
    async openConversation(target: MessageTarget, options: CommunicationRequestOptions = {}) {
      const args = 'bookingId' in target
        ? { p_booking_id: target.bookingId }
        : { p_dish_id: target.dishId, p_peer_id: target.peerId };
      Object.values(args).forEach(requireCommunicationId);
      return withSession(async ({ client, authorization, accountId }) => {
        const row = await communicationQuery(() => {
          const rpc = client.rpc('open_conversation', args).setHeader('Authorization', authorization);
          return (options.signal ? rpc.abortSignal(options.signal) : rpc).single<ConversationRow>();
        }, true);
        return fromConversationRow(requireCommunicationResult(row, true), accountId);
      }, { ...options, write: true });
    },

    async listConversationSummaries(page: CommunicationPage, options: CommunicationRequestOptions) {
      const range = communicationRange(page);
      return withSession(async ({ client, authorization, accountId }) => {
        const rows = await communicationQuery(() => {
          const read = conversationSummaryQuery(client).order('updated_at', { ascending: false, nullsFirst: false })
            .order('id').range(...range).setHeader('Authorization', authorization);
          return (options.signal ? read.abortSignal(options.signal) : read).overrideTypes<ConversationSummaryRow[], { merge: false }>();
        });
        return requireCommunicationResult(rows).map(row => fromSummary(row, accountId));
      }, options);
    },

    async getConversationSummary(target: { bookingId: string } | { conversationId: string }, options: CommunicationRequestOptions) {
      const [column, id] = 'bookingId' in target ? ['booking_id', target.bookingId] : ['id', target.conversationId];
      requireCommunicationId(id);
      return withSession(async ({ client, authorization, accountId }) => {
        const row = await communicationQuery(() => {
          const read = conversationSummaryQuery(client).eq(column, id).setHeader('Authorization', authorization);
          return (options.signal ? read.abortSignal(options.signal) : read).maybeSingle<ConversationSummaryRow>();
        });
        return row && fromSummary(row, accountId);
      }, options);
    },

    async getPeerNames(ids: readonly string[], options: CommunicationRequestOptions) {
      const names = new Map<string, string>();
      const unique = [...new Set(ids)];
      return withSession(async ({ client, authorization }) => {
        for (let i = 0; i < unique.length; i += 8) {
          options.signal?.throwIfAborted();
          await Promise.all(unique.slice(i, i + 8).map(async id => {
            const profile = await communicationQuery(() => {
              const read = client.rpc('get_profile_summary', { profile_id: id }).select('display_name').setHeader('Authorization', authorization);
              return (options.signal ? read.abortSignal(options.signal) : read).maybeSingle<{ display_name: string }>();
            });
            if (profile?.display_name) names.set(id, profile.display_name);
          }));
        }
        return names;
      }, options);
    },

    async listConversations(page: CommunicationPage = {}) {
      const range = communicationRange(page);
      return withSession(async ({ client, authorization, accountId }) => {
        const rows = await communicationQuery(() => client.from('conversations').select('*')
          .order('updated_at', { ascending: false, nullsFirst: false }).order('id').range(...range)
          .setHeader('Authorization', authorization).overrideTypes<ConversationRow[], { merge: false }>());
        return requireCommunicationResult(rows).map(row => fromConversationRow(row, accountId));
      });
    },

    async getConversation(conversationId: string) {
      requireCommunicationId(conversationId);
      return withSession(async ({ client, authorization, accountId }) => {
        const row = await communicationQuery(() => client.from('conversations').select('*').eq('id', conversationId)
          .setHeader('Authorization', authorization).maybeSingle<ConversationRow>());
        return row && fromConversationRow(row, accountId);
      });
    },

    // Pages start with the newest messages. Reverse the page for display in chronological order.
    async listMessages(conversationId: string, page: CommunicationPage = {}, options: CommunicationRequestOptions = {}) {
      requireCommunicationId(conversationId);
      const range = communicationRange(page);
      return withSession(async ({ client, authorization }) => {
        const rows = await communicationQuery(() => {
          const read = messageHistoryQuery(client, conversationId, authorization).range(...range);
          return (options.signal ? read.abortSignal(options.signal) : read).overrideTypes<MessageRow[], { merge: false }>();
        });
        return requireCommunicationResult(rows).map(fromMessageRow);
      }, options);
    },

    async listOlderMessages(conversationId: string, before: { createdAt: string; id: string }, limit: number,
      options: CommunicationRequestOptions) {
      requireCommunicationId(conversationId);
      requireCommunicationId(before.id);
      communicationRange({ limit });
      return withSession(async ({ client, authorization }) => {
        const ordered = () => messageHistoryQuery(client, conversationId, authorization);
        async function read(query: ReturnType<typeof ordered>, size: number) {
          const request = query.limit(size);
          return requireCommunicationResult(await communicationQuery(() => (options.signal ? request.abortSignal(options.signal) : request)
            .overrideTypes<MessageRow[], { merge: false }>()));
        }
        const ties = await read(ordered().eq('created_at', before.createdAt).lt('id', before.id), limit);
        options.signal?.throwIfAborted();
        const older = ties.length < limit ? await read(ordered().lt('created_at', before.createdAt), limit - ties.length) : [];
        return [...ties, ...older].map(fromMessageRow);
      }, options);
    },

    async getMessage(messageId: string) {
      requireCommunicationId(messageId);
      return withSession(async ({ client, authorization }) => {
        const row = await communicationQuery(() => client.from('messages').select('*').eq('id', messageId)
          .setHeader('Authorization', authorization).maybeSingle<MessageRow>());
        return row && fromMessageRow(row);
      });
    },

    async prepareMessage(conversationId: string, body: string, options: CommunicationRequestOptions = {}): Promise<SupabaseMessageRequest> {
      const text = normalizeMessage(conversationId, body);
      return withSession(async ({ accountId }) => Object.freeze({
        conversationId, body: text, accountId, requestId: crypto.randomUUID(),
      }), options);
    },

    async sendMessage(request: SupabaseMessageRequest, signal?: AbortSignal) {
      const body = normalizeMessage(request.conversationId, request.body);
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(request.requestId)) {
        throw new SupabaseCommunicationError('invalid_input');
      }
      requireCommunicationId(request.accountId);
      return withSession(async ({ client, authorization }) => {
        const row = await communicationQuery(() => {
          const rpc = client.rpc('send_message', {
            p_conversation_id: request.conversationId, p_body: body, p_request_id: request.requestId,
          }).setHeader('Authorization', authorization);
          return (signal ? rpc.abortSignal(signal) : rpc).single<MessageRow>();
        }, true);
        return fromMessageRow(requireCommunicationResult(row, true));
      }, { write: true, accountId: request.accountId, signal });
    },

    async markMessagesRead(conversationId: string, options: CommunicationRequestOptions = {}) {
      requireCommunicationId(conversationId);
      return withSession(async ({ client, authorization }) => requireCommunicationResult(
        await communicationQuery<number>(() => {
          const rpc = client.rpc('mark_messages_read', { p_conversation_id: conversationId }).setHeader('Authorization', authorization);
          return options.signal ? rpc.abortSignal(options.signal) : rpc;
        }, true), true,
      ), { ...options, write: true });
    },

    async unreadMessageCount(conversationId?: string, options: CommunicationRequestOptions = {}) {
      if (conversationId !== undefined) requireCommunicationId(conversationId);
      const args = conversationId === undefined ? {} : { p_conversation_id: conversationId };
      return withSession(async ({ client, authorization }) => requireCommunicationResult(
        await communicationQuery<number>(() => {
          const rpc = client.rpc('unread_message_count', args).setHeader('Authorization', authorization);
          return options.signal ? rpc.abortSignal(options.signal) : rpc;
        }),
      ), options);
    },
  };
}

export const supabaseMessageService = createSupabaseMessageService();
