const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const root = path.resolve(__dirname, '..');
const cache = new Map();
const load = (p) => {
  const file = p.endsWith('.ts') || p.endsWith('.tsx') ? p : `${p}.ts`;
  if (cache.has(file)) return cache.get(file).exports;
  const mod = { exports: {} };
  cache.set(file, mod);
  const code = ts.transpileModule(fs.readFileSync(file, 'utf8'), {
    fileName: file, compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  new Function('require', 'module', 'exports', code)(id => id.startsWith('.') ? load(path.resolve(path.dirname(file), id)) : require(id), mod, mod.exports);
  return mod.exports;
};
const get = p => load(path.join(root, p));
const { MOCK_DISHES } = get('src/data/mockDishes.ts');
const { isGeoPoint, verifiedDemoPoint, coordinatesOf, distanceToDish, filterByRadius, sortByDistance, formatDishDistance } = get('src/utils/dishGeo.ts');
const { projectMap, unprojectMap, geoDistanceKm } = get('src/utils/mapProjection.ts');
const { dishService, DISHES_STORAGE_KEY } = get('src/services/dishService.ts');
const memory = new Map();
globalThis.localStorage = {
  getItem: key => memory.has(key) ? memory.get(key) : null,
  setItem: (key, value) => memory.set(key, String(value)),
  removeItem: key => memory.delete(key),
};
let passed = 0;
const test = (name, fn) => { fn(); passed++; console.log(`✓ ${name}`); };

test('Усі чотири демострави мають перевірені, не випадкові координати', () => {
  const expected = [[50.0066281559,36.2365096288],[50.010916,36.227103],[50.026949913,36.2248234452],[50.061256,36.204548]];
  MOCK_DISHES.forEach((dish, i) => {
    assert.ok(isGeoPoint(dish));
    assert.deepEqual(coordinatesOf(dish), expected[i]);
    assert.deepEqual(verifiedDemoPoint(dish.id, dish.location), {latitude: expected[i][0], longitude: expected[i][1]});
  });
});

test('Зміна адреси демострави не успадковує старі координати', () => {
  assert.equal(verifiedDemoPoint('dish-1', 'вул. Сумська, 46 (Центр)'), null);
  assert.equal(verifiedDemoPoint('other-id', 'вул. Сумська, 45 (Центр)'), null);
  assert.equal(verifiedDemoPoint('dish-1', 'Харків'), null);
});

test('Некоректна або неповна геоточка відхиляється', () => {
  for (const p of [{latitude: 91, longitude: 36}, {latitude: 50, longitude: undefined}, {latitude: NaN, longitude: 36}, {latitude: null, longitude: 36}]) assert.equal(isGeoPoint(p), false);
});

test('Haversine: нульова відстань, симетрія та відомий масштаб', () => {
  const a = [50,36], b = [50.00899,36];
  assert.equal(geoDistanceKm(a, a), 0);
  assert.ok(Math.abs(geoDistanceKm(a,b) - 1) < 0.01);
  assert.equal(geoDistanceKm(a,b), geoDistanceKm(b,a));
});

const origin = [50,36];
const atKm = km => ({latitude: 50 + km/111.195, longitude: 36});
const samples = [0.5,2,4,8,12].map(km => ({id: km, ...atKm(km)}));
samples.push({id: 'missing', latitude: null, longitude: null});

test('Фільтрація 1/3/5/10 км включає відповідні відстані', () => {
  for (const [radius, count] of [[1,1],[3,2],[5,3],[10,4]]) {
    assert.equal(filterByRadius(samples, origin, radius).length, count, `Радіус ${radius} км`);
  }
});

test('«Усі оголошення» зберігає записи без геоточки', () => {
  assert.equal(filterByRadius(samples, origin, null).length, 6);
  assert.equal(filterByRadius(samples, null, null).length, 6);
});

test('Без місцезнаходження користувача радіус не підставляє фіксовану точку', () => {
  for (const radius of [1,3,5,10]) assert.deepEqual(filterByRadius(samples, null, radius), []);
});

test('Сортування за Haversine ставить невизначене оголошення останнім', () => {
  const sorted = sortByDistance([...samples].reverse(), origin);
  assert.deepEqual(sorted.map(item => item.id), [0.5, 2, 4, 8, 12, 'missing']);
  assert.deepEqual(sortByDistance(samples, null), samples);
});

test('Підпис відстані для кожної картки, без вигадування для невідомого місця', () => {
  assert.ok(formatDishDistance(distanceToDish(origin, samples[1])).includes('км від вас'));
  assert.equal(distanceToDish(origin, samples[5]), null);
  assert.equal(formatDishDistance(null), 'Місцезнаходження не визначено');
});

test('Позиція географічного маркера стабільна після проєкції різних масштабів', () => {
  for (const dish of MOCK_DISHES) {
    for (const z of [3,12,15.5,18]) {
      const [lat, lon] = coordinatesOf(dish);
      const pixel = projectMap(lat,lon,z);
      const actual = unprojectMap(pixel.x,pixel.y,z);
      assert.ok(Math.abs(actual[0]-lat)<1e-8 && Math.abs(actual[1]-lon)<1e-8);
    }
  }
});

test('Міграція кодів старої бази v1 зберігає всі поля й не записує вгадані координати', () => {
  const stale = [
    {...MOCK_DISHES[0], latitude: undefined, longitude: undefined},
    {...MOCK_DISHES[1], location: 'Інша адреса', latitude: undefined, longitude: undefined},
    {...MOCK_DISHES[2], id: 'custom-id', location: 'Невідома адреса, 123', latitude: undefined, longitude: undefined},
  ];
  const raw = JSON.stringify(stale);
  memory.set(DISHES_STORAGE_KEY, raw);
  const migrated = dishService.getAll();
  assert.equal(migrated.length, 3);
  assert.deepEqual(coordinatesOf(migrated[0]), coordinatesOf(MOCK_DISHES[0]));
  assert.deepEqual([migrated[1].latitude,migrated[1].longitude], [null,null]);
  assert.deepEqual([migrated[2].latitude,migrated[2].longitude], [null,null]);
  assert.equal(migrated[2].location, 'Невідома адреса, 123');
  const stored = JSON.parse(memory.get(DISHES_STORAGE_KEY));
  assert.ok(stored.every(dish => /^FS-D-\d{6,}$/.test(dish.publicCode)));
  assert.deepEqual(stored.map(({publicCode, ...dish}) => dish), JSON.parse(raw));
});

test('Підтверджені координати нового оголошення зберігаються, без підтвердження модерація заблокована', () => {
  const cook = {id:'user-cook-1',name:'Кухар',role:'cook'};
  const input = {title:'Яблучний пиріг',description:'Свіжий пиріг',category:'Десерти',ingredients:['Яблука'],allergens:[],portionsAvailable:2,price:0,isFree:true,location:'Харків, вул. Прикладова, 1',imageUrl:'https://example.test/pie.jpg',expiresAt:new Date(Date.now()+86400000).toISOString(),latitude:49.99,longitude:36.23};
  const created = dishService.createDish(cook,input,'pending');
  assert.equal(created.ok,true,created.error);
  assert.deepEqual(coordinatesOf(created.dish),[49.99,36.23]);
  const without = dishService.createDish(cook,{...input,latitude:null,longitude:null},'pending');
  assert.equal(without.ok,false);
  assert.match(without.error,/Підтвердьте місцезнаходження/);
  const draft = dishService.createDish(cook,{...input, latitude:null,longitude:null},'draft');
  assert.equal(draft.ok,true);
  assert.equal(dishService.submitDraft(cook,draft.dish.id).ok,false);
});


test('Радіус поєднується з текстовим пошуком, категорією, алергенами та терміном', () => {
  const { filterDishes, emptyFilters } = get('src/components/catalog/DishFilters.tsx');
  const center = [50.0066281559, 36.2365096288];
  const find = overrides => filterByRadius(filterDishes(MOCK_DISHES, { ...emptyFilters, ...overrides }), center, 3);
  assert.deepEqual(find({ query: 'сирник', category: 'Сніданки' }).map(d => d.id), ['dish-1']);
  assert.deepEqual(find({ query: 'сирник', category: 'Сніданки', allergens: ['Молочні'] }), []);
  assert.deepEqual(find({ query: 'сирник', category: 'Десерти' }), []);
  assert.deepEqual(find({ query: 'сирник', category: 'Сніданки', expiry: 'red' }), []);
});

test('Кілька алергенів виключають будь-який збіг разом із пошуком, радіусом і сортуванням', () => {
  const { filterDishes, emptyFilters } = get('src/components/catalog/DishFilters.tsx');
  const { sortMapDishes } = get('src/utils/dishSorting.ts');
  const center = [50.0066, 36.2365];
  const now = Date.UTC(2026, 0, 1);
  const expiresAt = hours => new Date(now + hours * 3_600_000).toISOString();
  const dish = (id, fields = {}) => ({
    ...MOCK_DISHES[0], id, title: 'Оладки', description: '', ingredients: [], category: 'Сніданки',
    latitude: center[0], longitude: center[1], price: 40, isFree: false, expiresAt: expiresAt(48),
    allergens: [], ...fields,
  });
  const dishes = [dish('safe'), dish('safe-cheaper', { price: 20, allergens: ['Яйця'] }),
    dish('gluten', { allergens: ['ГЛЮТЕН'] }), dish('milk', { allergens: ['Молочні продукти'] }),
    dish('wrong-category', { category: 'Десерти' }), dish('different-dish', { title: 'Каша' }),
    dish('far', { latitude: center[0] + 0.1 }), dish('expires-soon', { expiresAt: expiresAt(2) })];
  const results = allergens => sortMapDishes(filterByRadius(filterDishes(dishes, {
    ...emptyFilters, query: 'оладки', category: 'Сніданки', expiry: 'green', allergens,
  }, now), center, 3), center, 'price-asc').map(item => item.id);
  assert.deepEqual(results(['Глютен', 'Молочні']), ['safe-cheaper', 'safe']);
  assert.deepEqual(results([]), ['safe-cheaper', 'safe', 'gluten', 'milk']);
});

console.log(`PASS — ${passed} перевірок координат, Haversine, радіусів, міграції й модерації.`);
