import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { createClient } from '@supabase/supabase-js';
import { createServer } from 'vite';
import { deleteMessagingFixtures } from './fixture-cleanup.mjs';

const origin = 'http://127.0.0.1:54321';
const key = process.env.FOOD_SHARING_LOCAL_PUBLISHABLE_KEY;
assert.ok(key?.startsWith('sb_publishable_'), 'Use the publishable key of the local stack');
const dockerHost = execFileSync('docker', [
  'context', 'inspect', '--format', '{{.Endpoints.docker.Host}}',
], { encoding: 'utf8' }).trim();
assert.match(dockerHost, /^(npipe:\/\/\/\/\.\/pipe\/|unix:\/\/\/)/, 'Use a local Docker context');

const runId = randomUUID();
const password = randomUUID();
const emails = ['cook', 'other', 'buyer', 'moderator'].map(role => `fs-dish-service-${role}-${runId}@example.test`);
const fixtureUsers = `select id from auth.users where email in (${emails.map(email => `'${email}'`).join(', ')})`;
const fixtureDishes = `select id from public.dishes where owner_id in (${fixtureUsers})`;
const imageBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkS0AAAAASUVORK5CYII=', 'base64',
);
const png = new Blob([imageBytes], { type: 'image/png' });
const vite = await createServer({
  configFile: false, envFile: false, optimizeDeps: { noDiscovery: true },
  server: { middlewareMode: true, hmr: false, watch: null },
});
let count = 0;
let owner;

function sql(statement) {
  return execFileSync('docker', [
    '--host', dockerHost, 'exec', '-i', 'supabase_db_food-sharing',
    'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres',
  ], { input: statement, encoding: 'utf8', timeout: 20_000 }).trim();
}

function localClient() {
  return createClient(origin, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: (url, init) => {
      const target = new URL(url instanceof Request ? url.url : url);
      assert.equal(target.origin, origin);
      return fetch(url, { ...init, redirect: 'error', signal: init?.signal ?? AbortSignal.timeout(15_000) });
    } },
  });
}

function pass(label) {
  console.log(`ok ${++count} - ${label}`);
}

async function check(label, run) {
  await run();
  pass(label);
}

const hasCode = code => error => error.name === 'SupabaseDishServiceError' && error.cause?.code === code;
const unauthorized = hasCode('42501');

try {
  const { createSupabaseDishService } = await vite.ssrLoadModule('/src/services/supabaseDishService.ts');
  const guestClient = localClient();
  const guest = createSupabaseDishService(() => guestClient);

  async function signUp(index, role) {
    const client = localClient();
    const { data, error } = await client.auth.signUp({
      email: emails[index], password, options: { data: { name: 'Dish Service Test', role } },
    });
    assert.ok(data.session && !error, `Local Auth did not issue a session (${error?.code ?? 'email confirmation'})`);
    return client;
  }

  const ownerClient = await signUp(0, 'cook');
  const otherClient = await signUp(1, 'cook');
  const buyerClient = await signUp(2, 'buyer');
  const moderatorClient = await signUp(3, 'buyer');
  owner = createSupabaseDishService(() => ownerClient);
  const other = createSupabaseDishService(() => otherClient);
  const buyer = createSupabaseDishService(() => buyerClient);
  const moderator = createSupabaseDishService(() => moderatorClient);
  // Only the disposable local moderator fixture needs trusted provisioning.
  sql(`update private.user_roles set role = 'moderator'
       where user_id = (select id from auth.users where email = '${emails[3]}');`);

  await check('Buyer cannot create a draft', () => assert.rejects(buyer.createDraft(), unauthorized));
  await check('Guest cannot list own dishes', () => assert.rejects(guest.listMine(), /Увійдіть/));
  const expiresAt = new Date(Date.now() + 86_400_000).toISOString();
  const input = {
    title: 'Soup', description: 'Homemade', category: 'Soup', ingredients: ['potato'], allergens: ['milk'],
    portionsAvailable: 3, price: 12.5, isFree: false, location: 'Харків, Сумська',
    pickupAddress: { locality: 'Харків', street: 'Сумська', houseNumber: '45' },
    latitude: 50, longitude: 36, expiresAt,
  };
  const draft = await owner.createDraft(input);
  await check('Cook creates a draft and receives mapped dish values and stable identifiers', () => {
    assert.match(draft.publicCode, /^FS-D-\d{6,}$/);
    assert.ok(draft.id);
    assert.deepEqual({ ...draft, expiresAt: new Date(draft.expiresAt).toISOString() }, {
      ...draft, ...input, status: 'draft',
    });
  });
  await check('Owner lists and reads the draft', async () => {
    assert.ok((await owner.listMine()).some(item => item.id === draft.id));
    assert.deepEqual((await owner.getById(draft.id)).photos, []);
    assert.ok(!(await owner.listCatalog()).some(item => item.id === draft.id));
  });
  for (const [label, reader] of [['Guest', guest], ['Buyer', buyer], ['Other cook', other], ['Moderator', moderator]]) {
    await check(`${label} cannot read the draft by its known ID`, async () => assert.equal(await reader.getById(draft.id), null));
  }
  await check('Other cook cannot save a foreign draft', () => assert.rejects(other.saveDraft(draft.id, { title: 'Other' }), unauthorized));
  await check('Owner can edit without changing the public code', async () => {
    const saved = await owner.saveDraft(draft.id, { title: 'Edited soup' });
    assert.equal(saved.publicCode, draft.publicCode);
    assert.equal(saved.title, 'Edited soup');
    assert.deepEqual(saved.pickupAddress, input.pickupAddress);
  });
  await check('Cook cannot approve their own dish', () => assert.rejects(owner.setStatus(draft.id, 'approve'), unauthorized));
  await check('Server rejects submission without a photo', () => assert.rejects(owner.setStatus(draft.id, 'submit'), hasCode('23514')));
  const secondPhoto = await owner.uploadPhoto(draft.id, 1, png);
  const photo = await owner.uploadPhoto(draft.id, 0, png);
  await check('Service reserves, uploads and confirms real PNGs and reads them in order', async () => {
    assert.ok(photo.uploadedAt);
    assert.deepEqual((await owner.getById(draft.id)).photos.map(item => item.id), [photo.id, secondPhoto.id]);
    assert.deepEqual(Buffer.from(await (await owner.downloadPhoto(photo)).arrayBuffer()), imageBytes);
  });
  await check('Another cook and buyer cannot get the draft photo by its known path', async () => {
    await assert.rejects(other.downloadPhoto(photo), { name: 'SupabaseDishServiceError' });
    await assert.rejects(buyer.downloadPhoto(photo), { name: 'SupabaseDishServiceError' });
    await assert.rejects(other.deletePhoto(draft.id, photo.id), unauthorized);
  });
  await check('Blob URL can be read and revoked', async () => {
    const handle = await owner.createPhotoUrl(photo);
    try {
      assert.deepEqual(Buffer.from(await (await fetch(handle.url)).arrayBuffer()), imageBytes);
    } finally {
      handle.revoke();
    }
    await assert.rejects(fetch(handle.url));
  });
  await check('Owner removes the extra photo from both the draft and Storage', async () => {
    await owner.deletePhoto(draft.id, secondPhoto.id);
    assert.deepEqual((await owner.getById(draft.id)).photos.map(item => item.id), [photo.id]);
    assert.equal(sql(`select count(*) from storage.objects where bucket_id = 'dish-photos' and name = '${secondPhoto.storagePath}';`), '0');
  });
  await check('Moderator can inspect a submitted dish and its photo, buyer cannot', async () => {
    assert.equal((await owner.setStatus(draft.id, 'submit')).status, 'pending');
    assert.equal((await moderator.getById(draft.id)).status, 'pending');
    assert.equal((await moderator.downloadPhoto(photo)).size, png.size);
    assert.equal(await buyer.getById(draft.id), null);
  });
  await check('Moderator can reject with a reason and approve a corrected submission', async () => {
    async function decide(action, rejection_reason) {
      const submission = await moderatorClient.from('dishes').select('moderation_submission_id').eq('id', draft.id).single();
      assert.ifError(submission.error);
      const result = await moderatorClient.rpc('write_dish', {
        action, dish_id: draft.id, rejection_reason,
        details: { submission_id: submission.data.moderation_submission_id, request_id: randomUUID() },
      }).single();
      assert.ifError(result.error);
      return result.data;
    }
    const rejected = await decide('reject', 'Оновіть опис');
    assert.equal(rejected.moderation_reason, 'Оновіть опис');
    assert.equal((await owner.saveDraft(draft.id, { description: 'Updated' })).status, 'draft');
    await owner.setStatus(draft.id, 'submit');
    assert.equal((await decide('approve')).status, 'published');
  });
  await check('Guest can read published catalog, dish and private-bucket photo through RLS', async () => {
    assert.ok((await guest.listCatalog()).some(item => item.id === draft.id && item.photos[0]?.id === photo.id));
    assert.equal((await buyer.getById(draft.id)).photos[0].id, photo.id);
    assert.equal((await guest.downloadPhoto(photo)).size, png.size);
  });
  await check('Pause hides a public photo and resume makes the listing visible again', async () => {
    assert.equal((await owner.setStatus(draft.id, 'pause')).status, 'paused');
    assert.equal(await guest.getById(draft.id), null);
    await assert.rejects(guest.downloadPhoto(photo), { name: 'SupabaseDishServiceError' });
    assert.equal((await owner.setStatus(draft.id, 'resume')).status, 'published');
  });
  await check('Archive uses the server and hides the dish even from its owner', async () => {
    assert.ok((await owner.archive(draft.id)).deletedAt);
    assert.equal(await owner.getById(draft.id), null);
    await assert.rejects(guest.downloadPhoto(photo), { name: 'SupabaseDishServiceError' });
  });
} finally {
  try {
    if (owner) {
      const uploaded = JSON.parse(sql(`select coalesce(jsonb_agg(jsonb_build_object(
        'id', photo.id, 'dishId', photo.dish_id, 'storagePath', photo.storage_path, 'removedAt', photo.removed_at
      )), '[]'::jsonb) from public.dish_photos as photo join storage.objects as object
        on object.bucket_id = 'dish-photos' and object.name = photo.storage_path
        where photo.dish_id in (${fixtureDishes});`));
      sql(`update public.dishes set deleted_at = null where id in (${fixtureDishes}) and deleted_at is not null;`);
      for (const photo of uploaded) {
        if (photo.removedAt) {
          await owner.deleteDetachedPhoto(photo);
        } else {
          await owner.saveDraft(photo.dishId, {});
          await owner.deletePhoto(photo.dishId, photo.id);
        }
      }
    }
    sql(`begin;
      do $cleanup$ begin
        if exists (select from storage.objects where bucket_id = 'dish-photos'
          and split_part(name, '/', 1) in (select id::text from auth.users where id in (${fixtureUsers})))
        then raise exception 'Fixture Storage objects were not removed'; end if;
      end; $cleanup$;
      ${deleteMessagingFixtures(fixtureDishes)}
      delete from public.dish_photos where dish_id in (${fixtureDishes});
      delete from public.dishes where id in (${fixtureDishes});
      delete from auth.users where id in (${fixtureUsers});
      commit;`);
  } finally {
    await vite.close();
  }
}

console.log(`${count} dish service checks passed. Temporary records and Storage files removed.`);
