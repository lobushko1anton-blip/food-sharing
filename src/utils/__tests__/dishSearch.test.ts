import { describe, expect, it } from 'vitest';
import { emptyFilters, filterDishes } from '../../components/catalog/DishFilters';
import { MOCK_DISHES } from '../../data/mockDishes';
import { createDishSearch } from '../dishSearch';

const dish = {
  ...MOCK_DISHES[0],
  title: 'Пельмені із   зеленню',
  ingredients: ['Курка‑гриль', 'Білий цукор', 'Куряче м’ясо'],
  description: 'Тільки сьогодні',
  category: 'Перші страви',
  location: 'вул. Сумська, 45, Харків',
  seller: { ...MOCK_DISHES[0].seller, name: 'Оксана Коваленко', district: 'Шевченківський' },
};

describe('пошук страв у каталозі', () => {
  it.each(['Пельмені', 'цукор', 'курка', '  ПЕЛЬМЕНІ ІЗ  ЗЕЛЕННЮ  ', '  БІЛИЙ   ЦУКОР ', 'курка гриль'])
    ('знаходить назву або інгредієнт за запитом «%s»', query => {
      expect(createDishSearch(query)(dish)).toBe(true);
    });

  it.each(["м'ясо", 'м’ясо', 'мʼясо', 'М`ЯСО', 'мясо'])('знаходить спільний запис для «%s»', query => {
    expect(createDishSearch(query)(dish)).toBe(true);
  });

  it.each(['Сумська', 'Харків', 'Шевченківський', 'Коваленко', 'Перші страви', 'Тільки сьогодні', '45'])
    ('ігнорує збіг «%s» в інших полях оголошення', query => {
      expect(filterDishes([dish], { ...emptyFilters, query })).toEqual([]);
    });

  it('трактує пробіли як порожній пошук і зберігає окремий фільтр категорії', () => {
    expect(filterDishes([dish], { ...emptyFilters, query: '  ', category: 'Перші страви' })).toEqual([dish]);
    expect(filterDishes([dish], { ...emptyFilters, query: 'цукор', category: 'Десерти' })).toEqual([]);
  });

  it('зберігає на мапі пошук за адресою', () => {
    expect(filterDishes([dish], { ...emptyFilters, query: 'Сумська' }, undefined, 'map')).toEqual([dish]);
  });
});
