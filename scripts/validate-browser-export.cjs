'use strict';

const { readFileSync } = require('node:fs');
const { join } = require('node:path');
const { createHash } = require('node:crypto');
const {
  FORMAT, VERSION, KEYS, isRecord, duplicateGroups, diagnosticField, imageData, privatePhotoUrl,
} = require('./browser-data-export.cjs');

const MAX_IMAGE_BYTES = 1_000_000;
const MAX_PORTIONS = 2_147_483_647;
const dishStatuses = ['draft', 'pending', 'published', 'paused', 'rejected'];
const bookingStatuses = ['active', 'received', 'cancelled'];
const roles = ['buyer', 'cook', 'moderator'];

const isId = value => typeof value === 'string' && value.trim() !== '' && !value.includes('\0');
const validPortions = (value, minimum) => Number.isInteger(value) && value >= minimum && value <= MAX_PORTIONS;

function isDate(value) {
  if (typeof value !== 'string') return false;
  const parts = /^(\d{4})-(\d{2})-(\d{2})T(?:[01]\d|2[0-3]):[0-5]\d(?::[0-5]\d(?:\.\d{1,6})?)?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.exec(value);
  if (!parts || !Number.isFinite(Date.parse(value))) return false;
  const [, y, m, d] = parts.map(Number);
  const leap = y % 4 === 0 && (y % 100 !== 0 || y % 400 === 0);
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  return y >= 1 && m >= 1 && m <= 12 && d >= 1 && d <= days[m - 1];
}

function photoIssue(value) {
  if (typeof value !== 'string' || !value.trim()) return 'Фото має бути непорожнім рядком.';
  if (/^data:/i.test(value.trimStart()) && !imageData.test(value)) return 'Очікується Data URL JPEG, PNG або WebP у base64.';
  if (privatePhotoUrl(value)) return 'URL або Data URL потребує ручної перевірки через можливі секрети.';
  const data = imageData.exec(value);
  if (data) {
    const payload = value.slice(data[0].length);
    if (!payload || payload.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(payload)) {
      return 'Data URL містить некоректне base64.';
    }
    const size = payload.length * 3 / 4 - (payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0);
    if (size > MAX_IMAGE_BYTES) return 'Розкодоване фото перевищує 1 000 000 байтів.';
    const header = Buffer.from(payload.slice(0, 16), 'base64');
    const mime = data[1].toLowerCase();
    const matches = mime === 'jpeg' ? header.subarray(0, 3).equals(Buffer.from([255, 216, 255]))
      : mime === 'png' ? header.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))
        : header.toString('ascii', 0, 4) === 'RIFF' && header.toString('ascii', 8, 12) === 'WEBP';
    return matches ? null : 'Сигнатура файлу не відповідає MIME в Data URL.';
  }
  try {
    if (/^https?:\/\//i.test(value) && new URL(value).hostname) return null;
  } catch { /* Report malformed URLs without displaying them. */ }
  return 'Очікується Data URL JPEG, PNG, WebP або абсолютний URL HTTP(S).';
}

// The report contains dataset names, row indices and reasons only. Field values never enter it.
function validateExport(packet, { onUnresolvedLink, onUserReference } = {}) {
  if (!isRecord(packet) || packet.format !== FORMAT || packet.version !== VERSION || !isRecord(packet.datasets)) {
    throw new Error('unsupported_export');
  }

  const knownKeys = new Set(Object.values(KEYS));
  const issues = [];
  const counts = {};
  const datasets = {};
  const flag = (key, row, field, code, reason, severity = 'error') => issues.push({ key, row, field, code, reason, severity });
  const flagLink = (key, row, field, target, id, code, reason) => {
    flag(key, row, field, code, reason);
    onUnresolvedLink?.({ key, field, target, id: isId(id) ? id : null, code });
  };
  const checkDate = (key, index, row, field, required = false) => {
    const value = row[field];
    if (!required && value == null) return;
    if (!isDate(value)) flag(key, index, field, 'invalid_date', 'Потрібна дійсна дата ISO 8601 з часовим поясом.');
  };

  if (!isDate(packet.exportedAt)) flag('package', null, 'exportedAt', 'invalid_date', 'Некоректний час знімка.');
  try {
    const origin = new URL(packet.origin);
    if (!['http:', 'https:'].includes(origin.protocol) || origin.origin !== packet.origin) throw new Error('invalid_origin');
  } catch {
    flag('package', null, 'origin', 'invalid_origin', 'Потрібен точний origin HTTP(S).');
  }
  if (Object.keys(packet.datasets).some(key => !knownKeys.has(key))) {
    flag('package', null, 'datasets', 'unexpected_storage_key', 'Знайдено ключ поза дозволеним списком.');
  }

  for (const key of knownKeys) {
    const entry = packet.datasets[key];
    const profiles = key === KEYS.profiles;
    if (entry?.state === 'ok' && (profiles ? isRecord(entry.data) : Array.isArray(entry.data))) {
      datasets[key] = entry;
      const count = profiles ? Object.keys(entry.data).length : entry.data.length;
      counts[key] = { state: 'ok', count };
      if (entry.count !== count) flag(key, null, 'count', 'record_count_mismatch', 'Зазначена кількість відрізняється від фактичної.');
      continue;
    }
    const explanations = {
      missing: 'Ключ відсутній у браузері.',
      read_error: 'Браузер не дозволив прочитати ключ.',
      invalid_json: 'Значення ключа не є коректним JSON.',
      invalid_shape: 'Значення має неочікувану структуру.',
    };
    const state = Object.hasOwn(explanations, entry?.state) ? entry.state : 'invalid_package_entry';
    counts[key] = { state, count: null };
    flag(key, null, '', state, explanations[state] ?? 'Ключ відсутній у пакеті або запис пакета пошкоджений.',
      state === 'missing' && !Object.hasOwn(entry, 'data') ? 'warning' : 'error');
    if (state === 'missing' && Object.hasOwn(entry, 'data')) flag(key, null, 'data', 'unexpected_dataset_data', 'Відсутній ключ не повинен містити записи.');
  }

  const sourceIssues = Array.isArray(packet.diagnostics?.issues) ? packet.diagnostics.issues : [];
  const issueReasons = {
    withheld_sensitive_value: 'Поле або ключ профілю пропущено через можливий секрет.',
    unsupported_photo_data_url: 'Непідтримуваний формат Data URL пропущено. Підтримуються JPEG, PNG і WebP у base64.',
    invalid_record: 'Вихідний запис не був об’єктом.',
    invalid_field_shape: 'Поле мало неочікуваний тип у вихідних даних.',
  };
  for (const issue of sourceIssues) {
    if (!knownKeys.has(issue?.key) || !Object.hasOwn(issueReasons, issue.code)) continue;
    if (!Number.isSafeInteger(issue.row) || issue.row < 0) continue;
    flag(issue.key, issue.row, diagnosticField(issue.key, issue.field), issue.code, issueReasons[issue.code]);
  }

  const duplicates = duplicateGroups(datasets);
  for (const group of duplicates) {
    flag(group.key, group.rows[0], group.field, 'duplicate_value', 'Повтор значення в індексах ' + group.rows.join(', ') + '.');
  }

  const valid = {};
  for (const key of knownKeys) {
    const data = datasets[key]?.data;
    const rows = key === KEYS.profiles ? Object.entries(data ?? {}) : (data ?? []).map((row, index) => [index, row]);
    valid[key] = [];
    rows.forEach(([id, row], index) => {
      if (!isRecord(row)) {
        flag(key, index, '', 'invalid_record', 'Запис не є об’єктом.');
        return;
      }
      if (!isId(key === KEYS.profiles ? id : row.id)) flag(key, index, 'id', 'invalid_record_id', 'Відсутній або некоректний текстовий ID.');
      valid[key].push({ row, index, id });
    });
  }

  function identityLookup(key) {
    const values = new Map();
    for (const { row } of valid[key]) {
      if (!isId(row.id)) continue;
      values.set(row.id, values.has(row.id) ? null : row);
    }
    return values;
  }

  const users = identityLookup(KEYS.users);
  const dishes = identityLookup(KEYS.dishes);
  const bookings = identityLookup(KEYS.bookings);

  function userLink(key, index, field, id, role) {
    const user = users.get(id);
    if (isId(id)) onUserReference?.(id, role);
    if (!isId(id)) flagLink(key, index, field, 'user', id, 'invalid_user_id', 'ID користувача відсутній або некоректний.');
    else if (user === undefined) flagLink(key, index, field, 'user', id, 'user_not_in_export', 'Користувач відсутній в експорті.');
    else if (user === null) flagLink(key, index, field, 'user', id, 'ambiguous_user_id', 'ID користувача неоднозначний в експорті.');
    else if (role && user.role !== role) flagLink(key, index, field, 'user', id, 'user_role_mismatch', 'Збережена роль користувача суперечить його зв’язку із записом.');
  }

  function dishLink(key, index, id) {
    const dish = dishes.get(id);
    if (!dish) flagLink(key, index, 'dishId', 'dish', id, 'unresolved_dish_link', 'Оголошення відсутнє або його ID неоднозначний.');
    return dish;
  }

  function checkPhoto(key, index, field, value) {
    const reason = photoIssue(value);
    if (reason) flag(key, index, field, 'invalid_photo', reason);
  }

  for (const { row, index } of valid[KEYS.users]) {
    if (!roles.includes(row.role)) flag(KEYS.users, index, 'role', 'invalid_role', 'Непідтримувана роль користувача.');
    if (row.avatarUrl != null && row.avatarUrl !== '') checkPhoto(KEYS.users, index, 'avatarUrl', row.avatarUrl);
  }
  for (const { id, index } of valid[KEYS.profiles]) {
    if (isId(id)) userLink(KEYS.profiles, index, 'id', id);
  }
  for (const { row, index } of valid[KEYS.dishes]) {
    const key = KEYS.dishes;
    userLink(key, index, 'ownerId', row.ownerId, 'cook');
    if (row.seller?.id != null && row.seller.id !== row.ownerId) {
      flag(key, index, 'seller.id', 'dish_seller_mismatch', 'Знімок продавця суперечить ownerId.');
    }
    if (!dishStatuses.includes(row.status)) flag(key, index, 'status', 'invalid_status', 'Непідтримуваний статус оголошення.');
    if (!validPortions(row.portionsAvailable, 0)) {
      flag(key, index, 'portionsAvailable', 'invalid_portions', 'Очікується невід’ємне ціле число в межах PostgreSQL integer.');
    }
    checkDate(key, index, row, 'createdAt', true);
    checkDate(key, index, row, 'updatedAt');
    if (row.status !== 'draft' || row.expiresAt !== '') {
      checkDate(key, index, row, 'expiresAt', dishStatuses.includes(row.status) && row.status !== 'draft');
    }
    if (isDate(row.createdAt) && isDate(row.updatedAt) && Date.parse(row.updatedAt) < Date.parse(row.createdAt)) {
      flag(key, index, 'updatedAt', 'date_conflict', 'Дата оновлення передує створенню оголошення.');
    }
    if (row.imageUrl != null && row.imageUrl !== '') checkPhoto(key, index, 'imageUrl', row.imageUrl);
    if (Array.isArray(row.imageUrls)) {
      if (row.imageUrls.length > 5) flag(key, index, 'imageUrls', 'too_many_photos', 'Галерея перевищує п’ять позицій.');
      row.imageUrls.forEach((image, photo) => {
        if (photo === 0 && image === row.imageUrl && image) return;
        checkPhoto(key, index, 'imageUrls[' + photo + ']', image);
      });
      if (row.imageUrl && row.imageUrl !== row.imageUrls[0]) {
        flag(key, index, 'imageUrl', 'cover_mismatch', 'Обкладинка відрізняється від першої позиції галереї.', 'warning');
      }
    } else if (row.imageUrls != null) flag(key, index, 'imageUrls', 'invalid_gallery', 'Галерея має бути масивом.');
    if (['pending', 'published', 'paused'].includes(row.status)
      && !(Array.isArray(row.imageUrls) ? row.imageUrls.some(isId) : isId(row.imageUrl))) {
      flag(key, index, 'imageUrls', 'missing_photo', 'Для цього статусу потрібне фото.');
    }
  }

  const activeReserves = new Map();
  for (const { row, index } of valid[KEYS.bookings]) {
    const key = KEYS.bookings;
    const dish = dishLink(key, index, row.dishId);
    userLink(key, index, 'userId', row.userId, 'buyer');
    const seller = row.sellerId ?? dish?.ownerId;
    userLink(key, index, 'sellerId', seller, 'cook');
    if (seller && seller === row.userId) flag(key, index, 'sellerId', 'self_booking', 'Покупець і продавець збігаються.');
    if (dish && row.sellerId != null && row.sellerId !== dish.ownerId) flagLink(key, index, 'sellerId', 'user', row.sellerId, 'booking_seller_mismatch', 'Продавець не є власником оголошення.');
    if (!bookingStatuses.includes(row.status)) flag(key, index, 'status', 'invalid_status', 'Непідтримуваний статус бронювання.');
    if (!validPortions(row.portions, 1)) {
      flag(key, index, 'portions', 'invalid_portions', 'Кількість заброньованих порцій має бути додатним цілим числом у межах PostgreSQL integer.');
    } else if (row.status === 'active' && dish && bookings.get(row.id) === row) {
      activeReserves.set(row.dishId, (activeReserves.get(row.dishId) ?? 0n) + BigInt(row.portions));
    }
    for (const field of ['createdAt', 'pickupAt', 'cancelledAt', 'receivedAt']) checkDate(key, index, row, field);
    for (const [field, status] of [['receivedAt', 'received'], ['cancelledAt', 'cancelled']]) {
      if (isDate(row[field]) && (row.status !== status
        || (isDate(row.createdAt) && Date.parse(row[field]) < Date.parse(row.createdAt)))) {
        flag(key, index, field, 'date_conflict', 'Дата події суперечить статусу або передує створенню бронювання.');
      }
    }
    if (row.dishImageUrl != null && row.dishImageUrl !== '') checkPhoto(key, index, 'dishImageUrl', row.dishImageUrl);
  }

  let stockChecks = 0;
  for (const { row, index } of valid[KEYS.dishes]) {
    if (dishes.get(row.id) !== row || !validPortions(row.portionsAvailable, 0)) continue;
    const reserved = activeReserves.get(row.id) ?? 0n;
    const capacity = BigInt(row.portionsAvailable) + reserved;
    stockChecks += 1;
    if (capacity > BigInt(MAX_PORTIONS)) {
      flag(KEYS.dishes, index, 'portionsAvailable', 'stock_overflow', 'Доступний залишок разом з активними резервами перевищує PostgreSQL integer.');
    }
  }

  for (const { row, index } of valid[KEYS.messages]) {
    const key = KEYS.messages;
    const dish = dishLink(key, index, row.dishId);
    for (const field of ['fromId', 'toId']) userLink(key, index, field, row[field]);
    if (row.fromId === row.toId) flag(key, index, 'toId', 'self_message', 'Відправник і одержувач збігаються.');
    if (row.bookingId != null) {
      const booking = bookings.get(row.bookingId);
      const seller = booking?.sellerId ?? dish?.ownerId;
      const pair = new Set([row.fromId, row.toId]);
      if (!booking || booking.dishId !== row.dishId || !pair.has(booking.userId) || !pair.has(seller)) {
        flagLink(key, index, 'bookingId', 'booking', row.bookingId, 'unresolved_booking_link', 'Бронювання відсутнє або не відповідає оголошенню й учасникам.');
      }
    } else if (dish && ![row.fromId, row.toId].includes(dish.ownerId)) {
      flagLink(key, index, 'dishId', 'dish', row.dishId, 'dialog_owner_mismatch', 'Серед учасників загального діалогу немає власника страви.');
    }
    checkDate(key, index, row, 'createdAt', true);
  }

  for (const { row, index } of valid[KEYS.notifications]) {
    const key = KEYS.notifications;
    userLink(key, index, 'userId', row.userId);
    if (row.dishId != null) dishLink(key, index, row.dishId);
    if (row.bookingId != null) {
      const booking = bookings.get(row.bookingId);
      if (!booking || (row.dishId != null && row.dishId !== booking.dishId)) {
        flagLink(key, index, 'bookingId', 'booking', row.bookingId, 'unresolved_booking_link', 'Бронювання відсутнє або не відповідає оголошенню сповіщення.');
      } else if (![booking.userId, booking.sellerId ?? dishes.get(booking.dishId)?.ownerId].includes(row.userId)) {
        flagLink(key, index, 'userId', 'user', row.userId, 'notification_recipient_mismatch', 'Одержувач сповіщення не є учасником бронювання.');
      }
    }
    if (row.type != null && !['booking', 'message', 'moderation', 'expiration', 'review'].includes(row.type)) {
      flag(key, index, 'type', 'invalid_notification_type', 'Непідтримуваний тип сповіщення.');
    }
    checkDate(key, index, row, 'createdAt', true);
  }

  for (const { row, index } of valid[KEYS.reviews]) {
    const key = KEYS.reviews;
    userLink(key, index, 'buyerId', row.buyerId, 'buyer');
    dishLink(key, index, row.dishId);
    const booking = bookings.get(row.bookingId);
    if (!booking || booking.status !== 'received' || booking.dishId !== row.dishId || booking.userId !== row.buyerId) {
      flagLink(key, index, 'bookingId', 'booking', row.bookingId, 'unconfirmed_review_booking', 'Відгук не має однозначної заявки зі статусом received та відповідними покупцем і стравою.');
    }
    for (const field of ['quality', 'freshness']) {
      if (!Number.isInteger(row[field]) || row[field] < 1 || row[field] > 5) {
        flag(key, index, field, 'invalid_rating', 'Оцінка має бути цілим числом від 1 до 5.');
      }
    }
    checkDate(key, index, row, 'createdAt');
  }

  for (const { row, index } of valid[KEYS.moderation]) {
    const key = KEYS.moderation;
    userLink(key, index, 'moderatorId', row.moderatorId, 'moderator');
    dishLink(key, index, row.dishId);
    if (!['approved', 'rejected'].includes(row.decision)) flag(key, index, 'decision', 'invalid_moderation_decision', 'Непідтримуване рішення модератора.');
    if (row.decision === 'rejected' && !isId(row.reason)) flag(key, index, 'reason', 'missing_rejection_reason', 'Відсутня причина відхилення.');
    checkDate(key, index, row, 'decidedAt', true);
  }

  const errors = issues.filter(issue => issue.severity === 'error').length;
  return { counts, issues, duplicates, stockChecks, errors, warnings: issues.length - errors };
}

function tally(items, label) {
  const counts = new Map();
  for (const item of items) {
    const key = label(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return Object.fromEntries(counts);
}

function summarizeExport(packet, demoUsers, confirmations, exportSha256, photoBackup) {
  const { reportIdentityReview, reportPhotoReview } = require('./browser-export-diagnostics.cjs');
  const uniqueLinks = new Set();
  const targetIds = { user: new Set(), dish: new Set(), booking: new Set() };
  const missingUserIds = new Set();
  const references = new Map();
  let issuesWithoutId = 0;
  let demoCandidateOccurrences = 0;
  const report = validateExport(packet, {
    onUserReference(id, role) {
      if (!references.has(id)) references.set(id, new Set());
      if (role) references.get(id).add(role);
    },
    onUnresolvedLink({ key, field, target, id, code }) {
      if (id === null) {
        issuesWithoutId += 1;
        return;
      }
      uniqueLinks.add(JSON.stringify([key, field, target, id]));
      targetIds[target].add(id);
      if (code === 'user_not_in_export') {
        missingUserIds.add(id);
        if (demoUsers.has(id)) demoCandidateOccurrences += 1;
      }
    },
  });
  const errors = report.issues.filter(issue => issue.severity === 'error');
  const uniqueDemoCandidates = [...missingUserIds].filter(id => demoUsers.has(id)).length;
  return {
    errors: report.errors,
    warnings: report.warnings,
    duplicateGroups: report.duplicates.length,
    stockChecks: report.stockChecks,
    errorsByCode: tally(errors, issue => issue.code),
    errorsByStorageKey: tally(errors, issue => issue.key),
    errorsByField: tally(errors, issue => issue.field.replace(/\[\d+\]/g, '[]') || '(dataset)'),
    unconfirmedLinks: {
      uniqueLinks: uniqueLinks.size,
      uniqueTargetsByType: Object.fromEntries(Object.entries(targetIds).map(([type, ids]) => [type, ids.size])),
      issuesWithoutId,
    },
    usersMissingFromExport: {
      uniqueIds: missingUserIds.size,
      uniqueIdsMatchingCurrentDemoCatalog: uniqueDemoCandidates,
      occurrencesMatchingCurrentDemoCatalog: demoCandidateOccurrences,
    },
    identityReview: reportIdentityReview(packet, references, demoUsers, confirmations, exportSha256),
    photoReview: reportPhotoReview(packet, photoBackup),
  };
}

const parseJson = bytes => JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));

function main(args) {
  const summary = args[0] === '--summary';
  if (summary) args = args.slice(1);
  const [filename, ...options] = args;
  const usage = () => {
    console.error('Використання — node scripts/validate-browser-export.cjs [--summary] "<експорт.json>" [--manifest "<маніфест.json>"] [--confirmations "<підтвердження.json>"] [--photo-backup "<сира-копія.json>"]');
    return 2;
  };
  if (!filename || filename.startsWith('--') || (!summary && options.length) || options.length % 2) return usage();
  const paths = new Map();
  for (let index = 0; index < options.length; index += 2) {
    const [option, path] = options.slice(index, index + 2);
    if (!['--manifest', '--confirmations', '--photo-backup'].includes(option) || paths.has(option) || !path || path.startsWith('--')) return usage();
    paths.set(option, path);
  }
  let bytes;
  let packet;
  try {
    bytes = readFileSync(filename);
    packet = parseJson(bytes);
  } catch {
    console.error('Не вдалося прочитати файл або його вміст не є коректним JSON.');
    return 2;
  }
  let demoUsers, confirmations, exportSha256, photoBackup;
  const read = path => parseJson(readFileSync(path));
  let input = '--manifest';
  try {
    if (summary) {
      const { validateDemoManifest } = require('./browser-export-diagnostics.cjs');
      demoUsers = validateDemoManifest(read(paths.get(input) ?? join(__dirname, '../supabase/demo-user-manifest.json')));
      input = '--confirmations';
      if (paths.has(input)) {
        confirmations = read(paths.get(input));
        exportSha256 = createHash('sha256').update(bytes).digest('hex');
      }
      input = '--photo-backup';
      if (paths.has(input)) photoBackup = read(paths.get(input));
    }
  } catch {
    console.error(`Допоміжний файл ${input} недоступний або має некоректний формат.`);
    return 2;
  }
  let report;
  try {
    report = summary ? summarizeExport(packet, demoUsers, confirmations, exportSha256, photoBackup) : validateExport(packet);
  } catch (error) {
    const messages = {
      confirmations_invalid: 'Підтвердження містять невірний відбиток, історичний ID, джерело, UUID або повторне зіставлення.',
      photo_backup_mismatch: 'Сира копія не відповідає origin, складу оголошень або вилученим фото пакета.',
    };
    console.error(Object.hasOwn(messages, error?.message) ? messages[error.message]
      : 'Очікується пакет міграції Food Sharing версії 1. Сирі резервні копії передаються лише через --photo-backup.');
    return 2;
  }
  console.log(JSON.stringify(report, null, 2));
  return report.errors ? 1 : 0;
}

if (require.main === module) process.exitCode = main(process.argv.slice(2));
module.exports = { validateExport };
