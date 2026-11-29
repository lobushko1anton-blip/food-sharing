import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it, vi } from 'vitest';
import type { Dish } from '../../../types/dish';
import { DishMapPin } from '../DishMapPin';
import { createMapPhotoCache, SupabaseMapPhoto } from '../SupabaseMapPhoto';

const path = 'map/cover.png';

it('shares one download and keeps the URL until the last marker or card releases it', async () => {
  const revoke = vi.fn();
  const load = vi.fn(async () => ({ url: 'blob:cover', revoke }));
  const acquire = createMapPhotoCache(load);
  const marker = acquire(path);
  const card = acquire(path);

  expect(await marker.url).toBe('blob:cover');
  expect(await card.url).toBe('blob:cover');
  expect(load).toHaveBeenCalledTimes(1);
  marker.release();
  marker.release();
  expect(revoke).not.toHaveBeenCalled();
  card.release();
  expect(revoke).toHaveBeenCalledTimes(1);
});

it('aborts a removed cover, revokes its late URL and leaves the replacement usable', async () => {
  let finishPrevious!: (photo: { url: string; revoke: () => void }) => void;
  const previous = new Promise<{ url: string; revoke: () => void }>(resolve => { finishPrevious = resolve; });
  const revokeCurrent = vi.fn();
  const load = vi.fn((_path: string, _signal: AbortSignal) => previous);
  load.mockImplementationOnce(() => previous);
  load.mockResolvedValueOnce({ url: 'blob:current', revoke: revokeCurrent });
  const acquire = createMapPhotoCache(load);
  const removed = acquire(path);
  removed.release();
  const current = acquire(path);

  expect(load.mock.calls[0][1].aborted).toBe(true);
  expect(load.mock.calls[1][1].aborted).toBe(false);
  const revokePrevious = vi.fn();
  finishPrevious({ url: 'blob:old', revoke: revokePrevious });
  expect(await removed.url).toBeNull();
  expect(revokePrevious).toHaveBeenCalledOnce();
  expect(await current.url).toBe('blob:current');
  expect(revokeCurrent).not.toHaveBeenCalled();
  current.release();
  expect(revokeCurrent).toHaveBeenCalledOnce();
});

it('keeps a denied download as a fallback until release and gives a new map its own download', async () => {
  const revoke = vi.fn();
  const load = vi.fn(async () => ({ url: 'blob:next-account', revoke }));
  load.mockRejectedValueOnce(new Error('Storage denied'));
  const acquire = createMapPhotoCache(load);
  const guest = acquire(path);
  const popup = acquire(path);
  expect(await guest.url).toBeNull();
  expect(await popup.url).toBeNull();
  expect(load).toHaveBeenCalledTimes(1);

  const signedIn = createMapPhotoCache(load)(path);
  expect(await signedIn.url).toBe('blob:next-account');
  guest.release();
  popup.release();
  expect(revoke).not.toHaveBeenCalled();
  signedIn.release();
  expect(revoke).toHaveBeenCalledOnce();
});

it('preserves the local image, pin size and selected state, and keeps the server dot and group count', () => {
  const dish = { title: 'Страва', imageUrl: '/dish.jpg' } as Dish;
  const pin = { dish, active: true, style: { left: 10, top: 20 }, onClick: () => {} };
  const local = renderToStaticMarkup(<DishMapPin {...pin} count={1} />);
  expect(local).toContain('src="/dish.jpg"');
  expect(local).toContain('size-[32px]');
  expect(local).toContain('h-[60px] w-[50px]');
  expect(local).toContain('aria-pressed="true"');
  expect(local).toContain('left:10px;top:20px');

  const fallback = <SupabaseMapPhoto acquire={createMapPhotoCache()} pin />;
  const server = renderToStaticMarkup(<DishMapPin {...pin} count={1} photo={fallback} />);
  expect(server).toContain('>•</span>');
  expect(server).not.toContain('<img');
  const group = renderToStaticMarkup(<DishMapPin {...pin} count={3} photo={fallback} />);
  expect(group).toContain('>3</span>');
  expect(group).not.toContain('>•</span>');
});
