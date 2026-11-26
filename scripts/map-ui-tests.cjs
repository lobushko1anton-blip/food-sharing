const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const cache = new Map();
function load(filePath) {
  const file = filePath.endsWith('.ts') || filePath.endsWith('.tsx') ? filePath : `${filePath}.ts`;
  if (cache.has(file)) return cache.get(file).exports;
  const module = { exports: {} };
  cache.set(file, module);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  new Function('require', 'module', 'exports', code)(id => id.startsWith('.') ? load(path.resolve(path.dirname(file), id)) : require(id), module, module.exports);
  return module.exports;
}
const { clusterMapMarkers, placeMapPopup } = load(path.join(root, 'src/utils/mapMarkers.ts'));
const { sortMapDishes, defaultDishSort } = load(path.join(root, 'src/utils/dishSorting.ts'));
const { filterByRadius } = load(path.join(root, 'src/utils/dishGeo.ts'));
const { geoDistanceKm, projectMap, unprojectMap } = load(path.join(root, 'src/utils/mapProjection.ts'));
const { formatDishAddress } = load(path.join(root, 'src/utils/address.ts'));
const { readMapSession, saveMapSession } = load(path.join(root, 'src/utils/mapSession.ts'));
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`✓ ${name}`); };
const origin = [50, 36];
const makeDish = (id, latitude, longitude, price, age, isFree = false) => ({
  id, latitude, longitude, price, isFree,
  createdAt: new Date(Date.UTC(2026, 10, 23) - age * 3600000).toISOString(),
});
const far = makeDish('far', 50.03597, 36, 200, 2);
const close = makeDish('close', 50.00450, 36, 30, 1);
const mid = makeDish('mid', 50.01800, 36, 0, 4, true);
const unknown = makeDish('unknown', null, null, 99, 0);
const items = [far, unknown, mid, close];

test('Default is neutral newest without GPS and nearest with GPS', () => {
  assert.equal(defaultDishSort(null), 'newest');
  assert.equal(defaultDishSort(origin), 'nearest');
});
test('Nearest uses Haversine and places missing coordinates last', () => {
  assert.deepEqual(sortMapDishes(items, origin, 'nearest').map(d => d.id), ['close', 'mid', 'far', 'unknown']);
  assert.ok(geoDistanceKm(origin, [close.latitude, close.longitude]) < geoDistanceKm(origin, [mid.latitude, mid.longitude]));
});
test('Changing location recalculates nearest order', () => {
  assert.deepEqual(sortMapDishes(items, [50.036,36], 'nearest').map(d => d.id), ['far','mid','close','unknown']);
});
test('Without GPS, nearest never silently uses a city-center origin', () => {
  assert.deepEqual(sortMapDishes(items, null, 'nearest').map(d => d.id), ['unknown','close','far','mid']);
});
test('Newest order sorts by actual createdAt', () => {
  assert.deepEqual(sortMapDishes(items, origin, 'newest').map(d => d.id), ['unknown','close','far','mid']);
});
test('Prices can be sorted ascending and descending (free is zero)', () => {
  assert.deepEqual(sortMapDishes(items, origin, 'price-asc').map(d => d.id), ['mid','close','unknown','far']);
  assert.deepEqual(sortMapDishes(items, origin, 'price-desc').map(d => d.id), ['far','unknown','close','mid']);
});
test('Radius filtering composes with a chosen sort mode', () => {
  const near = filterByRadius(items, origin, 3);
  assert.deepEqual(sortMapDishes(near, origin, 'price-desc').map(d => d.id), ['close','mid']);
  assert.deepEqual(sortMapDishes(near, origin, 'nearest').map(d => d.id), ['close','mid']);
});
test('Each radius 1/3/5/10 km filters geographically', () => {
  for(const [radius, count] of [[1,1],[3,2],[5,3],[10,3]]) {
    assert.equal(filterByRadius(items, origin, radius).length, count, `radius ${radius}`);
  }
});
test('Pins are grouped at nearby coordinates in screen space', () => {
  const result = clusterMapMarkers([
    {id:'a',x:0,y:0},{id:'b',x:24,y:12},{id:'c',x:300,y:300},
  ]);
  assert.equal(result.length, 2);
  assert.deepEqual(result[0].ids, ['a','b']);
  assert.deepEqual([result[0].x,result[0].y], [12,6]);
});
test('Clustering joins a connected chain while preserving all IDs', () => {
  const points=[{id:'a',x:0,y:0},{id:'c',x:98,y:0},{id:'b',x:49,y:0}];
  const grouped=clusterMapMarkers(points,54);
  assert.equal(grouped.length,1);
  assert.deepEqual(grouped[0].ids,['a','b','c']);
  assert.deepEqual(clusterMapMarkers([...points].reverse(),54)[0].ids,grouped[0].ids);
});
test('Separated pins have their own exact screen positions', () => {
  const pts = clusterMapMarkers([{id:'one',x:4,y:9},{id:'two',x:150,y:250}]);
  assert.deepEqual(pts.map(x => [x.x,x.y]), [[4,9],[150,250]]);
});
test('Popup is horizontally clamped on both sides of map', () => {
  for (const x of [-20,2,300,550]) {
    const p=placeMapPopup(x,300,600,560);
    assert.ok(p.left-p.width/2>=12 && p.left+p.width/2<=588);
  }
});
test('Popup can open below a pin near the top', () => {
  assert.equal(placeMapPopup(200,30,600,560).below,true);
  assert.equal(placeMapPopup(200,400,600,560).below,false);
});
test('Coordinate projection preserves positions at all map zooms', () => {
  for(const zoom of [3,8,12,15.5,18]) {
    const p=projectMap(50.006,36.226,zoom);
    const [lat,lng]=unprojectMap(p.x,p.y,zoom);
    assert.ok(Math.abs(lat-50.006)<1e-8 && Math.abs(lng-36.226)<1e-8);
  }
});
test('No automatic selection or location request introduced in map page', () => {
  const text=fs.readFileSync(path.join(root,'src/pages/MapPage.tsx'),'utf8');
  assert.match(text,/useState<string \| null>\(null\)/);
  assert.match(text,/onClick=\{locate\}/);
  assert.ok(!text.includes('setSelected(filtered[0]'));
});
test('Map labels shorten legacy dish addresses and keep available parts', () => {
  const address = location => formatDishAddress({ id: 'custom', location });
  assert.equal(address('45, Сумська вулиця, Харків, Харківський район, Харківська область, 61000, Україна'), 'вул. Сумська, 45, Харків');
  assert.equal(address('Харків, вул. Сумська'), 'вул. Сумська, Харків');
  assert.equal(formatDishAddress({ id: 'dish-1', location: 'вул. Сумська, 45 (Центр)' }), 'вул. Сумська, 45, Харків');
  assert.equal(address(''), 'Адресу не вказано');
});
test('Map session restores coordinates, source, address, view and filters', () => {
  const values = new Map();
  globalThis.sessionStorage = { getItem: key => values.get(key), setItem: (key, value) => values.set(key, value) };
  try {
    const state = {
      userLocation: { latitude: 50, longitude: 36, source: 'manual', address: 'Сумська вулиця, Харків' },
      camera: { center: origin, zoom: 15 },
      filters: { query: 'пиріг', district: '', category: 'Десерти', allergens: ['Горіхи', 'Глютен'], expiry: 'green' },
      radius: 3,
      sortOverride: 'price-asc',
    };
    assert.equal(readMapSession(), null);
    saveMapSession(state);
    assert.deepEqual(readMapSession(), state);
    saveMapSession({ ...state, userLocation: { latitude: 50, longitude: 36, source: 'gps', accuracy: 10 } });
    assert.equal(readMapSession().userLocation.address, undefined);
    saveMapSession({ ...state, radius: 0 });
    assert.equal(readMapSession(), null);
  } finally {
    delete globalThis.sessionStorage;
  }
});
test('Map session restores a legacy single allergen together with the other filters', () => {
  const state = {
    userLocation: { latitude: 50, longitude: 36, source: 'manual', address: 'Харків' },
    camera: { center: origin, zoom: 15 }, radius: 5, sortOverride: 'price-desc',
  };
  const filters = { query: 'пиріг', district: '', category: 'Десерти', expiry: 'green' };
  const raw = JSON.stringify({ ...state, filters: { ...filters, allergen: 'Горіхи' } });
  globalThis.sessionStorage = { getItem: () => raw };
  try {
    assert.deepEqual(readMapSession(), { ...state, filters: { ...filters, allergens: ['Горіхи'] } });
  } finally {
    delete globalThis.sessionStorage;
  }
});
console.log(`PASS — ${passed} перевірок сортування, радіусів, маркерів та карток.`);
