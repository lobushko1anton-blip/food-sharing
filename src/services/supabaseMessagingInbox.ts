import type { InboxThread } from '../components/messages/MessageThreadList';
import type { Booking } from '../types/booking';
import type { MessageTarget } from '../utils/messageLinks';
import {
  supabaseMessageService, SupabaseCommunicationError, type SupabaseConversationSummary, type SupabaseMessage,
} from './supabaseMessageService';

export const messagePageSize = 50;
type ReadOptions = { accountId: string; signal: AbortSignal };
const inboxPageSize = 100;

export function toInboxThread(summary: SupabaseConversationSummary, names: ReadonlyMap<string, string>, unreadCount?: number): InboxThread {
  const { booking, conversation, dish, last } = summary;
  const accountIsBuyer = conversation.peerId === conversation.sellerId;
  const recordedName = last ? (last.fromUserId === conversation.peerId ? last.fromName : last.toName)
    : accountIsBuyer ? booking?.sellerName : booking?.buyerName;
  const viewBooking: Booking | undefined = booking ? {
    ...booking, dishImageUrl: '', pickupAt: booking.pickupAt ?? undefined, sellerComment: booking.sellerComment ?? undefined,
    cancelledAt: booking.cancelledAt ?? undefined, receivedAt: booking.receivedAt ?? undefined,
  } : undefined;
  return {
    target: conversation.target, dishId: conversation.dishId, peerId: conversation.peerId,
    peerName: names.get(conversation.peerId) || recordedName || (accountIsBuyer ? 'Продавець' : 'Покупець'),
    dishTitle: booking?.dishTitle ?? dish?.title ?? 'Страва', dishPublicCode: dish?.publicCode,
    booking: viewBooking, unreadCount,
    last: last && {
      id: last.id, fromId: last.fromUserId, toId: last.toUserId, fromName: last.fromName, toName: last.toName,
      text: last.text, createdAt: last.createdAt, dishId: conversation.dishId, bookingId: conversation.bookingId ?? undefined,
    },
  };
}

async function readPeerNames(ids: string[], options: ReadOptions) {
  return supabaseMessageService.getPeerNames(ids, options).catch(cause => {
    options.signal.throwIfAborted();
    if (cause instanceof SupabaseCommunicationError && ['account_changed', 'unauthenticated'].includes(cause.code)) throw cause;
    return new Map<string, string>();
  });
}

export async function loadMessagingInbox(options: ReadOptions) {
  const summaries = new Map<string, SupabaseConversationSummary>();
  for (let offset = 0; ; offset += inboxPageSize) {
    options.signal.throwIfAborted();
    const page = await supabaseMessageService.listConversationSummaries({ offset, limit: inboxPageSize }, options);
    for (const row of page) if (!summaries.has(row.conversation.id)) summaries.set(row.conversation.id, row);
    if (page.length < inboxPageSize) break;
  }
  // Local general conversations appear in the list after their first message.
  const rows = [...summaries.values()].filter(row => row.conversation.bookingId !== null || row.last);
  if (!rows.length) return { threads: [], covers: new Map<string, SupabaseConversationSummary['cover']>() };
  const names = await readPeerNames(rows.map(({ conversation }) => conversation.peerId), options);
  const threads: InboxThread[] = [];
  for (let i = 0; i < rows.length; i += 8) {
    const batch = await Promise.all(rows.slice(i, i + 8).map(async row => {
      const count = row.last ? await supabaseMessageService.unreadMessageCount(row.conversation.id, options) : 0;
      return toInboxThread(row, names, count);
    }));
    threads.push(...batch);
  }
  return { threads, covers: new Map(rows.map(row => [row.conversation.href, row.cover])) };
}

export async function loadChat(target: MessageTarget, options: ReadOptions) {
  const summary = 'bookingId' in target ? await supabaseMessageService.getConversationSummary(target, options) :
    await supabaseMessageService.openConversation(target, options).then(conversation =>
      supabaseMessageService.getConversationSummary({ conversationId: conversation.id }, options));
  if (!summary) return null;
  const [history, names] = await Promise.all([
    supabaseMessageService.listMessages(summary.conversation.id, { limit: messagePageSize }, options),
    readPeerNames([summary.conversation.peerId], options),
  ]);
  const messages = history.reverse();
  return { summary, thread: toInboxThread(summary, names), messages,
    olderCursor: messages.length === messagePageSize ? messages[0] : undefined };
}

export function mergeMessageHistory(current: SupabaseMessage[], incoming: SupabaseMessage[]) {
  return [...new Map([...current, ...incoming].map(message => [message.id, message])).values()]
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
      || timestampFraction(a.createdAt) - timestampFraction(b.createdAt)
      || (a.id < b.id ? -1 : Number(a.id > b.id)));
}

function timestampFraction(timestamp: string): number {
  return Number((timestamp.match(/\.(\d{1,6})/)?.[1] ?? '').padEnd(6, '0'));
}
