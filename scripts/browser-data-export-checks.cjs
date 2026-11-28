'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { readFileSync, writeFileSync, mkdtempSync, unlinkSync, rmdirSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { spawnSync } = require('node:child_process');
const { runInNewContext } = require('node:vm');
const { createHash } = require('node:crypto');
const { KEYS, capture, buildExport, buildBackup } = require('./browser-data-export.cjs');
const { validateExport } = require('./validate-browser-export.cjs');
const { validateDemoManifest, reportIdentityReview, reportPhotoReview } = require('./browser-export-diagnostics.cjs');
const manifest = require('../supabase/demo-user-manifest.json');

const origin = 'http://localhost:5173';
const date = '2026-11-28T12:00:00.000Z';
const image = 'https://images.example.test/food.jpg?auto=format&w=640';
const hidden = 'SYNTHETIC_VALUE_TO_EXCLUDE';
const currentUserKey = 'food_sharing_current_user';
const storageKeys = Object.values(KEYS);

function fixture() {
  return {
    [KEYS.users]: [
      { id: 'buyer-legacy', role: 'buyer', password: hidden, access_token: hidden },
      { id: 'cook-legacy', role: 'cook', email: 'cook@example.test' },
      { id: 'moderator-legacy', role: 'moderator' },
    ],
    [KEYS.profiles]: { 'buyer-legacy': { bio: 'Синтетичний профіль', profileLocation: {
      latitude: 50, longitude: 36, source: 'manual', address: { street: 'Тестова', houseNumber: '1', token: hidden },
    } } },
    [KEYS.dishes]: [{ id: 'dish-old', ownerId: 'cook-legacy', seller: { id: 'cook-legacy' }, publicCode: 'FS-D-000001',
      imageUrl: image, imageUrls: [image], status: 'published', portionsAvailable: 0, createdAt: date, expiresAt: '2026-12-12T18:00:00+02:00' }],
    [KEYS.bookings]: [{ id: 'booking-old', dishId: 'dish-old', userId: 'buyer-legacy', status: 'received',
      reference: 'FS-EXAMPLE', portions: 1, createdAt: date, receivedAt: date, dishImageUrl: image }],
    [KEYS.messages]: [{ id: 'message-old', bookingId: 'booking-old', dishId: 'dish-old', fromId: 'buyer-legacy',
      toId: 'cook-legacy', text: 'Тестове повідомлення', createdAt: date }],
    [KEYS.notifications]: [{ id: 'notice-old', userId: 'cook-legacy', dishId: 'dish-old', bookingId: 'booking-old',
      type: 'message', eventKey: 'message:message-old', read: false, createdAt: date, href: '/messages?bookingId=booking-old' }],
    [KEYS.reviews]: [{ id: 'review-old', bookingId: 'booking-old', dishId: 'dish-old', buyerId: 'buyer-legacy', quality: 4, freshness: 5, createdAt: null }],
    [KEYS.moderation]: [{ id: 'decision-old', dishId: 'dish-old', moderatorId: 'moderator-legacy', decision: 'approved', decidedAt: date }],
  };
}

function syntheticStorage(values) {
  const stored = new Map(Object.entries(values));
  const reads = [];
  const methods = {
    getItem(key) {
      reads.push(key);
      assert.ok(storageKeys.includes(key));
      const entry = stored.get(key);
      if (entry instanceof Error) throw entry;
      return entry ?? null;
    },
  };
  const storage = new Proxy(methods, {
    get(target, prop) {
      assert.equal(prop, 'getItem');
      return target[prop];
    },
    set() { assert.fail('Storage write'); },
    deleteProperty() { assert.fail('Storage deletion'); },
  });
  return { storage, reads, stored };
}

function serialise(values) {
  return Object.fromEntries(Object.entries(values).map(([key, value]) => [key, JSON.stringify(value)]));
}

function exportData(values) {
  return buildExport(capture(syntheticStorage(serialise(values)).storage), origin, date);
}

const dataOf = (packet, key) => packet.datasets[key].data;
const jpeg = size => 'data:image/jpeg;base64,' + Buffer.concat([Buffer.from([255, 216, 255]), Buffer.alloc(size - 3, 42)]).toString('base64');

test('reads only the allowlist and distinguishes absent, empty, malformed, and unavailable data', () => {
  const values = { [KEYS.dishes]: '[', [KEYS.bookings]: '[]', [KEYS.profiles]: '[]',
    [KEYS.users]: '[]', [KEYS.moderation]: new Error(hidden), [currentUserKey]: hidden };
  const { storage, reads, stored } = syntheticStorage(values);
  const packet = buildExport(capture(storage), origin, date);
  assert.deepEqual(reads, storageKeys);
  assert.deepEqual(Object.fromEntries(stored), values);
  assert.deepEqual(packet.datasets[KEYS.dishes], { state: 'invalid_json' });
  assert.deepEqual(packet.datasets[KEYS.profiles], { state: 'invalid_shape' });
  assert.deepEqual(packet.datasets[KEYS.bookings], { state: 'ok', count: 0, data: [] });
  assert.deepEqual(packet.datasets[KEYS.messages], { state: 'missing' });
  assert.deepEqual(packet.datasets[KEYS.moderation], { state: 'read_error' });
  assert.equal(JSON.stringify(packet).includes(hidden), false);
});

test('keeps the original source in a separate backup and excludes sensitive fields and links from the packet', () => {
  const values = fixture();
  values[KEYS.messages][0].text = 'password=' + hidden;
  values[KEYS.notifications][0].href = '/messages?access_token=' + hidden;
  values[KEYS.dishes][0].imageUrls = [image, 'https://images.example.test/a.jpg?signature=' + hidden,
    'https://user:' + hidden + '@images.example.test/a.jpg', 'https://images.example.test/a.jpg#' + hidden];
  const source = { ...serialise(values), [currentUserKey]: hidden };
  const { storage, stored } = syntheticStorage(source);
  const snapshot = capture(storage);
  const backup = buildBackup(snapshot, origin, date);
  const packet = buildExport(snapshot, origin, date);
  assert.equal(backup.rawKeys[KEYS.users].raw, source[KEYS.users]);
  assert.ok(backup.rawKeys[KEYS.users].raw.includes(hidden));
  assert.equal(Object.hasOwn(backup.rawKeys, currentUserKey), false);
  assert.throws(() => validateExport(backup), /unsupported_export/);
  assert.equal(JSON.stringify(packet).includes(hidden), false);
  assert.equal(JSON.stringify(packet).includes(currentUserKey), false);
  assert.deepEqual(dataOf(packet, KEYS.dishes)[0].imageUrls, [image, null, null, null]);
  assert.equal(dataOf(packet, KEYS.profiles)['buyer-legacy'].profileLocation.address.street, 'Тестова');
  assert.deepEqual(Object.fromEntries(stored), source);
  const report = validateExport(packet);
  assert.ok(report.issues.some(issue => issue.key === KEYS.dishes && issue.field === 'imageUrls[1]'));
  assert.equal(JSON.stringify(report).includes(hidden), false);
});

test('keeps byte-for-byte large Data URLs, historical IDs, times, status, and gallery order', () => {
  const values = fixture();
  const ordered = [jpeg(999_999), 'data:image/png;base64,iVBORw0KGgo=', image, 'data:image/webp;base64,UklGRi4uLi5XRUJQ'];
  Object.assign(values[KEYS.dishes][0], { imageUrl: ordered[0], imageUrls: ordered });
  const packet = JSON.parse(JSON.stringify(exportData(values)));
  assert.deepEqual(dataOf(packet, KEYS.dishes)[0].imageUrls, ordered);
  assert.equal(dataOf(packet, KEYS.bookings)[0].id, 'booking-old');
  assert.equal(dataOf(packet, KEYS.bookings)[0].reference, 'FS-EXAMPLE');
  assert.equal(dataOf(packet, KEYS.bookings)[0].createdAt, date);
  assert.equal(dataOf(packet, KEYS.bookings)[0].status, 'received');
  assert.equal(dataOf(packet, KEYS.reviews)[0].createdAt, null);
  assert.equal(dataOf(packet, KEYS.notifications)[0].href, '/messages?bookingId=booking-old');
  const report = validateExport(packet);
  assert.equal(report.errors, 0);
  assert.equal(report.stockChecks, 1);
  assert.equal(report.counts[KEYS.users].count, 3);
});

test('reports duplicates, broken references, invalid states and times, and invalid images', () => {
  const values = fixture();
  values[KEYS.dishes][0].imageUrls = [image, jpeg(1_000_001), 'data:image/png;base64,AAAA', 'relative.jpg', 'data:image/gif;base64,R0lGODlh'];
  values[KEYS.dishes].push({ id: 'orphan-dish', ownerId: 'unmapped', status: 'invented', createdAt: '2026-02-29T12:00:00Z', portionsAvailable: -1 });
  values[KEYS.bookings][0].status = 'active';
  values[KEYS.bookings].push({ id: 'booking-orphan', dishId: 'removed-dish', userId: 'buyer-legacy', status: 'other', portions: 0 });
  values[KEYS.messages].push({ ...values[KEYS.messages][0], toId: 'unmapped' });
  values[KEYS.notifications][0].userId = 'moderator-legacy';
  values[KEYS.moderation][0].decidedAt = '2026-11-28';
  const report = validateExport(exportData(values));
  const found = (key, field, row) => report.issues.some(issue => issue.key === key && issue.field === field && issue.row === row);
  assert.deepEqual(report.duplicates, [{ key: KEYS.messages, field: 'id', rows: [0, 1] }]);
  for (const field of ['ownerId', 'createdAt', 'status', 'portionsAvailable']) assert.ok(found(KEYS.dishes, field, 1));
  for (const field of ['dishId', 'portions', 'status']) assert.ok(found(KEYS.bookings, field, 1));
  for (const photo of [1, 2, 3, 4]) assert.ok(found(KEYS.dishes, `imageUrls[${photo}]`, 0));
  assert.ok(report.issues.some(issue => issue.field === 'imageUrls[4]' && issue.reason.includes('Непідтримуваний формат')));
  assert.ok(found(KEYS.messages, 'toId', 1));
  assert.ok(found(KEYS.reviews, 'bookingId', 0));
  assert.ok(found(KEYS.notifications, 'userId', 0));
  assert.ok(found(KEYS.moderation, 'decidedAt', 0));
  assert.doesNotMatch(JSON.stringify(report), /removed-dish|unmapped|buyer-legacy/);
});

test('uses available stock plus the active reserve without subtracting the reserve again', () => {
  const values = fixture();
  values[KEYS.bookings].push({ id: 'booking-active', dishId: 'dish-old', userId: 'buyer-legacy', status: 'active', portions: 2 });
  assert.equal(validateExport(exportData(values)).errors, 0);
  values[KEYS.dishes][0].portionsAvailable = 2_147_483_647;
  assert.ok(validateExport(exportData(values)).issues.some(issue => issue.field === 'portionsAvailable' && issue.reason.includes('активними резервами')));
});

test('browser entry point downloads a local Blob, leaves storage intact, and exits on cancel', async () => {
  const source = readFileSync(join(__dirname, 'browser-data-export.cjs'), 'utf8');
  const values = fixture();
  const raw = serialise(values);
  for (const mode of ['migration', 'backup', 'cancel', 'read_error']) {
    const { storage, reads, stored } = syntheticStorage(raw);
    const alerts = [];
    const window = { location: { origin }, confirm: () => mode !== 'cancel', alert: value => alerts.push(value) };
    window.top = window;
    Object.defineProperty(window, 'localStorage', { get() {
      if (mode === 'read_error') throw new Error(hidden);
      return storage;
    } });
    const forbidden = () => assert.fail('Unexpected network or console access');
    let blob;
    let filename;
    let revoked;
    let removed = false;
    const link = { click() { filename = link.download; }, remove() { removed = true; } };
    class LocalURL extends URL {
      static createObjectURL(data) { blob = data; return 'blob:synthetic'; }
      static revokeObjectURL(url) { revoked = url; }
    }
    runInNewContext(mode === 'backup' ? source.replace("const MODE = 'migration';", "const MODE = 'backup';") : source, {
      window, Blob, URL: LocalURL, setTimeout: callback => callback(), fetch: forbidden, XMLHttpRequest: forbidden,
      console: { log: forbidden, error: forbidden }, document: { createElement: () => link, body: { append() {} } },
    });
    assert.deepEqual(Object.fromEntries(stored), raw);
    if (mode === 'cancel') {
      assert.deepEqual(reads, []);
      assert.equal(blob, undefined);
      continue;
    }
    assert.equal(blob.type, 'application/json');
    assert.equal(revoked, 'blob:synthetic');
    assert.equal(removed, true);
    assert.equal(alerts.join(' ').includes(hidden), false);
    const packet = JSON.parse(await blob.text());
    if (mode === 'read_error') {
      assert.deepEqual(reads, []);
      assert.equal(packet.datasets[KEYS.users].state, 'read_error');
    } else {
      assert.deepEqual(reads, storageKeys);
    }
    assert.ok(filename.startsWith(packet.format));
    if (mode === 'backup') assert.equal(packet.rawKeys[KEYS.users].raw, raw[KEYS.users]);
  }
});

test('offline CLI reports outcomes and leaves every input untouched', t => {
  const folder = mkdtempSync(join(tmpdir(), 'food-sharing-export-test-'));
  const input = join(folder, 'synthetic.json');
  t.after(() => { unlinkSync(input); rmdirSync(folder); });
  const exe = join(__dirname, 'validate-browser-export.cjs');
  const values = fixture();
  const packet = exportData(values);
  const broken = { ...packet, exportedAt: 'bad', diagnostics: { issues: [{
    key: KEYS.users, row: 0, code: 'invalid_field_shape', field: hidden,
  }] } };
  for (const [data, code] of [[JSON.stringify(packet), 0], [JSON.stringify(broken), 1],
    [JSON.stringify({ format: 'food-sharing-browser-backup' }), 2], ['{invalid-json', 2]]) {
    writeFileSync(input, data);
    const { status, stdout, stderr } = spawnSync(process.execPath, [exe, input], { encoding: 'utf8' });
    assert.equal(status, code, stderr);
    assert.equal(readFileSync(input, 'utf8'), data);
    assert.equal((stdout + stderr).includes(hidden), false);
    if (code === 1) assert.equal(JSON.parse(stdout).errors, 2);
  }
});

test('summary counts distinct unresolved links and demo ID candidates without exposing records', t => {
  const values = fixture();
  const ambiguousId = 'synthetic-duplicate-account';
  const absentId = 'synthetic-unresolved-target';
  const demoId = 'user-mod-1';
  values[KEYS.users].push({ id: ambiguousId, role: 'buyer' }, { id: ambiguousId, role: 'buyer' });
  values[KEYS.moderation] = [demoId, demoId, 'buyer-legacy'].map((moderatorId, index) =>
    ({ ...values[KEYS.moderation][0], id: `decision-${index}`, moderatorId }));
  values[KEYS.messages] = [demoId, ambiguousId, undefined, absentId].map((fromId, index) => ({
    id: `message-${index}`, fromId, toId: 'cook-legacy', text: hidden, createdAt: date,
    dishId: fromId === absentId ? absentId : 'dish-old',
  }));
  values[KEYS.reviews][0].bookingId = absentId;

  const folder = mkdtempSync(join(tmpdir(), 'food-sharing-export-test-'));
  const input = join(folder, 'synthetic.json');
  t.after(() => { unlinkSync(input); rmdirSync(folder); });
  const source = JSON.stringify(exportData(values));
  writeFileSync(input, source);
  const exe = join(__dirname, 'validate-browser-export.cjs');
  const { status, stdout, stderr } = spawnSync(process.execPath, [exe, '--summary', input], { encoding: 'utf8' });

  assert.equal(status, 1, stderr);
  assert.equal(readFileSync(input, 'utf8'), source);
  for (const value of [hidden, demoId, ambiguousId, absentId, 'cook@example.test', 'decision-0', origin]) {
    assert.equal((stdout + stderr).includes(value), false);
  }
  const report = JSON.parse(stdout);
  assert.equal(report.errors, 10);
  assert.deepEqual(report.errorsByCode, {
    duplicate_value: 1, user_not_in_export: 4, ambiguous_user_id: 1, invalid_user_id: 1,
    unresolved_dish_link: 1, unconfirmed_review_booking: 1, user_role_mismatch: 1,
  });
  assert.equal(report.errorsByStorageKey[KEYS.moderation], 3);
  assert.equal(report.errorsByField.moderatorId, 3);
  assert.deepEqual(report.unconfirmedLinks, {
    uniqueLinks: 7, uniqueTargetsByType: { user: 4, dish: 1, booking: 1 }, issuesWithoutId: 1,
  });
  assert.deepEqual(report.usersMissingFromExport, {
    uniqueIds: 2, uniqueIdsMatchingCurrentDemoCatalog: 1, occurrencesMatchingCurrentDemoCatalog: 3,
  });
  for (const breakdown of [report.errorsByCode, report.errorsByStorageKey, report.errorsByField]) {
    assert.equal(Object.values(breakdown).reduce((sum, count) => sum + count, 0), report.errors);
  }
  for (const field of ['issues', 'duplicates', 'origin', 'exportedAt']) assert.equal(Object.hasOwn(report, field), false);
});

test('manifest candidates require explicit confirmations tied to the historical ID and export', () => {
  const demos = validateDemoManifest(manifest);
  assert.equal(demos.size, 5);
  assert.deepEqual([...demos.values()].sort(), ['buyer', 'cook', 'cook', 'cook', 'moderator']);
  assert.throws(() => validateDemoManifest({ ...manifest, candidates: manifest.candidates.map((row, index) =>
    index === 0 ? { ...row, legacyId: 'changed-historical-id' } : row) }), /demo_manifest_invalid/);

  const packet = exportData(fixture());
  const missingId = 'outside-demo-catalog';
  const references = new Map([...demos].map(([id, role]) => [id, new Set([role])]));
  references.set(missingId, new Set(['buyer']));
  const hash = createHash('sha256').update(JSON.stringify(packet)).digest('hex');
  const count = file => reportIdentityReview(packet, references, demos, file, hash);
  assert.deepEqual(count(), { confirmedMappings: 0, registeredExportOnly: 3, demoCandidates: 5, unknownIds: 1, ambiguousOrRoleConflict: 0 });

  const [demoId] = demos.keys();
  const mapping = { legacyId: demoId, supabaseUserId: 'f6601533-e174-4e4d-88a2-2a7359c8ac00', source: 'demo_catalog',
    confirmed: true, reviewReference: 'synthetic-review' };
  const approvals = { format: 'food-sharing-identity-confirmations', version: 1, exportSha256: hash.toUpperCase(), mappings: [mapping] };
  assert.equal(count(approvals).confirmedMappings, 1);
  assert.equal(count(approvals).demoCandidates, 4);
  assert.equal(count(approvals).unknownIds, 1);
  assert.throws(() => count({ ...approvals, exportSha256: '0'.repeat(64) }), /confirmations_invalid/);
  for (const invalid of [{ ...mapping, legacyId: missingId }, { ...mapping, source: 'registered_export' }, { ...mapping, confirmed: false }]) {
    assert.throws(() => count({ ...approvals, mappings: [invalid] }), /confirmations_invalid/);
  }
  references.set(demoId, new Set(['moderator']));
  assert.equal(count().ambiguousOrRoleConflict, 1);
  assert.throws(() => count(approvals), /confirmations_invalid/);
  references.set(demoId, new Set(['buyer']));
  assert.throws(() => count({ ...approvals, mappings: [mapping, { ...mapping,
    legacyId: 'buyer-legacy', source: 'registered_export', supabaseUserId: mapping.supabaseUserId.toUpperCase(),
  }] }), /confirmations_invalid/);
});

test('photo review distinguishes signed URLs from unapproved parameters and reruns read-only', t => {
  const values = fixture();
  const signed = 'https://images.example.test/signed/photo.webp?token=' + hidden;
  const external = 'https://images.example.test/other.png?utm_source=' + hidden;
  values[KEYS.dishes][0].imageUrls = [image, signed, external];
  values[KEYS.moderation][0].moderatorId = 'user-mod-1';
  const snapshot = capture(syntheticStorage(serialise(values)).storage);
  const packet = buildExport(snapshot, origin, date);
  const backup = buildBackup(snapshot, origin, date);
  assert.deepEqual(dataOf(packet, KEYS.dishes)[0].imageUrls, [image, null, null]);
  assert.deepEqual(reportPhotoReview(packet), { withheldPhotos: 2, status: 'backup_required' });
  const expected = { withheldPhotos: 2, status: 'compared', byReason: {
    signed_or_private_path: 1, query_parameter_outside_allowlist: 1,
  } };
  assert.deepEqual(reportPhotoReview(packet, backup), expected);
  assert.throws(() => reportPhotoReview(packet, { ...backup, origin: 'https://other.example.test' }), /photo_backup_mismatch/);
  const changed = structuredClone(values);
  changed[KEYS.dishes][0].imageUrls[1] = null;
  const unmatched = buildBackup(capture(syntheticStorage(serialise(changed)).storage), origin, date);
  assert.throws(() => reportPhotoReview(packet, unmatched), /photo_backup_mismatch/);

  const folder = mkdtempSync(join(tmpdir(), 'food-sharing-export-test-'));
  const input = join(folder, 'synthetic.json');
  const raw = join(folder, 'synthetic-backup.json');
  const approvalsPath = join(folder, 'synthetic-confirmations.json');
  const packetText = JSON.stringify(packet);
  const backupText = JSON.stringify(backup);
  const approvalsText = JSON.stringify({ format: 'food-sharing-identity-confirmations', version: 1,
    exportSha256: createHash('sha256').update(packetText).digest('hex'),
    mappings: [{ legacyId: 'user-mod-1', supabaseUserId: 'f6601533-e174-4e4d-88a2-2a7359c8ac00',
      source: 'demo_catalog', confirmed: true, reviewReference: hidden }],
  });
  const entries = [[input, packetText], [raw, backupText], [approvalsPath, approvalsText]];
  for (const [path, text] of entries) writeFileSync(path, text);
  t.after(() => { for (const [path] of entries) unlinkSync(path); rmdirSync(folder); });
  const command = [join(__dirname, 'validate-browser-export.cjs'), '--summary', input, '--photo-backup', raw, '--confirmations', approvalsPath];
  const results = [spawnSync(process.execPath, command, { encoding: 'utf8' }), spawnSync(process.execPath, command, { encoding: 'utf8' })];
  assert.equal(results[0].stdout, results[1].stdout);
  for (const { status, stdout, stderr } of results) {
    assert.equal(status, 1, stderr);
    assert.equal((stdout + stderr).includes(hidden), false);
    assert.doesNotMatch(stdout, /https?:|f6601533|user-mod-1/);
    const report = JSON.parse(stdout);
    assert.deepEqual(report.photoReview, expected);
    assert.equal(report.identityReview.confirmedMappings, 1);
    assert.equal(report.errorsByCode.user_not_in_export, 1);
  }
  for (const [path, text] of entries) assert.equal(readFileSync(path, 'utf8'), text);
});
