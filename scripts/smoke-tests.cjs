const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const ts = require('typescript');
const cache = new Map();
const root = path.resolve(__dirname, '..');
const load = (file) => {
  const name = path.resolve(file).endsWith('.ts') || path.resolve(file).endsWith('.tsx') ? path.resolve(file) : `${path.resolve(file)}.ts`;
  if (cache.has(name)) return cache.get(name).exports;
  const m = { exports: {} };
  cache.set(name, m);
  const compiled = ts.transpileModule(fs.readFileSync(name, 'utf8'), {
    fileName: name,
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  }).outputText;
  const localRequire = (id) => id.startsWith('.') ? load(path.resolve(path.dirname(name), id)) : require(id);
  new Function('require', 'module', 'exports', '__filename', '__dirname', compiled)(localRequire, m, m.exports, name, path.dirname(name));
  return m.exports;
};
const store = new Map();
globalThis.localStorage = {
  getItem: key => store.has(key) ? store.get(key) : null,
  setItem: (key, value) => { store.set(key, String(value)); },
  removeItem: key => store.delete(key),
  clear: () => store.clear(),
};
const tests = [];
const check = (title, fn) => { fn(); tests.push(title); };
const { dishService, validateDishInput, getDishInputErrors, getDishImages } = load(path.join(root, 'src/services/dishService.ts'));
const { bookingService, bookingReference } = load(path.join(root, 'src/services/bookingService.ts'));
const { reviewService } = load(path.join(root, 'src/services/reviewService.ts'));
const { messageService } = load(path.join(root, 'src/services/messageService.ts'));
const { notificationService } = load(path.join(root, 'src/services/notificationService.ts'));
const { moderationService } = load(path.join(root, 'src/services/moderationService.ts'));
const { filterDishes, emptyFilters } = load(path.join(root, 'src/components/catalog/DishFilters.tsx'));
const { getExpirationInfo } = load(path.join(root, 'src/utils/expiration.ts'));
const { projectMap, unprojectMap } = load(path.join(root, 'src/utils/mapProjection.ts'));
const cook = { id: 'user-cook-1', name: 'Марія Савченко', email: 'cook@example.test', role: 'cook' };
const buyer = { id: 'user-buyer-1', name: 'Олена Коваленко', email: 'buyer@example.test', role: 'buyer' };
const moderator = { id: 'user-mod-1', name: 'Модератор', email: 'moderator@example.test', role: 'moderator' };
const ms = 60 * 60 * 1000;

check('Термін придатності: межі 24 і 6 годин', () => {
  const at = h => getExpirationInfo(new Date(Date.now() + h * ms).toISOString());
  assert.equal(at(48).level, 'green');
  assert.equal(at(24).level, 'yellow');
  assert.equal(at(6).level, 'yellow');
  assert.equal(at(5.5).level, 'red');
  assert.equal(at(-1).level, 'expired');
});

const dish = dishService.getAll()[0];
check('Валідація оголошення: інгредієнти та ціна', () => {
  const input = { title: 'Пиріг', description: 'Домашній пиріг', category: 'Випічка', ingredients: ['Борошно'], allergens: [], portionsAvailable: 2, price: 40, isFree: false, location: 'Харків', latitude: 50.0, longitude: 36.2, imageUrl: 'https://example.com/pie.jpg', expiresAt: new Date(Date.now() + 48 * ms).toISOString() };
  assert.equal(validateDishInput(input), null);
  assert.match(validateDishInput({ ...input, ingredients: [] }), /інгредієнт/i);
  assert.match(validateDishInput({ ...input, price: 0 }), /цiна|ціна/i);
  assert.equal(validateDishInput({ ...input, isFree: true, price: 0 }), null);
});
check('Каталог: доступні страви та пошук за інгредієнтом', () => {
  assert.ok(dishService.getCatalogDishes().some(d => d.id === dish.id));
  const results = filterDishes(dishService.getCatalogDishes(), { ...emptyFilters, query: 'сир' });
  assert.ok(results.length >= 1);
  assert.ok(results.every(d => [d.title, ...d.ingredients].some(field => field.toLocaleLowerCase('uk-UA').includes('сир'))));
});

let booking;
check('Бронювання списує порції та надсилає сповіщення', () => {
  const before = dishService.getById(dish.id).portionsAvailable;
  const r = bookingService.createBooking(buyer, dish.id, 1);
  assert.equal(r.ok, true, r.error);
  booking = r.booking;
  assert.equal(dishService.getById(dish.id).portionsAvailable, before - 1);
  assert.ok(notificationService.getByUser(cook.id).some(n => n.title === 'Нове бронювання'));
});
check('Покупець не може залишити відгук до видачі', () => {
  const r = reviewService.create(buyer, booking.id, 5, 4, 'Гарно');
  assert.equal(r.ok, false);
  assert.match(r.error, /після отримання/);
});
check('Видачу підтверджує лише продавець', () => {
  assert.equal(bookingService.confirmReceived(buyer, booking.id).ok, false);
  assert.equal(bookingService.confirmReceived({ ...cook, id: 'another-cook' }, booking.id).ok, false);
  const r = bookingService.confirmReceived(cook, booking.id);
  assert.equal(r.ok, true, r.error);
  assert.equal(r.booking.status, 'received');
  assert.equal(bookingService.cancelBooking(buyer.id, booking.id).ok, false);
});
check('Відгук: оцінки 1–5 і заборона дублювання', () => {
  assert.equal(reviewService.create(buyer, booking.id, 6, 4, 'Гарно').ok, false);
  const r = reviewService.create(buyer, booking.id, 5, 4, 'Смачно та свіжо');
  assert.equal(r.ok, true, r.error);
  assert.equal(reviewService.create(buyer, booking.id, 5, 4, 'Ще раз').ok, false);
  assert.equal(reviewService.getByDish(dish.id).length, 1);
});
check('Приватний діалог покупця і продавця', () => {
  const sent = messageService.send(buyer, dish.id, cook.id, cook.name, 'Добрий день!');
  assert.equal(sent.ok, true, sent.error);
  assert.equal(messageService.getThread(cook.id, buyer.id, dish.id).length, 1);
  assert.equal(messageService.send(buyer, dish.id, buyer.id, buyer.name, 'Самому собі').ok, false);
});
check('Модерація: ролі й обов’язкова причина відхилення', () => {
  const sample = { title: 'Домашній пиріг', description: 'Свіжа випічка', category: 'Десерти', ingredients: ['Борошно'], allergens: ['Глютен'], portionsAvailable: 5, price: 0, isFree: true, location: 'Харків', latitude: 50.0, longitude: 36.2, latitude: 50.0, longitude: 36.2, imageUrl: 'https://example.com/pie.jpg', expiresAt: new Date(Date.now() + 28 * ms).toISOString() };
  const created = dishService.createDish(cook, sample, 'pending');
  assert.equal(created.ok, true, created.error);
  assert.equal(moderationService.approveDish(buyer, created.dish.id).ok, false);
  assert.equal(moderationService.rejectDish(moderator, created.dish.id, '').ok, false);
  assert.equal(moderationService.approveDish(moderator, created.dish.id).ok, true);
  assert.equal(dishService.getById(created.dish.id).status, 'published');
});

check('Чернетку можна зберегти навіть з однією назвою', () => {
  const partial = { title: 'Ще не готовий рецепт', description: '', category: '', ingredients: [], allergens: [], portionsAvailable: 0, price: 0, isFree: false, location: '', imageUrl: '', imageUrls: [], expiresAt: '' };
  const draft = dishService.createDish(cook, partial, 'draft');
  assert.equal(draft.ok, true, draft.error);
  assert.equal(draft.dish.status, 'draft');
  assert.equal(draft.dish.imageUrls.length, 0);
  assert.equal(draft.dish.expiresAt, '');
  assert.equal(dishService.submitDraft(cook, draft.dish.id).ok, false);
  assert.equal(dishService.getById(draft.dish.id).status, 'draft');
});
check('Повністю порожню чернетку не можна створити', () => {
  const blank = { title: '', description: '', category: '', ingredients: [], allergens: [], portionsAvailable: 0, price: 0, isFree: false, location: '', imageUrl: '', imageUrls: [], expiresAt: '' };
  const result = dishService.createDish(cook, blank, 'draft');
  assert.equal(result.ok, false);
  assert.match(result.error, /хоча б одне поле/);
});
check('П’ять фото зберігаються; головне фото — перше; шосте відхиляється', () => {
  const urls = Array.from({ length: 5 }, (_, index) => `https://example.com/photo-${index + 1}.jpg`);
  const data = { title: 'Страва із п’ятьма фото', description: 'Домашній рецепт', category: 'Десерти', ingredients: ['Борошно'], allergens: [], portionsAvailable: 3, price: 0, isFree: true, location: 'Харків', latitude: 50.0, longitude: 36.2, latitude: 50.0, longitude: 36.2, imageUrl: urls[0], imageUrls: urls, expiresAt: new Date(Date.now() + 30 * ms).toISOString() };
  const created = dishService.createDish(cook, data, 'pending');
  assert.equal(created.ok, true, created.error);
  assert.deepEqual(dishService.getById(created.dish.id).imageUrls, urls);
  assert.equal(dishService.getById(created.dish.id).imageUrl, urls[0]);
  assert.deepEqual(getDishImages(dishService.getById(created.dish.id)), urls);
  assert.equal(dishService.createDish(cook, {...data, imageUrls: [...urls, 'https://example.com/sixth.jpg']}, 'pending').ok, false);
  assert.match(getDishInputErrors({...data, imageUrls: [...urls, 'https://example.com/sixth.jpg']}).imageUrls, /5/);
});
check('Чернетка оновлюється та проходить перевірку перед модерацією', () => {
  const partial = { title: 'Мій новий десерт', description: '', category: '', ingredients: [], allergens: [], portionsAvailable: 0, price: 0, isFree: false, location: '', imageUrl: '', imageUrls: [], expiresAt: '' };
  const draft = dishService.createDish(cook, partial, 'draft');
  assert.equal(draft.ok, true);
  const full = { ...partial, description: 'Свіжий десерт', category: 'Десерти', ingredients: ['Молоко'], portionsAvailable: 2, isFree: true, location: 'Харків', latitude: 50.0, longitude: 36.2, latitude: 50.0, longitude: 36.2, imageUrl: 'https://example.com/dessert.jpg', imageUrls: ['https://example.com/dessert.jpg'], expiresAt: new Date(Date.now() + 36 * ms).toISOString() };
  assert.equal(dishService.updateDish(cook, draft.dish.id, full, 'draft').ok, true);
  assert.equal(dishService.submitDraft(cook, draft.dish.id).ok, true);
  assert.equal(dishService.getById(draft.dish.id).status, 'pending');
});
check('Коментар до бронювання надходить у діалог конкретної заявки', () => {
  const prior = messageService.getThread(cook.id, buyer.id, dish.id).length;
  const pickupAt = new Date(Date.now() + 5 * 60 * 1000).toISOString();
  const r = bookingService.createBooking(buyer, dish.id, 1, {pickupAt, comment:'Буду через п’ять хвилин, дякую!'});
  assert.equal(r.ok, true, r.error);
  assert.equal(r.commentError, undefined);
  assert.equal(r.booking.pickupAt, pickupAt);
  assert.equal(r.booking.sellerComment, 'Буду через п’ять хвилин, дякую!');
  assert.match(bookingReference(r.booking), /^FS-[A-Z0-9]+$/);
  const thread = messageService.getBookingThread(cook.id, r.booking.id);
  assert.equal(messageService.getThread(cook.id, buyer.id, dish.id).length, prior);
  assert.equal(thread.length, 1);
  assert.equal(thread[0].bookingId, r.booking.id);
  assert.equal(thread[0].text, 'Буду через п’ять хвилин, дякую!');
});
check('Час отримання після терміну придатності блокує бронювання', () => {
  const expiresAt = dishService.getById(dish.id).expiresAt;
  const later = new Date(new Date(expiresAt).getTime() + 60 * 60 * 1000).toISOString();
  const r = bookingService.createBooking(buyer, dish.id, 1, {pickupAt: later});
  assert.equal(r.ok, false);
  assert.match(r.error, /час отримання/i);
});
check('Карта: проєкція та зсув координат при перетягуванні', () => {
  const zoom = 12;
  const location = [50.005, 36.228];
  const p = projectMap(location[0], location[1], zoom);
  const back = unprojectMap(p.x, p.y, zoom);
  assert.ok(Math.abs(back[0] - location[0]) < 0.000001);
  assert.ok(Math.abs(back[1] - location[1]) < 0.000001);
  const panRight = unprojectMap(p.x - 120, p.y, zoom);
  assert.ok(panRight[1] < location[1]);
});

check('Старі оголошення з одним imageUrl сумісні з галереєю', () => {
  const stored = dishService.getAll()[0];
  assert.deepEqual(getDishImages(stored), stored.imageUrls?.length ? stored.imageUrls : [stored.imageUrl]);
});

console.log(`PASS — ${tests.length} функціональних перевірок:`);
tests.forEach((v, i) => console.log(`${i + 1}. ${v}`));
