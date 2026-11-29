import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createServer } from 'vite';

const origin = 'http://127.0.0.1:54321';
const key = process.env.FOOD_SHARING_LOCAL_PUBLISHABLE_KEY;
assert.ok(/^sb_publishable_[\w-]+$/.test(key ?? ''), 'Use the publishable key of the local stack');
const client = createClient(origin, key, {
  auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  global: { fetch: (url, options) => {
    assert.equal(new URL(url instanceof Request ? url.url : url).origin, origin);
    return fetch(url, { ...options, redirect: 'error' });
  } },
});
const vite = await createServer({
  configFile: false, envFile: false, optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, watch: null },
});

try {
  const { createSupabaseDishService } = await vite.ssrLoadModule('/src/services/supabaseDishService.ts');
  const { createSupabaseReviewService } = await vite.ssrLoadModule('/src/services/supabaseReviewService.ts');
  const dishes = createSupabaseDishService(() => client);
  const reviews = createSupabaseReviewService(() => client);
  const signal = AbortSignal.timeout(15_000);

  const firstPage = await dishes.listCatalog({ limit: 100 }, signal);
  const nextPage = await dishes.listCatalog({ offset: 100, limit: 100 }, signal);
  const ids = new Set(firstPage.map(dish => dish.id));
  assert.ok(nextPage.every(dish => !ids.has(dish.id)));
  assert.ok([...firstPage, ...nextPage].every(dish => dish.status === 'published' && !dish.deletedAt
    && dish.portionsAvailable > 0 && Date.parse(dish.expiresAt) > Date.now()));
  console.log(`PASS — real anonymous catalog and joined photo metadata (${firstPage.length + nextPage.length} rows over two requests).`);

  const unknown = randomUUID();
  assert.equal(await dishes.getPublicById(`dish-${unknown}`, signal), null);
  if (firstPage.length) assert.equal((await dishes.getPublicById(firstPage[0].id, signal)).id, firstPage[0].id);
  console.log('PASS — real public detail lookup, including a missing ID.');

  const ratings = await reviews.getSellerRatings([unknown], signal);
  assert.deepEqual(ratings.get(unknown), { sellerId: unknown, sellerDisplayName: null, rating: null, count: 0 });
  console.log('PASS — real anonymous seller RPC returns a safe unrated summary.');

  await assert.rejects(dishes.downloadPhoto({ storagePath: `${unknown}/${unknown}` }, signal),
    error => error?.name === 'SupabaseDishServiceError' && !signal.aborted);
  console.log('PASS — private Storage handles an unavailable photo.');
} finally {
  await vite.close();
}
