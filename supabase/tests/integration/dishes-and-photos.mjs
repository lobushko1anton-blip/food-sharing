import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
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
const fixtureEmails = ['cook', 'other', 'buyer', 'moderator'].map(role => `fs-dishes-${role}-${runId}@example.test`);
const emailList = fixtureEmails.map(email => `'${email}'`).join(', ');
const fixtureOwners = `select id from auth.users where email in (${emailList})`;
const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jkS0AAAAASUVORK5CYII=', 'base64',
);
let checks = 0;
let cook;
let upload;
let detached = false;

function sql(statement) {
  return execFileSync('docker', [
    '--host', dockerHost, 'exec', '-i', 'supabase_db_food-sharing',
    'psql', '-X', '-qAt', '-v', 'ON_ERROR_STOP=1', '-U', 'postgres', '-d', 'postgres',
  ], { input: statement, encoding: 'utf8', timeout: 20_000 }).trim();
}

async function request(path, { token, method = 'GET', body, contentType = 'application/json', profile } = {}) {
  const response = await fetch(origin + path, {
    method,
    headers: {
      apikey: key, ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...(body === undefined ? {} : { 'Content-Type': contentType }),
      ...(profile ? { 'Accept-Profile': profile } : {}),
    },
    body: body === undefined || Buffer.isBuffer(body) ? body : JSON.stringify(body),
    redirect: 'error',
    signal: AbortSignal.timeout(15_000),
  });
  const data = response.headers.get('content-type')?.includes('application/json')
    ? await response.json() : Buffer.from(await response.arrayBuffer());
  return { ok: response.ok, status: response.status, data };
}

function check(condition, label, response) {
  assert.ok(condition, `${label}${response ? ` (HTTP ${response.status}, code ${response.data?.code ?? '—'})` : ''}`);
  console.log(`ok ${++checks} - ${label}`);
}

async function signUp(index, role) {
  const result = await request('/auth/v1/signup', {
    method: 'POST', body: { email: fixtureEmails[index], password, data: { name: 'Dish API Test', role } },
  });
  assert.ok(result.ok && result.data.access_token, `Local Auth signup needs an active session (HTTP ${result.status})`);
  return result.data.access_token;
}

const rpc = (name, token, body) => request(`/rest/v1/rpc/${name}`, { token, method: 'POST', body });
const writeDish = (token, action, dish_id, details) => rpc('write_dish', token, { action, dish_id, details });
const writePhoto = (token, action, dish_id, details) => rpc('write_dish_photo', token, { action, dish_id, ...details });
const table = (name, id, token) => request(`/rest/v1/${name}?id=eq.${encodeURIComponent(id)}`, { token });
const uploadPath = path => `/storage/v1/object/dish-photos/${path}`;
const download = (path, token) => request(`/storage/v1/object/authenticated/dish-photos/${path}`, { token });
const store = (path, token, body = png, contentType = 'image/png') => request(uploadPath(path), {
  token, method: 'POST', body, contentType,
});

try {
  cook = await signUp(0, 'cook');
  const other = await signUp(1, 'cook');
  const buyer = await signUp(2, 'buyer');
  const moderator = await signUp(3, 'buyer');
  sql(`update private.user_roles set role = 'moderator'
      where user_id = (select id from auth.users where email = '${fixtureEmails[3]}');`);

  const created = await writeDish(cook, 'create', undefined, {
    title: 'Soup', description: 'Homemade soup', category: 'Soup', ingredients: ['potato'], is_free: true,
    portions_available: 3, location: 'Pickup', latitude: 50, longitude: 36,
    expires_at: new Date(Date.now() + 86_400_000).toISOString(),
  });
  check(created.ok && created.data.status === 'draft' && /^FS-D-\d{6,}$/.test(created.data.public_code),
    'Cook creates a draft with a public code', created);
  const id = created.data.id;
  const ownCatalog = await table('catalog_dishes', id, cook);
  check(ownCatalog.ok && ownCatalog.data.length === 0, 'Seller catalog excludes the seller’s own draft', ownCatalog);
  const second = await writeDish(cook, 'create', undefined, { title: 'Soup' });
  check(second.ok && second.data.id !== id && second.data.public_code !== created.data.public_code,
    'Same title receives distinct IDs and codes', second);
  const denied = await writeDish(buyer, 'create');
  check(denied.status === 403, 'Buyer cannot create a dish', denied);
  const privateRoles = await request('/rest/v1/user_roles', { token: cook, profile: 'private' });
  check(privateRoles.status === 406 && privateRoles.data.code === 'PGRST106',
    'Data API does not expose the private role schema', privateRoles);
  const otherDraft = await table('dishes', id, other);
  check(otherDraft.ok && otherDraft.data.length === 0, 'Other cook cannot read a known draft ID', otherDraft);
  const otherCatalog = await table('catalog_dishes', id, other);
  check(otherCatalog.ok && otherCatalog.data.length === 0, 'Catalog does not expose a known foreign draft', otherCatalog);
  const anonymousDraft = await table('dishes', id);
  check(anonymousDraft.ok && anonymousDraft.data.length === 0, 'Anon cannot read a known draft ID', anonymousDraft);
  const otherEdit = await writeDish(other, 'save', id, { title: 'Changed' });
  check(otherEdit.status === 403, 'Other cook cannot edit a draft', otherEdit);
  const bypass = await writeDish(cook, 'save', id, { status: 'published' });
  check(bypass.status === 400, 'Owner cannot submit protected fields', bypass);
  const directWrite = await request(`/rest/v1/dishes?id=eq.${encodeURIComponent(id)}`, {
    token: cook, method: 'PATCH', body: { portions_available: 999, owner_id: null, status: 'published' },
  });
  check(directWrite.status === 403, 'Data API denies direct writes to the owner, status and stock fields', directWrite);
  const approveByCook = await writeDish(cook, 'approve', id);
  check(approveByCook.status === 403, 'Owner cannot approve a dish', approveByCook);
  const modDraft = await table('dishes', id, moderator);
  check(modDraft.ok && modDraft.data.length === 0, 'Moderator cannot read a private draft', modDraft);

  const externalPhoto = await writePhoto(cook, 'add', id, {
    photo_position: 0, photo_url: 'https://example.test/photo.png',
  });
  check(externalPhoto.status === 404 && externalPhoto.data.code === 'PGRST202',
    'Data API cannot attach external photo URLs', externalPhoto);
  const reservation = await writePhoto(cook, 'add', id, { photo_position: 0 });
  check(reservation.ok && /^[0-9a-f-]{36}\/[0-9a-f-]{36}$/.test(reservation.data.storage_path),
    'Owner reserves a Storage path', reservation);
  upload = reservation.data;
  const path = upload.storage_path;
  const unrelatedPath = await store(`${path.split('/')[0]}/${randomUUID()}`, cook);
  check(!unrelatedPath.ok, 'Owner can upload only to an active reserved path', unrelatedPath);
  const wrongUpload = await store(path, other);
  check(!wrongUpload.ok, 'Other cook cannot upload to the reserved path', wrongUpload);
  const foreignAttachment = await writePhoto(cook, 'confirm', second.data.id, { photo_id: upload.id });
  check(foreignAttachment.status === 403, 'A photo cannot be attached to a different dish ID', foreignAttachment);
  const sixthPhoto = await writePhoto(cook, 'add', id, { photo_position: 5 });
  check(!sixthPhoto.ok && sixthPhoto.data.code === '23514', 'Data API rejects a sixth photo position', sixthPhoto);
  const badType = await store(path, cook, Buffer.from('unsupported'), 'text/plain');
  check(!badType.ok, 'Storage rejects other MIME types', badType);
  const tooLarge = await store(path, cook, Buffer.alloc(1_000_001), 'image/png');
  check(!tooLarge.ok, 'Storage rejects files over 1 MB', tooLarge);
  const signedUpload = await request(`/storage/v1/object/upload/sign/dish-photos/${path}`, {
    token: cook, method: 'POST', body: {},
  });
  check(!signedUpload.ok, 'Owner cannot mint an upload link that outlives the reservation', signedUpload);
  const uploaded = await store(path, cook);
  check(uploaded.ok, 'Owner uploads a PNG through Storage', uploaded);
  const overwrite = await request(uploadPath(path), {
    token: cook, method: 'PUT', body: png, contentType: 'image/png',
  });
  check(!overwrite.ok, 'Owner cannot overwrite an uploaded object', overwrite);
  const attachedDelete = await request(uploadPath(path), { token: cook, method: 'DELETE' });
  const ownPhoto = await download(path, cook);
  check(ownPhoto.ok && Buffer.compare(ownPhoto.data, png) === 0,
    'Attached object survives a direct delete and is readable by its owner', attachedDelete);
  const privateRead = await download(path, buyer);
  check(!privateRead.ok, 'Buyer cannot download a known draft photo path', privateRead);
  const signedDownload = await request(`/storage/v1/object/sign/dish-photos/${path}`, {
    token: cook, method: 'POST', body: { expiresIn: 60 },
  });
  check(!signedDownload.ok, 'Draft photos cannot get a signed download link', signedDownload);
  const confirmed = await writePhoto(cook, 'confirm', id, { photo_id: upload.id });
  check(confirmed.ok && confirmed.data.uploaded_at, 'Database confirms the actual upload', confirmed);

  const pending = await writeDish(cook, 'submit', id);
  check(pending.ok && pending.data.status === 'pending', 'Owner submits the complete draft', pending);
  const modPhoto = await download(path, moderator);
  check(modPhoto.ok, 'Moderator can read a submitted photo', modPhoto);
  const buyerPending = await table('dishes', id, buyer);
  check(buyerPending.ok && buyerPending.data.length === 0, 'Buyer cannot read a pending dish', buyerPending);
  const approved = await writeDish(moderator, 'approve', id, {
    submission_id: pending.data.moderation_submission_id, request_id: randomUUID(),
  });
  check(approved.ok && approved.data.status === 'published', 'Moderator approves the submission', approved);
  const publicDish = await table('catalog_dishes', id);
  check(publicDish.ok && publicDish.data[0]?.id === id, 'Anon can read the published dish', publicDish);
  const publicPhoto = await download(path);
  check(publicPhoto.ok && Buffer.compare(publicPhoto.data, png) === 0, 'Anon can download a published photo', publicPhoto);
  const paused = await writeDish(cook, 'pause', id);
  check(paused.ok && !(await download(path)).ok, 'Pausing revokes direct public photo access', paused);
  const resumed = await writeDish(cook, 'resume', id);
  assert.ok(resumed.ok && (await download(path)).ok, 'Photo is public again after resuming the dish');
  const archived = await writeDish(cook, 'delete', id);
  check(archived.ok && !(await download(path)).ok && !(await download(path, cook)).ok,
    'Archived photos are inaccessible even to the owner', archived);
  // Restore the disposable fixture locally so its object can be removed through Storage.
  sql(`update public.dishes set deleted_at = null where owner_id in (${fixtureOwners}) and deleted_at is not null;`);
  const deleted = await writeDish(cook, 'delete', second.data.id);
  check(deleted.ok && deleted.data.deleted_at && (await table('dishes', second.data.id, cook)).data.length === 0,
    'Owner can archive their own dish', deleted);
  const reopened = await writeDish(cook, 'save', id);
  assert.ok(reopened.ok, 'Owner reopens the dish for editing');
  const detach = await writePhoto(cook, 'remove', id, { photo_id: upload.id });
  detached = detach.ok;
  check(detached, 'Owner can detach a photo after reopening the dish for editing', detach);
  await request(uploadPath(path), { token: other, method: 'DELETE' });
  check(sql(`select count(*) from storage.objects where bucket_id = 'dish-photos' and name = '${path}';`) === '1',
    'Another cook cannot delete the detached object');
  const removed = await request(uploadPath(path), { token: cook, method: 'DELETE' });
  check(removed.ok && sql(`select count(*) from storage.objects where bucket_id = 'dish-photos'
    and name = '${path}';`) === '0', 'Owner can delete the detached object through Storage', removed);
  upload = undefined;
} finally {
  if (cook && upload) {
    if (!detached) {
      sql(`update public.dishes set deleted_at = null where owner_id in (${fixtureOwners}) and deleted_at is not null;`);
      const draft = await writeDish(cook, 'save', upload.dish_id);
      assert.ok(draft.ok, `Fixture draft cleanup failed (HTTP ${draft.status})`);
      const removal = await writePhoto(cook, 'remove', upload.dish_id, { photo_id: upload.id });
      assert.ok(removal.ok, `Fixture photo detach failed (HTTP ${removal.status})`);
    }
    await request(uploadPath(upload.storage_path), { token: cook, method: 'DELETE' });
  }
  sql(`begin;
    do $cleanup$ begin
      if exists (
        select from storage.objects where bucket_id = 'dish-photos'
        and split_part(name, '/', 1) in (select id::text from auth.users where email in (${emailList}))
      ) then raise exception 'Fixture Storage objects were not removed'; end if;
    end; $cleanup$;
    ${deleteMessagingFixtures(`select id from public.dishes where owner_id in (${fixtureOwners})`)}
    delete from public.dish_photos where dish_id in (select id from public.dishes where owner_id in (${fixtureOwners}));
    delete from public.dishes where owner_id in (${fixtureOwners});
    delete from auth.users where email in (${emailList});
    commit;`);
}

console.log(`${checks} local API checks passed. Test accounts, rows and objects removed.`);
