import type { SupabaseClient } from '@supabase/supabase-js';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BookingRow } from '../supabaseBookingMapper';
import { createSupabaseBookingService } from '../supabaseBookingService';

const time = '2026-11-27T10:00:00Z';
const booking: BookingRow = {
  id: 'old-booking-id', reference: 'FS-OLDHIST1', request_id: null, dish_id: 'old-dish-id',
  buyer_id: 'buyer', seller_id: 'seller', dish_title: 'Суп', buyer_name: 'Анна', seller_name: 'Сергій',
  cover_photo_id: 'photo-id', location: 'Сумська, Харків', pickup_address: { street: 'Сумська', locality: 'Харків' },
  portions: 2, unit_price: 12.5, is_free: false, total_price: 25, status: 'received',
  pickup_at: time, dish_expires_at: '2026-11-28T10:00:00Z', seller_comment: 'Буду вчасно',
  created_at: null, updated_at: time, received_at: time, handed_off_at: '2026-11-27T09:55:00Z', cancelled_at: null,
};
const input = { dishId: booking.dish_id, portions: 2, pickupAt: time, comment: '  Буду вчасно  ' };

function builder<T>(data: T, error: unknown = null, status = 200) {
  const result = { data, error, status };
  return {
    select: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(),
    range: vi.fn().mockReturnThis(), setHeader: vi.fn().mockReturnThis(), abortSignal: vi.fn().mockReturnThis(),
    single: vi.fn().mockResolvedValue(result), maybeSingle: vi.fn().mockResolvedValue(result),
    overrideTypes: vi.fn().mockResolvedValue(result),
  };
}

const storage = { setHeader: vi.fn().mockReturnThis(), download: vi.fn() };
const client = { auth: { getSession: vi.fn() }, from: vi.fn(), rpc: vi.fn(), storage: { from: vi.fn() } };
const service = createSupabaseBookingService(() => client as unknown as SupabaseClient);

function session(id: string) {
  return { data: { session: { user: { id }, access_token: 'test-jwt' } }, error: null };
}

beforeEach(() => {
  vi.resetAllMocks();
  client.auth.getSession.mockResolvedValue(session('buyer'));
  client.storage.from.mockReturnValue(storage);
  storage.setHeader.mockReturnThis();
});

describe('supabaseBookingService', () => {
  it('maps the full historical snapshot, keeping confirmation and handoff timestamps separate', async () => {
    const read = builder(booking);
    client.from.mockReturnValue(read);
    const record = await service.getById(booking.id);
    expect(read.eq).toHaveBeenCalledWith('id', 'old-booking-id');
    expect(read.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer test-jwt');
    expect(record).toEqual({
      id: booking.id, reference: booking.reference, requestId: null, dishId: 'old-dish-id',
      userId: 'buyer', sellerId: 'seller', dishTitle: 'Суп', buyerName: 'Анна', sellerName: 'Сергій',
      coverPhotoId: 'photo-id', location: booking.location, pickupAddress: booking.pickup_address,
      portions: 2, unitPrice: 12.5, isFree: false, totalPrice: 25, status: 'received',
      pickupAt: time, dishExpiresAt: booking.dish_expires_at, sellerComment: booking.seller_comment,
      createdAt: null, updatedAt: time, receivedAt: time, handedOffAt: booking.handed_off_at, cancelledAt: null,
    });
  });

  it('preserves optional historical dates and photo absence', async () => {
    client.from.mockReturnValue(builder({
      ...booking, cover_photo_id: null, pickup_address: null, pickup_at: null, dish_expires_at: null, received_at: null,
      handed_off_at: null, seller_comment: null, unit_price: 0, total_price: 0, is_free: true,
    }));
    const result = await service.getById(booking.id);
    expect(result).toMatchObject({
      coverPhotoId: null, pickupAt: null, dishExpiresAt: null, createdAt: null, receivedAt: null, handedOffAt: null,
      sellerComment: null, unitPrice: 0, totalPrice: 0, isFree: true,
    });
    expect(result?.pickupAddress).toBeUndefined();
  });

  it('preserves an RLS-hidden row as null', async () => {
    client.from.mockReturnValue(builder(null));
    await expect(service.getById(booking.id)).resolves.toBeNull();
  });

  it('filters buyer and seller history by their active session identity, ordering undated rows last', async () => {
    const buyerHistory = builder([booking]);
    const sellerHistory = builder([booking]);
    client.from.mockReturnValueOnce(buyerHistory).mockReturnValueOnce(sellerHistory);
    await expect(service.listBuyerBookings({ offset: 25, limit: 25 })).resolves.toMatchObject([{ id: booking.id }]);
    client.auth.getSession.mockResolvedValue(session('seller'));
    await expect(service.listSellerBookings()).resolves.toMatchObject([{ id: booking.id }]);
    expect(buyerHistory.eq).toHaveBeenCalledWith('buyer_id', 'buyer');
    expect(sellerHistory.eq).toHaveBeenCalledWith('seller_id', 'seller');
    expect(sellerHistory.order).toHaveBeenCalledWith('created_at', { ascending: false, nullsFirst: false });
    expect(buyerHistory.range).toHaveBeenCalledWith(25, 49);
    expect(sellerHistory.range).toHaveBeenCalledWith(0, 49);
  });

  it('requires a session before reading or mutating private data', async () => {
    client.auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    await expect(service.getById(booking.id)).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(service.listBuyerBookings()).rejects.toMatchObject({ code: 'unauthenticated' });
    await expect(service.cancelBooking(booking.id)).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(client.from).not.toHaveBeenCalled();
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('rejects an old page account before sending any list, mutation or photo request', async () => {
    const options = { accountId: 'previous-account' };
    await expect(service.listBuyerBookings(options)).rejects.toMatchObject({ code: 'account_changed' });
    await expect(service.prepareBooking(input, options)).rejects.toMatchObject({ code: 'account_changed' });
    await expect(service.cancelBooking(booking.id, options)).rejects.toMatchObject({ code: 'account_changed' });
    await expect(service.confirmReceived(booking.id, options)).rejects.toMatchObject({ code: 'account_changed' });
    await expect(service.downloadCoverPhoto(booking.id, options)).rejects.toMatchObject({ code: 'account_changed' });
    expect(client.from).not.toHaveBeenCalled();
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('attaches an abort signal to booking data and rejects an aborted request before querying a changed session', async () => {
    const controller = new AbortController();
    const options = { accountId: 'buyer', signal: controller.signal };
    const read = builder([booking]);
    client.from.mockReturnValue(read);
    await service.listBuyerBookings(options);
    expect(read.abortSignal).toHaveBeenCalledWith(controller.signal);
    client.from.mockClear();
    controller.abort();
    await expect(service.getById(booking.id, options)).rejects.toMatchObject({ name: 'AbortError' });
    expect(client.from).not.toHaveBeenCalled();
  });

  it('reports client configuration errors without attempting a request', async () => {
    const unconfigured = createSupabaseBookingService(() => { throw new Error('supabase env missing'); });
    await expect(unconfigured.listSellerBookings()).rejects.toMatchObject({ code: 'configuration_error' });
    expect(client.auth.getSession).not.toHaveBeenCalled();
  });

  it('creates a stable prepared request and sends only server RPC arguments', async () => {
    const request = await service.prepareBooking(input);
    const rpc = builder({ ...booking, request_id: request.requestId, status: 'active' });
    client.rpc.mockReturnValue(rpc);
    await expect(service.createBooking(request)).resolves.toMatchObject({ status: 'active', requestId: request.requestId });
    expect(Object.isFrozen(request)).toBe(true);
    expect(rpc.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer test-jwt');
    expect(client.rpc).toHaveBeenCalledWith('create_booking', {
      p_dish_id: booking.dish_id, p_portions: 2, p_request_id: request.requestId, p_pickup_at: time,
      p_comment: 'Буду вчасно',
    });
    expect(client.from).not.toHaveBeenCalled();
  });

  it('reuses a prepared UUID after a transport failure with an unknown outcome', async () => {
    const request = await service.prepareBooking(input);
    client.rpc.mockReturnValueOnce(builder(null, { code: '', message: 'TypeError: fetch failed' }, 0))
      .mockReturnValueOnce(builder({ ...booking, request_id: request.requestId }));
    await expect(service.createBooking(request)).rejects.toMatchObject({ code: 'network_error', outcomeUnknown: true });
    await expect(service.createBooking(request)).resolves.toMatchObject({ id: booking.id, requestId: request.requestId });
    expect(client.rpc.mock.calls[0]).toEqual(client.rpc.mock.calls[1]);
  });

  it('does not send an old request under a different account', async () => {
    const request = await service.prepareBooking(input);
    client.auth.getSession.mockResolvedValue(session('another-buyer'));
    await expect(service.createBooking(request)).rejects.toMatchObject({ code: 'account_changed' });
    expect(client.rpc).not.toHaveBeenCalled();
  });

  it('rejects invalid quantities, page bounds and missing request UUIDs locally', async () => {
    const request = await service.prepareBooking(input);
    await expect(service.prepareBooking({ ...input, portions: 0.5 })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(service.createBooking({ ...request, requestId: '' })).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(service.listBuyerBookings({ offset: -1 })).rejects.toMatchObject({ code: 'invalid_input' });
    expect(client.rpc).not.toHaveBeenCalled();
    expect(client.from).not.toHaveBeenCalled();
  });

  it.each([
    ['23514', 'Dish is unavailable for booking', 'dish_unavailable'],
    ['23514', 'Not enough portions are available', 'insufficient_portions'],
    ['23514', 'Pickup must be in the future and before expiration', 'invalid_pickup'],
    ['22023', 'Request UUID is already used for different booking details', 'idempotency_conflict'],
    ['42501', 'Only a buyer can create a booking', 'forbidden'],
  ])('maps create_booking rejection %s %s', async (code, message, expected) => {
    client.rpc.mockReturnValue(builder(null, { code, message }, 400));
    await expect(service.createBooking(await service.prepareBooking(input)))
      .rejects.toMatchObject({ code: expected, outcomeUnknown: false });
  });

  it('uses only settlement RPCs and takes handoff and cancellation times from their rows', async () => {
    client.rpc.mockReturnValueOnce(builder({ ...booking, status: 'cancelled', cancelled_at: time }))
      .mockReturnValueOnce(builder({ ...booking, handed_off_at: null }));
    await expect(service.cancelBooking(booking.id)).resolves.toMatchObject({ status: 'cancelled', cancelledAt: time });
    await expect(service.confirmReceived(booking.id)).resolves.toMatchObject({ status: 'received', receivedAt: time, handedOffAt: null });
    expect(client.rpc.mock.calls).toEqual([
      ['cancel_booking', { p_booking_id: booking.id }], ['mark_booking_received', { p_booking_id: booking.id }],
    ]);
    expect(client.from).not.toHaveBeenCalled();
  });

  it.each([
    ['A completed or cancelled booking cannot change status', 'invalid_transition'],
    ['Receipt cannot be first recorded after the verified expiration deadline or without one', 'handoff_deadline'],
  ])('maps settlement rejection %s', async (message, code) => {
    client.rpc.mockReturnValue(builder(null, { code: '23514', message }, 400));
    await expect(service.confirmReceived(booking.id)).rejects.toMatchObject({ code, outcomeUnknown: false });
  });

  it('returns the authorized private photo as a Blob through the same session', async () => {
    const photo = new Blob(['PNG'], { type: 'image/png' });
    const meta = builder({ storage_path: 'seller/photo-id' });
    client.from.mockReturnValueOnce(builder(booking)).mockReturnValueOnce(meta);
    storage.download.mockResolvedValue({ data: photo, error: null });
    await expect(service.downloadCoverPhoto(booking.id)).resolves.toBe(photo);
    expect(meta.eq.mock.calls).toEqual([['dish_id', booking.dish_id], ['id', booking.cover_photo_id]]);
    expect(client.storage.from).toHaveBeenCalledWith('dish-photos');
    expect(storage.setHeader).toHaveBeenCalledWith('Authorization', 'Bearer test-jwt');
    expect(storage.download).toHaveBeenCalledWith('seller/photo-id', {}, { cache: 'no-store' });
    expect(client.auth.getSession).toHaveBeenCalledTimes(1);
  });

  it('returns null for an archived photo with hidden metadata or an inaccessible booking', async () => {
    client.from.mockReturnValueOnce(builder(booking)).mockReturnValueOnce(builder(null)).mockReturnValueOnce(builder(null));
    await expect(service.downloadCoverPhoto(booking.id)).resolves.toBeNull();
    await expect(service.downloadCoverPhoto('foreign-booking')).resolves.toBeNull();
    expect(client.storage.from).not.toHaveBeenCalled();
  });
});
