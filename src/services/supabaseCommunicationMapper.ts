import { dishEditLink } from '../utils/dishLinks';
import { bookingDetailsLink, messageLink, type MessageTarget } from '../utils/messageLinks';
import { SupabaseCommunicationError } from './supabaseCommunicationRequest';

type Parties = { buyer_id: string; seller_id: string };
type BookingContext = Parties & { id: string; dish_id: string };
type ThreadContext = BookingContext & { booking_id: string | null };

export type ConversationRow = ThreadContext & { created_at: string | null; updated_at: string | null };

export interface MessageRow {
  id: string;
  conversation_id: string;
  sender_id: string;
  recipient_id: string;
  sender_name: string;
  recipient_name: string;
  body: string;
  request_id: string | null;
  created_at: string;
  updated_at: string;
  is_read: boolean | null;
  read_at: string | null;
}

export interface NotificationRow {
  id: string;
  recipient_id: string;
  kind: 'booking_created' | 'booking_cancelled' | 'booking_received' | 'message_received'
    | 'dish_approved' | 'dish_rejected' | 'dish_expiring' | 'review' | 'legacy';
  event_key: string;
  title: string;
  body: string;
  dish_id: string | null;
  booking_id: string | null;
  conversation_id: string | null;
  message_id: string | null;
  dish_title: string | null;
  booking_reference: string | null;
  created_at: string;
  updated_at: string;
  is_read: boolean;
  read_at: string | null;
  booking: BookingContext | null;
  conversation: ThreadContext | null;
  dish: { id: string; owner_id: string; public_code?: string; status?: string; expires_at?: string | null;
    portions_available?: number; deleted_at?: string | null } | null;
}

function getPeerId(row: Parties, accountId: string): string | null {
  if (row.buyer_id === accountId) return row.seller_id;
  if (row.seller_id === accountId) return row.buyer_id;
  return null;
}

function messageTarget(row: ThreadContext, peerId: string): MessageTarget {
  return row.booking_id === null ? { dishId: row.dish_id, peerId } : { bookingId: row.booking_id };
}

export function fromConversationRow(row: ConversationRow, accountId: string) {
  const peerId = getPeerId(row, accountId);
  if (!peerId) throw new SupabaseCommunicationError('forbidden');
  const target = messageTarget(row, peerId);
  return {
    id: row.id,
    dishId: row.dish_id,
    bookingId: row.booking_id,
    buyerId: row.buyer_id,
    sellerId: row.seller_id,
    peerId,
    target,
    href: messageLink(target),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export function fromMessageRow(row: MessageRow) {
  return {
    id: row.id,
    conversationId: row.conversation_id,
    fromUserId: row.sender_id,
    toUserId: row.recipient_id,
    fromName: row.sender_name,
    toName: row.recipient_name,
    text: row.body,
    requestId: row.request_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isRead: row.is_read,
    readAt: row.read_at,
  };
}

function notificationLink(row: NotificationRow): string | null {
  switch (row.kind) {
    case 'message_received': {
      const thread = row.conversation;
      if (!thread || thread.id !== row.conversation_id || thread.dish_id !== row.dish_id
        || thread.booking_id !== row.booking_id) return null;
      const peerId = getPeerId(thread, row.recipient_id);
      return peerId ? messageLink(messageTarget(thread, peerId)) : null;
    }
    case 'booking_created':
    case 'booking_cancelled':
    case 'booking_received':
    case 'review': {
      const booking = row.booking;
      if (!booking || booking.id !== row.booking_id || booking.dish_id !== row.dish_id
        || !getPeerId(booking, row.recipient_id)) return null;
      return bookingDetailsLink(booking.id, booking.seller_id === row.recipient_id);
    }
    case 'dish_approved':
    case 'dish_rejected':
    case 'dish_expiring':
      return row.dish && row.dish.id === row.dish_id && row.dish.owner_id === row.recipient_id
        ? dishEditLink(row.dish.id) : null;
    case 'legacy':
      return null;
  }
}

export function fromNotificationRow(row: NotificationRow) {
  const dish = row.dish?.id === row.dish_id ? row.dish : null;
  return {
    id: row.id,
    userId: row.recipient_id,
    kind: row.kind,
    eventKey: row.event_key,
    title: row.title,
    message: row.body,
    dishId: row.dish_id,
    bookingId: row.booking_id,
    conversationId: row.conversation_id,
    messageId: row.message_id,
    dishTitle: row.dish_title,
    dishCode: dish?.public_code,
    publicDishHref: dish && dish.status === 'published' && dish.deleted_at === null
      && (dish.portions_available ?? 0) > 0 && Date.parse(dish.expires_at ?? '') > Date.now()
      ? `/dishes/${encodeURIComponent(dish.id)}` : undefined,
    bookingReference: row.booking_reference,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    isRead: row.is_read,
    readAt: row.read_at,
    href: notificationLink(row),
  };
}

export type SupabaseConversation = ReturnType<typeof fromConversationRow>;
export type SupabaseMessage = ReturnType<typeof fromMessageRow>;
export type SupabaseNotification = ReturnType<typeof fromNotificationRow>;
