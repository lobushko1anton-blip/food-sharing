import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ConversationRow, MessageRow, NotificationRow } from '../supabaseCommunicationMapper';
import { createSupabaseMessageService } from '../supabaseMessageService';
import { createSupabaseNotificationService } from '../supabaseNotificationService';

const time = '2026-11-28T12:00:00Z';
const thread: ConversationRow = {
  id: 'legacy-thread', dish_id: 'legacy dish/1', booking_id: null,
  buyer_id: 'buyer-id', seller_id: 'seller-id', created_at: null, updated_at: time,
};
const bookingThread = { ...thread, id: 'booking-thread', booking_id: 'legacy booking/1' };
const history: MessageRow = {
  id: 'legacy-message', conversation_id: thread.id, sender_id: thread.buyer_id, recipient_id: thread.seller_id,
  sender_name: 'Анна', recipient_name: 'Тарас', body: 'Добрий день', request_id: null,
  created_at: time, updated_at: time, is_read: null, read_at: null,
};
const notice: NotificationRow = {
  id: 'old-notice', recipient_id: thread.seller_id, event_key: 'message:legacy-message', kind: 'message_received',
  title: 'Нове повідомлення', body: 'Анна: Добрий день', dish_id: thread.dish_id, booking_id: null,
  conversation_id: thread.id, message_id: history.id, dish_title: 'Суп', booking_reference: null,
  created_at: time, updated_at: time, is_read: false, read_at: null, booking: null, conversation: thread, dish: null,
};

function builder<T>(data: T, error: unknown = null, status = 200) {
  const result = { data, error, status };
  return {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(), setHeader: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    lt: vi.fn().mockReturnThis(), gt: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue(result), maybeSingle: vi.fn().mockResolvedValue(result),
    overrideTypes: vi.fn().mockResolvedValue(result),
    then: (resolve: (value: typeof result) => unknown) => Promise.resolve(result).then(resolve),
  };
}

const client = { auth: { getSession: vi.fn() }, from: vi.fn(), rpc: vi.fn() };
const getClient = () => client as unknown as SupabaseClient;
const messages = createSupabaseMessageService(getClient);
const notices = createSupabaseNotificationService(getClient);
const who = (id: string) => ({ data: { session: { user: { id }, access_token: `token-${id}` } }, error: null });
const asSeller = () => client.auth.getSession.mockResolvedValue(who(thread.seller_id));

beforeEach(() => {
  vi.resetAllMocks();
  client.auth.getSession.mockResolvedValue(who(thread.buyer_id));
});

describe('Supabase messages', () => {
  it('reads an existing booking dialog by its textual booking ID without invoking a write', async () => {
    const signal = new AbortController().signal;
    const read = builder({ ...bookingThread, booking: null, dish: null, last: [] });
    client.from.mockReturnValue(read);
    const result = await messages.getConversationSummary({ bookingId: bookingThread.booking_id }, { accountId: thread.buyer_id, signal });
    expect(result?.conversation.id).toBe(bookingThread.id);
    expect(read.eq).toHaveBeenCalledWith('booking_id', bookingThread.booking_id);
    expect(read.limit).toHaveBeenCalledWith(1, { referencedTable: 'last' });
    expect(read.abortSignal).toHaveBeenCalledWith(signal);
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('uses both timestamps and IDs to read older messages without shifting the page after a send', async () => {
    const tie = { ...history, id: 'tie-before' };
    const older = { ...history, id: 'earlier', created_at: '2026-11-28T11:59:59Z' };
    const same = builder([tie]);
    const past = builder([older]);
    client.from.mockReturnValueOnce(same).mockReturnValueOnce(past);
    const result = await messages.listOlderMessages(thread.id, { id: history.id, createdAt: time }, 2, { accountId: thread.buyer_id });
    expect(result.map(row => row.id)).toEqual([tie.id, older.id]);
    expect(same.eq).toHaveBeenCalledWith('created_at', time);
    expect(same.lt).toHaveBeenCalledWith('id', history.id);
    expect(past.lt).toHaveBeenCalledWith('created_at', time);
    expect(past.limit).toHaveBeenCalledWith(1);
  });

  it('stops requests about a previous account before any RPC or data read', async () => {
    const controller = new AbortController();
    controller.abort();
    await expect(messages.listConversationSummaries({}, { signal: controller.signal })).rejects.toMatchObject({ name: 'AbortError' });
    await expect(messages.markMessagesRead(thread.id, { accountId: thread.seller_id })).rejects.toMatchObject({ code: 'account_changed' });
    expect(client.from).not.toHaveBeenCalled();
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('opens a general conversation using the dish and peer, retaining historical dates', async () => {
    const rpc = builder(thread);
    client.rpc.mockReturnValue(rpc);
    await expect(messages.openConversation({ dishId: thread.dish_id, peerId: thread.seller_id })).resolves.toEqual({
      id: thread.id, dishId: thread.dish_id, bookingId: null, buyerId: thread.buyer_id, sellerId: thread.seller_id,
      peerId: thread.seller_id, target: { dishId: thread.dish_id, peerId: thread.seller_id },
      href: '/messages?dish=legacy+dish%2F1&peer=seller-id', createdAt: null, updatedAt: time,
    });
    expect(client.rpc).toHaveBeenCalledWith('open_conversation', { p_dish_id: thread.dish_id, p_peer_id: thread.seller_id });
    expect(rpc.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer token-buyer-id');
  });

  it('opens a booking conversation using only its preserved textual booking ID', async () => {
    asSeller();
    client.rpc.mockReturnValue(builder(bookingThread));
    await expect(messages.openConversation({ bookingId: bookingThread.booking_id })).resolves.toMatchObject({
      peerId: thread.buyer_id, href: '/messages?bookingId=legacy+booking%2F1',
    });
    expect(client.rpc).toHaveBeenCalledWith('open_conversation', { p_booking_id: bookingThread.booking_id });
  });

  it('lists conversations by activity and pages the results', async () => {
    const query = builder([thread, bookingThread]);
    client.from.mockReturnValue(query);
    await expect(messages.listConversations({ offset: 25, limit: 25 })).resolves.toHaveLength(2);
    expect(client.from).toHaveBeenCalledWith('conversations');
    expect(query.range).toHaveBeenCalledWith(25, 49);
    expect(query.order).toHaveBeenNthCalledWith(1, 'updated_at', { ascending: false, nullsFirst: false });
    expect(query.order).toHaveBeenNthCalledWith(2, 'id');
  });

  it('preserves text, participant snapshots and unknown read state in history', async () => {
    const query = builder([history, { ...history, id: 'unread', is_read: false }]);
    client.from.mockReturnValue(query);
    const result = await messages.listMessages(thread.id);
    expect(result[0]).toEqual({
      id: history.id, conversationId: thread.id, fromUserId: thread.buyer_id, toUserId: thread.seller_id,
      fromName: 'Анна', toName: 'Тарас', text: 'Добрий день', requestId: null,
      createdAt: time, updatedAt: time, isRead: null, readAt: null,
    });
    expect(result[1].isRead).toBe(false);
    expect(query.eq).toHaveBeenCalledWith('conversation_id', thread.id);
    expect(query.order).toHaveBeenCalledWith('created_at', { ascending: false });
  });

  it('does not distinguish missing and RLS-hidden records', async () => {
    const query = builder(null);
    client.from.mockReturnValue(query);
    await expect(messages.getConversation(thread.id)).resolves.toBeNull();
    await expect(messages.getMessage(history.id)).resolves.toBeNull();
    expect(query.eq).toHaveBeenNthCalledWith(1, 'id', thread.id);
    expect(query.eq).toHaveBeenNthCalledWith(2, 'id', history.id);
    client.from.mockReturnValue(builder([]));
    await expect(messages.listMessages(thread.id)).resolves.toEqual([]);
  });

  it('prepares a stable request and keeps the same RPC parameters after an uncertain response', async () => {
    const request = await messages.prepareMessage(thread.id, '  Добрий день　');
    expect(Object.isFrozen(request)).toBe(true);
    expect(request.requestId).toMatch(/^[0-9a-f-]{36}$/);
    expect((await messages.prepareMessage(thread.id, request.body)).requestId).not.toBe(request.requestId);
    client.rpc.mockReturnValueOnce(builder(null, { message: 'fetch failed' }, 0))
      .mockReturnValueOnce(builder({ ...history, request_id: request.requestId, is_read: false }));
    await expect(messages.sendMessage(request)).rejects.toMatchObject({ code: 'network_error', outcomeUnknown: true });
    await expect(messages.sendMessage(request)).resolves.toMatchObject({ requestId: request.requestId, isRead: false });
    expect(client.rpc.mock.calls).toEqual(Array(2).fill(['send_message', {
      p_conversation_id: thread.id, p_body: 'Добрий день', p_request_id: request.requestId,
    }]));
  });

  it('distinguishes key conflicts from input validation and does not reveal server text', async () => {
    const request = await messages.prepareMessage(thread.id, 'Test');
    client.rpc.mockReturnValue(builder(null, { code: '22023', message: 'Request UUID is already used for a different message' }, 400));
    await expect(messages.sendMessage(request)).rejects.toMatchObject({ code: 'idempotency_conflict', outcomeUnknown: false });
    await expect(messages.prepareMessage(thread.id, '😀'.repeat(501))).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(messages.prepareMessage(thread.id, '   ')).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(messages.prepareMessage(thread.id, 'bad\0text')).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('only marks received messages through RPC and supports scoped and total unread counts', async () => {
    client.rpc.mockReturnValue(builder(0));
    await expect(messages.markMessagesRead(thread.id)).resolves.toBe(0);
    await expect(messages.unreadMessageCount(thread.id)).resolves.toBe(0);
    await expect(messages.unreadMessageCount()).resolves.toBe(0);
    expect(client.rpc.mock.calls).toEqual([
      ['mark_messages_read', { p_conversation_id: thread.id }],
      ['unread_message_count', { p_conversation_id: thread.id }],
      ['unread_message_count', {}],
    ]);
  });

  it('refuses to replay another account’s prepared request', async () => {
    const request = await messages.prepareMessage(thread.id, 'Test');
    asSeller();
    await expect(messages.sendMessage(request)).rejects.toMatchObject({ code: 'account_changed', outcomeUnknown: false });
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('rejects a message result when the session changes while sending', async () => {
    const request = await messages.prepareMessage(thread.id, 'Test');
    client.auth.getSession.mockResolvedValueOnce(who(thread.buyer_id)).mockResolvedValue(who(thread.seller_id));
    client.rpc.mockReturnValue(builder(history));
    await expect(messages.sendMessage(request)).rejects.toMatchObject({ code: 'account_changed', outcomeUnknown: true });
  });

  it('maps a forbidden reply and a missing session without trying guest operations', async () => {
    client.rpc.mockReturnValue(builder(null, { code: '42501' }, 403));
    await expect(messages.markMessagesRead(thread.id)).rejects.toMatchObject({ code: 'forbidden' });
    client.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(messages.listConversations()).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(client.from).not.toHaveBeenCalled();
  });
});

describe('Supabase notifications', () => {
  it('preserves cursor ties and applies notification filters before pagination', async () => {
    asSeller();
    const signal = new AbortController().signal;
    const after = { ...notice, id: 'next-at-same-time' };
    const older = { ...notice, id: 'older', created_at: '2026-11-28T11:59:59Z' };
    const ties = builder([after]);
    const remaining = builder([older]);
    client.from.mockReturnValueOnce(ties).mockReturnValueOnce(remaining);
    const rows = await notices.listNotifications({
      filter: 'unread', before: { id: notice.id, createdAt: time }, limit: 2,
    }, { accountId: notice.recipient_id, signal });
    expect(rows.map(row => row.id)).toEqual([after.id, older.id]);
    expect(ties.eq).toHaveBeenCalledWith('created_at', time);
    expect(ties.gt).toHaveBeenCalledWith('id', notice.id);
    expect(remaining.lt).toHaveBeenCalledWith('created_at', time);
    expect(remaining.limit).toHaveBeenCalledWith(1);
    for (const read of [ties, remaining]) {
      expect(read.eq).toHaveBeenCalledWith('is_read', false);
      expect(read.abortSignal).toHaveBeenCalledWith(signal);
    }
  });

  it('finds optional categories across all pages and binds them to the account', async () => {
    asSeller();
    const decisions = builder([{ id: 'test-decision' }]);
    const expiration = builder([]);
    const reviews = builder([]);
    client.from.mockReturnValueOnce(decisions).mockReturnValueOnce(expiration).mockReturnValueOnce(reviews);
    const accountId = notice.recipient_id;
    await expect(notices.availableExtraTypes({ accountId })).resolves.toEqual(new Set(['moderation']));
    for (const read of [decisions, expiration, reviews]) {
      expect(read.eq).toHaveBeenCalledWith('recipient_id', accountId);
      expect(read.limit).toHaveBeenCalledWith(1);
    }
    expect(decisions.in).toHaveBeenCalledWith('kind', ['dish_approved', 'dish_rejected']);
    await expect(notices.markRead(notice.id, { accountId: thread.buyer_id })).rejects.toMatchObject({ code: 'account_changed' });
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('keeps identifiers, timestamps and structured links for each event', async () => {
    asSeller();
    const { buyer_id, seller_id, dish_id } = bookingThread;
    const booking = { id: bookingThread.booking_id, buyer_id, seller_id, dish_id };
    const core = { ...notice, booking_reference: 'FS-12345678', booking_id: booking.id, booking };
    const query = builder([
      notice,
      { ...core, conversation_id: bookingThread.id, conversation: bookingThread },
      { ...core, kind: 'review', conversation_id: null, conversation: null, message_id: null },
      { ...notice, kind: 'dish_expiring', dish: { id: dish_id, owner_id: seller_id } },
    ] satisfies NotificationRow[]);
    client.from.mockReturnValue(query);
    const result = await notices.listNotifications({ limit: 10 });
    expect(result[0]).toMatchObject({
      id: notice.id, userId: seller_id, eventKey: notice.event_key, createdAt: time, updatedAt: time,
      isRead: false, readAt: null, dishId: dish_id, conversationId: thread.id, messageId: history.id,
    });
    expect(result[1]).toMatchObject({ bookingId: booking.id, bookingReference: 'FS-12345678' });
    expect(result.map(row => row.href)).toEqual([
      '/messages?dish=legacy+dish%2F1&peer=buyer-id', '/messages?bookingId=legacy+booking%2F1',
      '/orders?bookingId=legacy+booking%2F1', '/my-dishes/legacy%20dish%2F1/edit',
    ]);
    expect(query.eq).toHaveBeenCalledWith('recipient_id', seller_id);
    expect(query.range).toHaveBeenCalledWith(0, 9);
    expect(query.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer token-seller-id');
  });

  it('links booking notices to the buyer history using the verified booking participants', async () => {
    const booking = { ...bookingThread, id: bookingThread.booking_id };
    client.from.mockReturnValue(builder([{
      ...notice, recipient_id: thread.buyer_id, kind: 'booking_received', booking_id: booking.id, booking,
      is_read: true, read_at: time,
    }]));
    await expect(notices.listNotifications()).resolves.toMatchObject([
      { href: '/my-bookings?bookingId=legacy+booking%2F1', isRead: true, readAt: time },
    ]);
  });

  it('does not link missing, mismatched or unrecognized historical targets', async () => {
    asSeller();
    client.from.mockReturnValue(builder([
      { ...notice, conversation: null },
      { ...notice, conversation: bookingThread },
      { ...notice, kind: 'dish_rejected', dish: { id: thread.dish_id, owner_id: thread.buyer_id } },
      { ...notice, kind: 'legacy' },
    ]));
    expect((await notices.listNotifications()).map(row => row.href)).toEqual([null, null, null, null]);
  });

  it('uses the exact RPCs to mark one or all notices, count unread and refresh expiration', async () => {
    client.rpc.mockReturnValue(builder(1));
    await expect(notices.markRead(notice.id)).resolves.toBe(1);
    await expect(notices.markAllRead()).resolves.toBe(1);
    await expect(notices.unreadCount()).resolves.toBe(1);
    await expect(notices.refreshExpirationNotifications()).resolves.toBe(1);
    expect(client.rpc.mock.calls).toEqual([
      ['mark_notifications_read', { p_notification_id: notice.id }], ['mark_notifications_read', {}],
      ['unread_notification_count'], ['refresh_expiration_notifications'],
    ]);
    await expect(notices.markRead('  ')).rejects.toMatchObject({ code: 'invalid_input' });
  });

  it('discards private list results after switching accounts', async () => {
    client.auth.getSession.mockResolvedValueOnce(who(thread.seller_id)).mockResolvedValue(who(thread.buyer_id));
    client.from.mockReturnValue(builder([notice]));
    await expect(notices.listNotifications()).rejects.toMatchObject({ code: 'account_changed' });
  });

  it('requires an authenticated session and reports expiry refresh authorization errors', async () => {
    client.rpc.mockReturnValue(builder(null, { code: '42501' }, 403));
    await expect(notices.refreshExpirationNotifications()).rejects.toMatchObject({ code: 'forbidden' });
    client.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(notices.markAllRead()).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(client.rpc).toHaveBeenCalledTimes(1);
  });
});
