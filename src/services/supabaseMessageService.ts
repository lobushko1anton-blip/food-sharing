import type { SupabaseClient } from '@supabase/supabase-js';
import type { MessageTarget } from '../utils/messageLinks';
import { fromConversationRow, fromMessageRow, type ConversationRow, type MessageRow } from './supabaseCommunicationMapper';
import {
  communicationQuery, communicationRange, createCommunicationRequest, requireCommunicationId,
  requireCommunicationResult, SupabaseCommunicationError, type CommunicationPage,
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

function normalizeMessage(conversationId: string, body: string) {
  requireCommunicationId(conversationId);
  const text = body.trim();
  if (!text || text.length > 1000 || text.includes('\0')) throw new SupabaseCommunicationError('invalid_input');
  return text;
}

export function createSupabaseMessageService(getClient?: () => SupabaseClient) {
  const withSession = createCommunicationRequest(getClient);

  return {
    async openConversation(target: MessageTarget) {
      const args = 'bookingId' in target
        ? { p_booking_id: target.bookingId }
        : { p_dish_id: target.dishId, p_peer_id: target.peerId };
      Object.values(args).forEach(requireCommunicationId);
      return withSession(async ({ client, authorization, accountId }) => {
        const row = await communicationQuery(() => client.rpc('open_conversation', args)
          .setHeader('Authorization', authorization).single<ConversationRow>(), true);
        return fromConversationRow(requireCommunicationResult(row, true), accountId);
      }, { write: true });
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
    async listMessages(conversationId: string, page: CommunicationPage = {}) {
      requireCommunicationId(conversationId);
      const range = communicationRange(page);
      return withSession(async ({ client, authorization }) => {
        const rows = await communicationQuery(() => client.from('messages').select('*').eq('conversation_id', conversationId)
          .order('created_at', { ascending: false }).order('id', { ascending: false }).range(...range)
          .setHeader('Authorization', authorization).overrideTypes<MessageRow[], { merge: false }>());
        return requireCommunicationResult(rows).map(fromMessageRow);
      });
    },

    async getMessage(messageId: string) {
      requireCommunicationId(messageId);
      return withSession(async ({ client, authorization }) => {
        const row = await communicationQuery(() => client.from('messages').select('*').eq('id', messageId)
          .setHeader('Authorization', authorization).maybeSingle<MessageRow>());
        return row && fromMessageRow(row);
      });
    },

    async prepareMessage(conversationId: string, body: string): Promise<SupabaseMessageRequest> {
      const text = normalizeMessage(conversationId, body);
      return withSession(async ({ accountId }) => Object.freeze({
        conversationId, body: text, accountId, requestId: crypto.randomUUID(),
      }));
    },

    async sendMessage(request: SupabaseMessageRequest) {
      const body = normalizeMessage(request.conversationId, request.body);
      if (!/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(request.requestId)) {
        throw new SupabaseCommunicationError('invalid_input');
      }
      requireCommunicationId(request.accountId);
      return withSession(async ({ client, authorization }) => {
        const row = await communicationQuery(() => client.rpc('send_message', {
          p_conversation_id: request.conversationId, p_body: body, p_request_id: request.requestId,
        }).setHeader('Authorization', authorization).single<MessageRow>(), true);
        return fromMessageRow(requireCommunicationResult(row, true));
      }, { write: true, accountId: request.accountId });
    },

    async markMessagesRead(conversationId: string) {
      requireCommunicationId(conversationId);
      return withSession(async ({ client, authorization }) => requireCommunicationResult(
        await communicationQuery<number>(() => client.rpc('mark_messages_read', { p_conversation_id: conversationId })
          .setHeader('Authorization', authorization), true), true,
      ), { write: true });
    },

    async unreadMessageCount(conversationId?: string) {
      if (conversationId !== undefined) requireCommunicationId(conversationId);
      const args = conversationId === undefined ? {} : { p_conversation_id: conversationId };
      return withSession(async ({ client, authorization }) => requireCommunicationResult(
        await communicationQuery<number>(() => client.rpc('unread_message_count', args)
          .setHeader('Authorization', authorization)),
      ));
    },
  };
}

export const supabaseMessageService = createSupabaseMessageService();
