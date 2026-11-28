// Paste this whole file into a Chrome DevTools Snippet on the Food Sharing origin.
(() => {
  'use strict';

  const MODE = 'migration'; // Use 'backup' for a separate confidential copy of the eight raw values.
  const FORMAT = 'food-sharing-browser-export';
  const BACKUP_FORMAT = 'food-sharing-browser-backup';
  const VERSION = 1;
  const KEYS = Object.freeze({
    users: 'food_sharing_registered_users_v1',
    profiles: 'food_sharing_profile_overrides_v1',
    dishes: 'food_sharing_dishes_v1',
    bookings: 'food_sharing_bookings_v1',
    messages: 'food_sharing_messages_v1',
    notifications: 'food_sharing_notifications_v1',
    reviews: 'food_sharing_reviews_v1',
    moderation: 'food_sharing_moderation_v1',
  });

  function strings(fields) {
    return Object.fromEntries(fields.split(' ').map(field => [field, 'string']));
  }

  const address = strings('street houseNumber locality fullAddress');
  const location = {
    address: 'locationAddress', latitude: 'number', longitude: 'number', accuracy: 'number', source: 'string',
  };
  const profile = {
    ...strings('name firstName lastName district bio'), profileLocation: location,
  };
  // Project only fields used by the legacy application. Never copy a record or nested object wholesale.
  const schemas = {
    [KEYS.users]: { ...profile, ...strings('id email role'), avatarUrl: 'photo' },
    [KEYS.profiles]: profile,
    [KEYS.dishes]: {
      ...strings('id publicCode ownerId title description category location expiresAt status createdAt updatedAt'),
      ingredients: ['string'], allergens: ['string'], portionsAvailable: 'number', price: 'number', isFree: 'boolean',
      pickupAddress: address, latitude: 'number', longitude: 'number', imageUrl: 'photo', imageUrls: ['photo'],
      seller: { ...strings('id name district'), rating: 'number', reviewsCount: 'number' },
    },
    [KEYS.bookings]: {
      ...strings('id userId sellerId buyerName dishId dishTitle sellerName location status createdAt reference pickupAt sellerComment cancelledAt receivedAt'),
      dishImageUrl: 'photo', pickupAddress: address, portions: 'number', unitPrice: 'number', isFree: 'boolean', totalPrice: 'number',
    },
    [KEYS.messages]: strings('id dishId bookingId fromId toId fromName toName text createdAt'),
    [KEYS.notifications]: {
      ...strings('id userId title message createdAt type eventKey dishId dishTitle bookingId reference'),
      href: 'localLink', read: 'boolean',
    },
    [KEYS.reviews]: { ...strings('id bookingId dishId buyerId buyerName text createdAt'), quality: 'number', freshness: 'number' },
    [KEYS.moderation]: strings('id dishId moderatorId moderatorName decision reason decidedAt'),
  };

  const isRecord = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const credentialPatterns = [
    /\b(?:sb_secret_|github_pat_)[\w-]+|\bgh[pousr]_[A-Za-z0-9]{20,}/i,
    /\beyJ[\w-]+\.[\w-]+\.[\w-]+\b|-----BEGIN [A-Z ]*PRIVATE KEY-----/,
    /\bBearer\s+[A-Za-z0-9._~+/=-]{12,}/i,
    /\b(?:password|passphrase|secret|api[_ -]?key|(?:access[_ -]?|refresh[_ -]?)?token|authorization)\s*[:=]\s*\S+/i,
  ];
  const hasCredential = value => credentialPatterns.some(pattern => pattern.test(value));
  // Allow common image transformations. Other query strings need review because they may be signed.
  const photoParams = new Set(['auto', 'bg', 'crop', 'dpr', 'fit', 'fm', 'format', 'h', 'height', 'ixlib', 'q', 'quality', 'w', 'width']);
  const photoNumbers = new Set(['dpr', 'h', 'height', 'q', 'quality', 'w', 'width']);
  const imageData = /^data:image\/(jpeg|png|webp);base64,/i;

  function sensitiveUrlPath(url) {
    try { return hasCredential(decodeURIComponent(url.pathname)); } catch { return true; }
  }

  function photoPrivacyReason(value) {
    if (imageData.test(value)) return hasCredential(value) ? 'credential_pattern' : null;
    let url;
    try { url = new URL(value); } catch { return hasCredential(value) ? 'credential_pattern' : null; }
    if (url.username || url.password) return 'embedded_credentials';
    if (/\/(?:sign|signed|token)\/|\/storage\/v1\/object\/authenticated\//i.test(url.pathname)) return 'signed_or_private_path';
    const params = [...url.searchParams];
    if (params.some(([key]) => /^(?:x-amz-signature|x-goog-signature|signature|sig|(?:access_|refresh_)?token|api[_-]?key|authorization)$/i.test(key))) {
      return 'signature_or_credential_parameter';
    }
    if (url.hash) return 'url_fragment';
    if (params.some(([key]) => !photoParams.has(key))) return 'query_parameter_outside_allowlist';
    if (params.some(([, val]) => hasCredential(val)) || sensitiveUrlPath(url) || hasCredential(value)) return 'credential_pattern_or_unreadable_path';
    if (params.some(([key, val]) => !(photoNumbers.has(key) ? /^\d{1,6}(?:\.\d{1,3})?$/.test(val) : /^[\w.,-]{1,40}$/.test(val)))) {
      return 'query_value_outside_allowlist';
    }
    return null;
  }

  function privatePhotoUrl(value) {
    return photoPrivacyReason(value) !== null;
  }

  function privateLink(value) {
    let url;
    try { url = new URL(value, 'https://food-sharing.invalid'); } catch { return true; }
    const routes = /^\/(?:messages|orders|my-bookings|notifications|my-dishes(?:\/[^/]+\/edit)?|(?:dishes|review|moderation)\/[^/]+)?\/?$/;
    return !value.startsWith('/') || url.origin !== 'https://food-sharing.invalid'
      || url.hash !== '' || !routes.test(url.pathname)
      || [...url.searchParams].some(([key, val]) => !['bookingId', 'dish', 'peer'].includes(key) || hasCredential(val))
      || sensitiveUrlPath(url) || hasCredential(value);
  }

  function diagnosticField(key, path) {
    if (typeof path !== 'string' || !path || path.length > 128) return '';
    let schema = schemas[key];
    for (const segment of path.split('.')) {
      const part = /^([A-Za-z][A-Za-z0-9]*)(?:\[(\d{1,9})\])?$/.exec(segment);
      if (schema === 'locationAddress') schema = address;
      if (!part || !isRecord(schema) || !Object.hasOwn(schema, part[1])) return '';
      schema = schema[part[1]];
      if (part[2] !== undefined) {
        if (!Array.isArray(schema)) return '';
        schema = schema[0];
      }
    }
    return path;
  }

  function project(value, schema, field, warn) {
    if (value === null) return null; // Historical unknowns remain unknown.
    if (schema === 'locationAddress') return project(value, typeof value === 'string' ? 'string' : address, field, warn);
    if (Array.isArray(schema)) {
      if (Array.isArray(value)) {
        return value.map((item, index) => project(item, schema[0], field + '[' + index + ']', warn) ?? null);
      }
    } else if (isRecord(schema)) {
      if (isRecord(value)) {
        const entries = [];
        for (const [name, child] of Object.entries(schema)) {
          if (!Object.hasOwn(value, name)) continue;
          const result = project(value[name], child, field ? field + '.' + name : name, warn);
          if (result !== undefined) entries.push([name, result]);
        }
        return Object.fromEntries(entries);
      }
    } else if (typeof value === (schema === 'photo' || schema === 'localLink' ? 'string' : schema)
      && (schema !== 'number' || Number.isFinite(value))) {
      if (schema === 'photo' && /^data:/i.test(value.trimStart()) && !imageData.test(value)) {
        warn('unsupported_photo_data_url', field);
        return undefined;
      }
      const withheld = schema === 'photo' ? privatePhotoUrl(value)
        : schema === 'localLink' ? privateLink(value)
          : typeof value === 'string' && hasCredential(value);
      if (!withheld) return value;
      warn('withheld_sensitive_value', field);
      return undefined;
    }
    warn('invalid_field_shape', field);
    return undefined;
  }

  function duplicateGroups(datasets) {
    const groups = [];
    const additional = { [KEYS.dishes]: 'publicCode', [KEYS.bookings]: 'reference', [KEYS.reviews]: 'bookingId' };
    for (const key of Object.values(KEYS)) {
      const rows = datasets[key]?.data;
      if (!Array.isArray(rows)) continue;
      const fields = additional[key] ? ['id', additional[key]] : ['id'];
      for (const field of fields) {
        const byValue = new Map();
        rows.forEach((row, index) => {
          const value = row?.[field];
          if (typeof value !== 'string' || !value.trim()) return;
          if (!byValue.has(value)) byValue.set(value, []);
          byValue.get(value).push(index);
        });
        for (const indices of byValue.values()) {
          if (indices.length > 1) groups.push({ key, field, rows: indices });
        }
      }
    }
    return groups;
  }

  function capture(storage) {
    return Object.fromEntries(Object.values(KEYS).map(key => {
      try {
        const raw = storage.getItem(key);
        return [key, raw === null ? { state: 'missing' } : { state: 'present', raw }];
      } catch {
        return [key, { state: 'read_error' }];
      }
    }));
  }

  function buildExport(snapshot, origin, exportedAt = new Date().toISOString()) {
    const issues = [];
    const datasets = Object.fromEntries(Object.entries(schemas).map(([key, schema]) => {
      const source = snapshot[key];
      if (source.state !== 'present') return [key, { state: source.state }];
      let parsed;
      try { parsed = JSON.parse(source.raw); } catch { return [key, { state: 'invalid_json' }]; }
      const profiles = key === KEYS.profiles;
      if (!(profiles ? isRecord(parsed) : Array.isArray(parsed))) return [key, { state: 'invalid_shape' }];

      function record(value, row) {
        const warn = (code, field) => issues.push({ key, row, code, field });
        if (!isRecord(value)) {
          warn('invalid_record', '');
          return null;
        }
        return project(value, schema, '', warn);
      }

      let data;
      if (profiles) {
        data = Object.fromEntries(Object.entries(parsed).flatMap(([id, value], row) => {
          if (hasCredential(id)) {
            issues.push({ key, row, code: 'withheld_sensitive_value', field: '' });
            return [];
          }
          return [[id, record(value, row)]];
        }));
      } else {
        data = parsed.map(record);
      }
      return [key, { state: 'ok', count: profiles ? Object.keys(data).length : data.length, data }];
    }));
    return { format: FORMAT, version: VERSION, origin, exportedAt, datasets, diagnostics: { issues, duplicates: duplicateGroups(datasets) } };
  }

  function buildBackup(snapshot, origin, exportedAt = new Date().toISOString()) {
    return { format: BACKUP_FORMAT, version: VERSION, origin, exportedAt, rawKeys: snapshot };
  }

  function download(packet) {
    const filename = packet.format + '-' + packet.exportedAt.replace(/[:.]/g, '-') + '.json';
    const url = URL.createObjectURL(new Blob([JSON.stringify(packet)], { type: 'application/json' }));
    const link = document.createElement('a');
    try {
      link.href = url;
      link.download = filename;
      document.body.append(link);
      link.click();
    } finally {
      link.remove();
      setTimeout(() => URL.revokeObjectURL(url), 1000);
    }
    return filename;
  }

  function browserRun() {
    if (window.top !== window || !/^https?:\/\//.test(window.location.origin)) {
      window.alert('Виберіть основну вкладку Food Sharing з origin HTTP або HTTPS.');
      return;
    }
    if (MODE !== 'migration' && MODE !== 'backup') {
      window.alert("Установіть MODE у 'migration' або 'backup'.");
      return;
    }
    const origin = window.location.origin;
    const prompt = MODE === 'backup'
      ? 'Зберегти конфіденційну резервну копію восьми ключів з ' + origin + '? Файл може містити паролі. Зберігайте його окремо.'
      : 'Завантажити пакет міграції з ' + origin + '? Файл міститиме приватні дані користувачів.';
    if (!window.confirm(prompt)) return;
    try {
      const snapshot = capture({ getItem: key => window.localStorage.getItem(key) });
      if (MODE === 'backup') {
        const filename = download(buildBackup(snapshot, origin));
        const failed = Object.values(snapshot).filter(entry => entry.state === 'read_error').length;
        window.alert('Завантаження резервної копії ініційовано.\n' + filename
          + (failed ? '\nНедоступних для читання ключів — ' + failed : ''));
        return;
      }
      const packet = buildExport(snapshot, origin);
      const filename = download(packet);
      const counts = Object.entries(packet.datasets).map(([key, entry]) =>
        key + ' — ' + (entry.state === 'ok' ? entry.count : entry.state));
      window.alert('Завантаження пакета ініційовано.\n' + filename + '\n\n' + counts.join('\n')
        + '\n\nЗауважень до полів — ' + packet.diagnostics.issues.length
        + '. Груп можливих дублікатів — ' + packet.diagnostics.duplicates.length + '.');
    } catch {
      window.alert('Не вдалося підготувати файл експорту.');
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {
      FORMAT, BACKUP_FORMAT, VERSION, KEYS, isRecord, capture, buildExport, buildBackup,
      duplicateGroups, diagnosticField, imageData, privatePhotoUrl, photoPrivacyReason,
    };
  } else {
    browserRun();
  }
})();
