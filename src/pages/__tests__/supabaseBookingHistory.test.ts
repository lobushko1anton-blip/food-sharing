import { beforeEach, expect, it, vi } from 'vitest';
import { supabaseBookingService, type SupabaseBooking } from '../../services/supabaseBookingService';
import { readBookingHistory } from '../SupabaseBookingHistoryPage';

vi.mock('../../services/supabaseBookingService', () => ({
  supabaseBookingService: { listBuyerBookings: vi.fn(), listSellerBookings: vi.fn() },
}));

const buyer = vi.mocked(supabaseBookingService.listBuyerBookings);
const seller = vi.mocked(supabaseBookingService.listSellerBookings);
const booking = (id: string) => ({ id } as SupabaseBooking);

beforeEach(() => vi.resetAllMocks());

it('loads past the first page, preserves order and counts overlapping rows once', async () => {
  const signal = new AbortController().signal;
  const firstPage = Array.from({ length: 100 }, (_, i) => booking(`recent-${i}`));
  buyer.mockResolvedValueOnce(firstPage).mockResolvedValueOnce([firstPage[99], booking('old-archived')]);

  await expect(readBookingHistory('buyer', 'buyer-uuid', signal)).resolves.toEqual([...firstPage, booking('old-archived')]);
  expect(buyer.mock.calls).toEqual([
    [{ accountId: 'buyer-uuid', signal, offset: 0, limit: 100 }],
    [{ accountId: 'buyer-uuid', signal, offset: 100, limit: 100 }],
  ]);
  expect(seller).not.toHaveBeenCalled();
});

it('uses the seller query for an empty kitchen history', async () => {
  const signal = new AbortController().signal;
  seller.mockResolvedValue([]);

  await expect(readBookingHistory('cook', 'cook-uuid', signal)).resolves.toEqual([]);
  expect(seller).toHaveBeenCalledWith({ accountId: 'cook-uuid', signal, offset: 0, limit: 100 });
  expect(buyer).not.toHaveBeenCalled();
});

it('stops pagination when the active account changes during a read', async () => {
  const controller = new AbortController();
  buyer.mockImplementationOnce(async () => {
    controller.abort();
    return Array.from({ length: 100 }, (_, i) => booking(String(i)));
  });

  await expect(readBookingHistory('buyer', 'old-uuid', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(buyer).toHaveBeenCalledTimes(1);
});
