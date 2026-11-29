import { beforeEach, expect, it, vi } from 'vitest';
import {
  supabaseModerationService, type SupabaseModerationDecision, type SupabaseModerationDishWithPhotos,
} from '../../services/supabaseModerationService';
import { loadModerationQueue } from '../SupabaseModerationPages';

vi.mock('../../services/supabaseModerationService', () => ({
  supabaseModerationService: { listQueue: vi.fn(), getSellerNames: vi.fn(), listDecisionHistory: vi.fn() },
}));

const queue = vi.mocked(supabaseModerationService.listQueue);
const sellerNames = vi.mocked(supabaseModerationService.getSellerNames);
const history = vi.mocked(supabaseModerationService.listDecisionHistory);
const stamp = '2026-11-29T12:00:00Z';
const dish = (id: string): SupabaseModerationDishWithPhotos => ({
  id, title: id, ownerId: 'owner', status: 'pending', photos: [], publicCode: 'FS-D-000100',
  description: '', category: 'Супи', ingredients: [], allergens: [], portionsAvailable: 1,
  price: 0, isFree: true, location: '', expiresAt: null, submissionId: null,
  moderationReason: null, deletedAt: null, createdAt: stamp, updatedAt: stamp,
});
const decision = (id: string, dishId: string): SupabaseModerationDecision => ({
  id, dishId, decision: 'approved', moderatorId: 'moderator', moderatorName: 'Модератор',
  previousStatus: 'pending', newStatus: 'published', decidedAt: stamp, submissionId: null, requestId: null,
});

beforeEach(() => {
  vi.resetAllMocks();
  sellerNames.mockResolvedValue(new Map());
});

it('preserves an empty queue without reading a private decision history', async () => {
  const signal = new AbortController().signal;
  queue.mockResolvedValue([]);
  await expect(loadModerationQueue('moderator', signal)).resolves.toEqual({ items: [], photos: new Map() });
  expect(history).not.toHaveBeenCalled();
});

it('loads queue and latest decisions past the first page without counting duplicate dishes', async () => {
  const signal = new AbortController().signal;
  const firstPage = Array.from({ length: 100 }, (_, i) => dish(`first-${i}`));
  const last = dish('second-page');
  const newer = decision('newer', last.id);
  queue.mockResolvedValueOnce(firstPage).mockResolvedValueOnce([firstPage[99], last]);
  history.mockResolvedValueOnce(Array.from({ length: 100 }, (_, i) => decision(`archived-${i}`, 'archived')))
    .mockResolvedValueOnce([newer, decision('older', last.id)]);
  sellerNames.mockResolvedValue(new Map([['owner', 'Кухар без публікацій']]));

  const snapshot = await loadModerationQueue('moderator', signal);

  expect(snapshot.items).toHaveLength(101);
  expect(snapshot.items[100]).toMatchObject({ dish: { id: last.id, seller: { name: 'Кухар без публікацій' } }, latestDecision: newer });
  expect(queue.mock.calls).toEqual([0, 100].map(offset => [{ status: 'all', offset, limit: 100 }, { accountId: 'moderator', signal }]));
  expect(history.mock.calls.map(([, page]) => page?.offset)).toEqual([0, 100]);
});

it('discards a stale first page when the account switches during the read', async () => {
  const controller = new AbortController();
  queue.mockImplementation(async () => {
    controller.abort();
    return [dish('old-account-dish')];
  });
  await expect(loadModerationQueue('old-account', controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
  expect(sellerNames).not.toHaveBeenCalled();
  expect(history).not.toHaveBeenCalled();
});
