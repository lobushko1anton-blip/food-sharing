const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');

function loadTs(relativePath) {
  const filename = path.resolve(__dirname, '..', relativePath);
  const output = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    fileName: filename,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const module = { exports: {} };
  new Function('require', 'module', 'exports', output)(
    id => id.startsWith('.') ? loadTs(path.resolve(path.dirname(filename), `${id}.ts`)) : require(id),
    module, module.exports,
  );
  return module.exports;
}

const {
  projectMap, unprojectMap, mapPointToCoordinates, zoomMapAtPoint,
  clampMapZoom, MIN_MAP_ZOOM, MAX_MAP_ZOOM, geoDistanceKm,
} = loadTs('src/utils/mapProjection.ts');
const { geocodingService } = loadTs('src/services/geocodingService.ts');
const { formatAddress } = loadTs('src/utils/address.ts');

(async () => {
  const origin = [50.005, 36.228];
  let checks = 0;
  const check = (label, fn) => { fn(); checks++; console.log(`✓ ${label}`); };

  check('Проєкція Web Mercator зберігає точні координати', () => {
    for (const zoom of [3, 12, 15, 16.75, 18]) {
      const p = projectMap(origin[0], origin[1], zoom);
      const r = unprojectMap(p.x, p.y, zoom);
      assert.ok(Math.abs(r[0] - origin[0]) < 1e-9);
      assert.ok(Math.abs(r[1] - origin[1]) < 1e-9);
    }
  });

  check('Масштабування коліщатком тримає точку під курсором', () => {
    for (const nextZoom of [10.4, 12.32, 15.5, 18]) {
      const before = mapPointToCoordinates(origin, 12, 180, -125);
      const camera = zoomMapAtPoint(origin, 12, nextZoom, 180, -125);
      const after = mapPointToCoordinates(camera.center, camera.zoom, 180, -125);
      assert.ok(Math.abs(before[0] - after[0]) < 1e-8);
      assert.ok(Math.abs(before[1] - after[1]) < 1e-8);
    }
  });

  check('Кнопки та коліщатко не виходять за межі масштабу', () => {
    assert.equal(clampMapZoom(0), MIN_MAP_ZOOM);
    assert.equal(clampMapZoom(500), MAX_MAP_ZOOM);
    assert.equal(zoomMapAtPoint(origin, 12, 0, 0, 0).zoom, MIN_MAP_ZOOM);
    assert.equal(zoomMapAtPoint(origin, 12, 500, 0, 0).zoom, MAX_MAP_ZOOM);
  });

  check('Вибір точки мапи не залежить від розміру вікна', () => {
    const here = mapPointToCoordinates(origin, 15, 0, 0);
    assert.ok(Math.abs(here[0] - origin[0]) < 1e-9);
    assert.ok(Math.abs(here[1] - origin[1]) < 1e-9);
    const east = mapPointToCoordinates(origin, 15, 200, 0);
    assert.ok(east[1] > here[1]);
  });

  check('Відстань до вибраного вручну місця обчислюється як до GPS-точки', () => {
    assert.equal(geoDistanceKm(origin, origin), 0);
    const destination = [50.02, 36.25];
    assert.ok(geoDistanceKm(origin, destination) > 0);
    assert.ok(Math.abs(geoDistanceKm(origin, destination) - geoDistanceKm(destination, origin)) < 1e-8);
  });

  const originalFetch = globalThis.fetch;
  let requests = 0;
  const photonRequests = [];
  const requestTimes = [];
  const feature = (coordinates, properties) => ({ geometry: { coordinates }, properties });
  globalThis.fetch = async url => {
    requestTimes.push(Date.now());
    const parsed = new URL(url);
    if (parsed.hostname === 'photon.komoot.io') {
      photonRequests.push(parsed);
      assert.equal(parsed.searchParams.get('lang'), 'default');
      const lat = parsed.searchParams.get('lat');
      let features;
      if (lat === '0.000000') features = [];
      else if (lat === '50.001000') {
        features = parsed.searchParams.has('layer') ? [
          feature([36.23, 50.001], { type: 'street', osm_key: 'highway', name: 'Мироносицька вулиця', city: 'Харків' }),
        ] : [feature([36.23, 50.001], { name: 'ЖК Радужний 1', locality: 'Салтівка', district: 'Салтівський район' })];
      } else if (lat === '50.002000') {
        features = [feature([36.23, 50.00225], {
          type: 'house', name: 'Кафе', street: 'Садова вулиця', housenumber: '77', city: 'Харків',
          extent: [36.2299, 50.0023, 36.2301, 50.0022],
        })];
      } else features = [feature([36.2365, 50.0066], {
        name: 'ЖК Радужний 1', street: 'Сумська вулиця', housenumber: '45', city: 'Харків', state: 'Харківська область', country: 'Україна',
      })];
      return { ok: true, json: async () => ({ features }) };
    }
    requests++;
    assert.equal(parsed.hostname, 'nominatim.openstreetmap.org');
    assert.equal(parsed.searchParams.get('format'), 'jsonv2');
    assert.equal(parsed.searchParams.get('limit'), '5');
    assert.equal(parsed.searchParams.get('addressdetails'), '1');
    assert.equal(parsed.searchParams.get('accept-language'), 'uk');
    return { ok: true, json: async () => [{ place_id: 42, display_name: 'Харків, Україна', address: { city: 'Харків' }, lat: '49.9935', lon: '36.2304' }] };
  };
  try {
    const result = await geocodingService.search('  Харків  ');
    const second = await geocodingService.search('харків');
    check('Пошук Nominatim виконується за підтвердженням і кешується', () => {
      assert.equal(requests, 1);
      assert.deepEqual(result, second);
      assert.equal(result[0].latitude, 49.9935);
      assert.equal(result[0].longitude, 36.2304);
      assert.equal(result[0].label, 'Харків');
      assert.equal(result[0].address.fullAddress, 'Харків, Україна');
    });
    await assert.rejects(() => geocodingService.search('Х'), /3 символи/);
    const shortQuery = await geocodingService.suggest('Ха');
    check('Надто короткі запити не надсилаються до геокодерів', () => {
      assert.equal(requests, 1);
      assert.equal(photonRequests.length, 0);
      assert.deepEqual(shortQuery, []);
    });

    const nearby = { latitude: 50.0066, longitude: 36.2365 };
    const outdated = new AbortController();
    const obsoleteSearch = geocodingService.suggest('Сумс', outdated.signal);
    outdated.abort();
    await assert.rejects(obsoleteSearch, { name: 'AbortError' });
    const [suggestions, duplicate] = await Promise.all([
      geocodingService.suggest(' Сумська 45 '), geocodingService.suggest('сумська 45'),
    ]);
    check('Автопошук Photon пропускає скасований запит і кешує короткі адреси', () => {
      assert.equal(photonRequests.length, 1);
      assert.equal(photonRequests[0].pathname, '/api');
      assert.equal(photonRequests[0].searchParams.get('q'), 'Сумська 45');
      assert.deepEqual(suggestions, duplicate);
      assert.equal(suggestions[0].label, 'вул. Сумська, 45, Харків');
      assert.equal(suggestions[0].latitude, nearby.latitude);
      assert.equal(suggestions[0].longitude, nearby.longitude);
    });

    const address = await geocodingService.reverse(nearby);
    const cachedAddress = await geocodingService.reverse(nearby);
    const missingAddress = await geocodingService.reverse({ latitude: 0, longitude: 0 });
    check('Зворотне геокодування повертає коротку адресу або null і кешує повторний запит', () => {
      assert.equal(photonRequests.length, 3);
      assert.equal(photonRequests[1].pathname, '/reverse');
      assert.equal(photonRequests[1].searchParams.get('lon'), '36.236500');
      assert.equal(photonRequests[1].searchParams.get('lat'), '50.006600');
      assert.equal(formatAddress(address), 'вул. Сумська, 45, Харків');
      assert.match(address.fullAddress, /ЖК Радужний 1/);
      assert.deepEqual(cachedAddress, address);
      assert.equal(missingAddress, null);
    });

    const complex = { latitude: 50.001, longitude: 36.23 };
    const fallbackAddress = await geocodingService.reverse(complex);
    const cachedFallback = await geocodingService.reverse(complex);
    check('Якщо Photon повертає лише назву ЖК, один резервний запит знаходить вулицю й місто', () => {
      assert.equal(photonRequests.length, 5);
      assert.deepEqual(photonRequests[4].searchParams.getAll('layer'), ['street', 'city', 'locality']);
      assert.equal(formatAddress(fallbackAddress), 'вул. Мироносицька, Харків');
      assert.deepEqual(cachedFallback, fallbackAddress);
    });
    const neighboringHouse = await geocodingService.reverse({ latitude: 50.002, longitude: 36.23 });
    check('Поруч із будівлею її номер не приписується вибраній точці', () => {
      assert.equal(formatAddress(neighboringHouse), 'вул. Садова, Харків');
      assert.equal(neighboringHouse.houseNumber, undefined);
      assert.equal(photonRequests.length, 6);
    });
    check('Основні й резервні запити проходять через спільне обмеження частоти', () => {
      assert.ok(requestTimes.slice(1).every((startedAt, index) => startedAt - requestTimes[index] >= 1090));
    });
  } finally {
    globalThis.fetch = originalFetch;
  }

  console.log(`PASS — ${checks} тестів геолокації та мапи.`);
})().catch(error => { console.error(error); process.exitCode = 1; });
