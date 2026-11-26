import { Dish } from '../types/dish';

const hoursFromNow = (hours: number): string =>
  new Date(Date.now() + hours * 60 * 60 * 1000).toISOString();

export const MOCK_DISHES: Dish[] = [
  {
    id: 'dish-1',
    ownerId: 'user-cook-1',
    status: 'published',
    title: 'Домашні сирники з родзинками',
    description:
      'Ніжні сирники з фермерського кисломолочного сиру, обсмажені на топленому маслі. Подаються без соусу, ідеально смакують зі сметаною або медом.',
    imageUrl:
      'https://images.unsplash.com/photo-1567620905732-2d1ec7ab7445?auto=format&fit=crop&w=800&q=80',
    category: 'Сніданки',
    ingredients: ['Кисломолочний сир 9%', 'Яйця курячі', 'Борошно пшеничне', 'Родзинки', 'Ванільний цукор'],
    allergens: ['Молочні продукти', 'Яйця', 'Глютен'],
    portionsAvailable: 4,
    price: 85,
    isFree: false,
    location: 'вул. Сумська, 45 (Центр)',
    latitude: 50.0066281559,
    longitude: 36.2365096288,
    seller: {
      id: 'user-cook-1',
      name: 'Марія Савченко',
      rating: 4.9,
      reviewsCount: 28,
      district: 'Центр',
    },
    expiresAt: hoursFromNow(18),
    createdAt: hoursFromNow(-2),
  },
  {
    id: 'dish-2',
    ownerId: 'user-cook-2',
    status: 'published',
    title: 'Український борщ на телячому бульйоні',
    description:
      'Наваристий домашній борщ із запеченим буряком, квасолею та зеленню. Зварений сьогодні вранці, залишилося кілька зайвих порцій у чистих контейнерах.',
    imageUrl:
      'https://images.unsplash.com/photo-1547592166-23ac45744acd?auto=format&fit=crop&w=800&q=80',
    category: 'Перші страви',
    ingredients: ['Телятина', 'Буряк', 'Капуста', 'Картопля', 'Морква', 'Квасоля', 'Томатна паста', 'Часник'],
    allergens: [],
    portionsAvailable: 3,
    price: 0,
    isFree: true,
    location: 'пр. Науки, 18 (Павлове Поле)',
    latitude: 50.010916,
    longitude: 36.227103,
    seller: {
      id: 'user-cook-2',
      name: 'Ігор Бондаренко',
      rating: 4.8,
      reviewsCount: 15,
      district: 'Павлове Поле',
    },
    expiresAt: hoursFromNow(7),
    createdAt: hoursFromNow(-5),
  },
  {
    id: 'dish-3',
    ownerId: 'user-cook-3',
    status: 'published',
    title: 'Торт «Наполеон» класичний (шматочки)',
    description:
      'Листкові коржі власного приготування із заварним ванільним кремом. Просочився за ніч — дуже ніжний. Віддаю залишки після сімейного свята.',
    imageUrl:
      'https://images.unsplash.com/photo-1565958011703-44f9829ba187?auto=format&fit=crop&w=800&q=80',
    category: 'Випічка та десерти',
    ingredients: ['Борошно пшеничне', 'Вершкове масло', 'Молоко', 'Яйця', 'Цукор', 'Ваніль'],
    allergens: ['Глютен', 'Молочні продукти', 'Яйця'],
    portionsAvailable: 2,
    price: 95,
    isFree: false,
    location: 'вул. Отакара Яроша, 22',
    latitude: 50.026949913,
    longitude: 36.2248234452,
    seller: {
      id: 'user-cook-3',
      name: 'Тетяна Гриценко',
      rating: 5.0,
      reviewsCount: 41,
      district: 'Павлове Поле',
    },
    expiresAt: hoursFromNow(2),
    createdAt: hoursFromNow(-14),
  },
  {
    id: 'dish-4',
    ownerId: 'user-cook-1',
    status: 'published',
    title: 'Фокачча на заквасці з розмарином та оливками',
    description:
      'Хрустка скоринка, пухкий м’якуш, оливкова олія першого віджиму та свіжий розмарин. Спечена 3 години тому.',
    imageUrl:
      'https://images.unsplash.com/photo-1509440159596-0249088772ff?auto=format&fit=crop&w=800&q=80',
    category: 'Випічка та десерти',
    ingredients: ['Борошно пшеничне', 'Закваска', 'Оливкова олія', 'Розмарин', 'Оливки', 'Морська сіль'],
    allergens: ['Глютен'],
    portionsAvailable: 5,
    price: 0,
    isFree: true,
    location: 'пр. Перемоги, 64 (Олексіївка)',
    latitude: 50.061256,
    longitude: 36.204548,
    seller: {
      id: 'user-cook-1',
      name: 'Марія Савченко',
      rating: 4.9,
      reviewsCount: 28,
      district: 'Олексіївка',
    },
    expiresAt: hoursFromNow(26),
    createdAt: hoursFromNow(-3),
  },
];