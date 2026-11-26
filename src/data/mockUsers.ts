import { User } from '../types/user';

export interface DemoAccount extends User {
  password: string;
  roleLabel: string;
}

export const DEMO_USERS: DemoAccount[] = [
  {
    id: 'user-buyer-1',
    name: 'Олена Коваленко',
    email: 'buyer@foodsharing.local',
    password: 'demo123',
    role: 'buyer',
    roleLabel: 'Покупець',
    district: 'Центр',
  },
  {
    id: 'user-cook-1',
    name: 'Марія Савченко',
    email: 'cook@foodsharing.local',
    password: 'demo123',
    role: 'cook',
    roleLabel: 'Кухар (Продавець)',
    district: 'Павлове Поле',
  },
  {
    id: 'user-cook-2',
    name: 'Ігор Бондаренко',
    email: 'cook2@foodsharing.local',
    password: 'demo123',
    role: 'cook',
    roleLabel: 'Кухар (Продавець)',
    district: 'Павлове Поле',
  },
  {
    id: 'user-cook-3',
    name: 'Тетяна Гриценко',
    email: 'cook3@foodsharing.local',
    password: 'demo123',
    role: 'cook',
    roleLabel: 'Кухар (Продавець)',
    district: 'Павлове Поле',
  },
  {
    id: 'user-mod-1',
    name: 'Андрій Мельник',
    email: 'moderator@foodsharing.local',
    password: 'demo123',
    role: 'moderator',
    roleLabel: 'Модератор',
    district: 'Олексіївка',
  },
];