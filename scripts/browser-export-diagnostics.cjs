'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const { BACKUP_FORMAT, VERSION, KEYS, isRecord, buildExport, photoPrivacyReason } = require('./browser-data-export.cjs');

const roles = ['buyer', 'cook', 'moderator'];
const isId = value => typeof value === 'string' && value.trim() !== '' && !value.includes('\0');
const uuid = /^[\da-f]{8}-[\da-f]{4}-[1-8][\da-f]{3}-[89ab][\da-f]{3}-[\da-f]{12}$/i;
const exactKeys = (value, names) => isRecord(value) && Object.keys(value).length === names.length
  && names.every(name => Object.hasOwn(value, name));

function readCurrentDemoCatalog() {
  const ts = require('typescript');
  const filename = join(__dirname, '../src/data/mockUsers.ts');
  const source = ts.createSourceFile(filename, readFileSync(filename, 'utf8'), ts.ScriptTarget.Latest);
  const catalog = source.statements.filter(ts.isVariableStatement)
    .flatMap(statement => [...statement.declarationList.declarations])
    .find(declaration => ts.isIdentifier(declaration.name) && declaration.name.text === 'DEMO_USERS')?.initializer;
  if (!catalog || !ts.isArrayLiteralExpression(catalog)) throw new Error('demo_manifest_invalid');

  const users = new Map();
  for (const account of catalog.elements) {
    if (!ts.isObjectLiteralExpression(account)) throw new Error('demo_manifest_invalid');
    const literal = name => {
      const node = account.properties.find(property => ts.isPropertyAssignment(property)
        && ts.isIdentifier(property.name) && property.name.text === name)?.initializer;
      return node && ts.isStringLiteral(node) ? node.text : null;
    };
    const id = literal('id');
    const role = literal('role');
    if (!isId(id) || !roles.includes(role) || users.has(id)) throw new Error('demo_manifest_invalid');
    users.set(id, role);
  }
  return users;
}

function validateDemoManifest(manifest) {
  if (!exactKeys(manifest, ['format', 'version', 'source', 'candidates'])
    || manifest.format !== 'food-sharing-demo-user-manifest' || manifest.version !== 1
    || manifest.source !== 'src/data/mockUsers.ts' || !Array.isArray(manifest.candidates)) throw new Error('demo_manifest_invalid');
  const catalog = readCurrentDemoCatalog();
  const candidates = new Map();
  for (const row of manifest.candidates) {
    if (!exactKeys(row, ['legacyId', 'legacyRole']) || !catalog.has(row.legacyId)
      || catalog.get(row.legacyId) !== row.legacyRole || candidates.has(row.legacyId)) throw new Error('demo_manifest_invalid');
    candidates.set(row.legacyId, row.legacyRole);
  }
  if (candidates.size !== catalog.size) throw new Error('demo_manifest_invalid');
  return candidates;
}

function verifyConfirmations(file, exportSha256, sources) {
  const confirmed = new Set();
  if (file === undefined) return confirmed;
  if (!exactKeys(file, ['format', 'version', 'exportSha256', 'mappings'])
    || file.format !== 'food-sharing-identity-confirmations' || file.version !== 1
    || typeof file.exportSha256 !== 'string' || file.exportSha256.toLowerCase() !== exportSha256
    || !Array.isArray(file.mappings)) throw new Error('confirmations_invalid');

  const targetUuids = new Set();
  for (const mapping of file.mappings) {
    if (!exactKeys(mapping, ['legacyId', 'supabaseUserId', 'source', 'confirmed', 'reviewReference'])
      || !['registered_export', 'demo_catalog'].includes(mapping.source)
      || sources.get(mapping.legacyId) !== mapping.source || mapping.confirmed !== true
      || !isId(mapping.reviewReference) || typeof mapping.supabaseUserId !== 'string' || !uuid.test(mapping.supabaseUserId)) {
      throw new Error('confirmations_invalid');
    }
    const target = mapping.supabaseUserId.toLowerCase();
    if (confirmed.has(mapping.legacyId) || targetUuids.has(target)) throw new Error('confirmations_invalid');
    confirmed.add(mapping.legacyId);
    targetUuids.add(target);
  }
  return confirmed;
}

function reportIdentityReview(packet, references, demoUsers, confirmations, exportSha256) {
  const registered = new Map();
  const entry = packet.datasets[KEYS.users];
  if (entry?.state === 'ok' && Array.isArray(entry.data)) {
    for (const row of entry.data) {
      if (isRecord(row) && isId(row.id)) registered.set(row.id, registered.has(row.id) ? null : row);
    }
  }
  const sources = new Map();
  for (const id of new Set([...registered.keys(), ...references.keys()])) {
    const user = registered.get(id);
    const demoRole = demoUsers.get(id);
    const role = user?.role ?? demoRole;
    const expectedRoles = references.get(id) ?? new Set();
    const conflictingRole = role !== undefined && [...expectedRoles].some(expected => expected !== role);
    if (user === null || (user && demoRole) || conflictingRole || (user && !roles.includes(user.role))) {
      sources.set(id, 'ambiguous_or_role_conflict');
    } else {
      sources.set(id, user ? 'registered_export' : demoRole ? 'demo_catalog' : 'unknown');
    }
  }

  const confirmed = verifyConfirmations(confirmations, exportSha256, sources);
  const counts = { confirmedMappings: confirmed.size, registeredExportOnly: 0, demoCandidates: 0, unknownIds: 0, ambiguousOrRoleConflict: 0 };
  const labels = {
    registered_export: 'registeredExportOnly', demo_catalog: 'demoCandidates', unknown: 'unknownIds',
    ambiguous_or_role_conflict: 'ambiguousOrRoleConflict',
  };
  for (const [id, source] of sources) {
    if (!confirmed.has(id)) counts[labels[source]] += 1;
  }
  return counts;
}

function withheldDishPhotos(packet) {
  const issues = Array.isArray(packet.diagnostics?.issues) ? packet.diagnostics.issues : [];
  const slots = new Map();
  for (const issue of issues) {
    if (issue?.key === KEYS.dishes && issue.code === 'withheld_sensitive_value'
      && Number.isSafeInteger(issue.row) && issue.row >= 0 && typeof issue.field === 'string'
      && /^(?:imageUrl|imageUrls\[\d{1,9}\])$/.test(issue.field)) {
      slots.set(`${issue.row}:${issue.field}`, { row: issue.row, field: issue.field });
    }
  }
  return slots;
}

function reportPhotoReview(packet, backup) {
  const expected = withheldDishPhotos(packet);
  const withheldPhotos = expected.size;
  if (backup === undefined) return { withheldPhotos, status: withheldPhotos ? 'backup_required' : 'no_withheld_photos' };

  const source = backup?.rawKeys?.[KEYS.dishes];
  if (backup?.format !== BACKUP_FORMAT || backup.version !== VERSION || backup.origin !== packet.origin
    || source?.state !== 'present' || typeof source.raw !== 'string') throw new Error('photo_backup_mismatch');

  const snapshot = Object.fromEntries(Object.values(KEYS).map(key => [key, key === KEYS.dishes ? source : { state: 'missing' }]));
  const projected = buildExport(snapshot, backup.origin);
  const found = withheldDishPhotos(projected);
  if (projected.datasets[KEYS.dishes].state !== 'ok'
    || !isDeepStrictEqual(projected.datasets[KEYS.dishes], packet.datasets[KEYS.dishes])
    || found.size !== expected.size || [...expected.keys()].some(slot => !found.has(slot))) throw new Error('photo_backup_mismatch');

  const dishes = JSON.parse(source.raw);
  const byReason = {};
  for (const { row, field } of expected.values()) {
    const value = field === 'imageUrl' ? dishes[row].imageUrl : dishes[row].imageUrls[Number(field.slice(10, -1))];
    const reason = photoPrivacyReason(value);
    byReason[reason] = (byReason[reason] ?? 0) + 1;
  }
  return { withheldPhotos, status: 'compared', byReason };
}

module.exports = { validateDemoManifest, reportIdentityReview, reportPhotoReview };
