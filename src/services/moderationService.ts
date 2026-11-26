import { Dish, DishStatus } from '../types/dish';
import { User } from '../types/user';
import { DISHES_STORAGE_KEY, dishService } from './dishService';
import { storageService } from './storageService';
import { notificationService } from './notificationService';
import { dishEditLink } from '../utils/dishLinks';

export const MODERATION_DECISIONS_STORAGE_KEY = 'food_sharing_moderation_v1';

export type ModerationAction = 'approved' | 'rejected';

export interface ModerationDecision {
  id: string;
  dishId: string;
  moderatorId: string;
  moderatorName: string;
  decision: ModerationAction;
  reason?: string;
  decidedAt: string;
}

export interface ModerationActionResult {
  ok: boolean;
  dish?: Dish;
  decision?: ModerationDecision;
  error?: string;
}

export interface ModeratedDishItem {
  dish: Dish;
  latestDecision?: ModerationDecision;
}

const isValidDecision = (raw: unknown): raw is ModerationDecision => {
  if (!raw || typeof raw !== 'object') return false;
  const item = raw as Record<string, unknown>;
  return (
    typeof item.id === 'string' &&
    typeof item.dishId === 'string' &&
    typeof item.moderatorId === 'string' &&
    typeof item.moderatorName === 'string' &&
    (item.decision === 'approved' || item.decision === 'rejected') &&
    typeof item.decidedAt === 'string' &&
    (item.reason === undefined || typeof item.reason === 'string')
  );
};

const readAllDecisions = (): ModerationDecision[] => {
  const raw = storageService.get<unknown>(MODERATION_DECISIONS_STORAGE_KEY, []);
  if (!Array.isArray(raw)) {
    return [];
  }
  return raw.filter(isValidDecision);
};

const generateDecisionId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `mod-${crypto.randomUUID()}`;
  }
  return `mod-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
};

const ensureModerator = (user: User | null): string | null => {
  if (!user) {
    return 'Необхідно авторизуватися для виконання модерації.';
  }
  if (user.role !== 'moderator') {
    return 'Модерація доступна лише користувачам із роллю «Модератор».';
  }
  return null;
};

export const moderationService = {
  getAllDecisions(): ModerationDecision[] {
    return readAllDecisions().sort(
      (a, b) => new Date(b.decidedAt).getTime() - new Date(a.decidedAt).getTime(),
    );
  },

  getDecisionHistory(dishId: string): ModerationDecision[] {
    return this.getAllDecisions().filter((d) => d.dishId === dishId);
  },

  getLatestDecision(dishId: string): ModerationDecision | undefined {
    return this.getDecisionHistory(dishId)[0];
  },

  getDishesForModeration(statusFilter?: DishStatus | 'all'): ModeratedDishItem[] {
    const dishes = dishService
      .getAll()
      .filter((d) => d.status !== 'draft')
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    const filtered =
      !statusFilter || statusFilter === 'all'
        ? dishes
        : dishes.filter((d) => d.status === statusFilter);

    const decisions = this.getAllDecisions();
    const latestByDishId = new Map<string, ModerationDecision>();
    for (const decision of decisions) {
      if (!latestByDishId.has(decision.dishId)) {
        latestByDishId.set(decision.dishId, decision);
      }
    }

    return filtered.map((dish) => ({
      dish,
      latestDecision: latestByDishId.get(dish.id),
    }));
  },

  getPendingDishes(): ModeratedDishItem[] {
    return this.getDishesForModeration('pending');
  },

  approveDish(
    user: User | null,
    dishId: string,
    nowMs: number = Date.now(),
  ): ModerationActionResult {
    const authError = ensureModerator(user);
    if (authError || !user) {
      return { ok: false, error: authError ?? 'Доступ заборонено.' };
    }

    const dishes = dishService.getAll();
    const index = dishes.findIndex((d) => d.id === dishId);
    if (index === -1) {
      return { ok: false, error: 'Оголошення не знайдено.' };
    }

    const target = dishes[index];
    if (target.status !== 'pending') {
      return {
        ok: false,
        error: 'Повторне рішення заборонене: модерація можлива лише для оголошень зі статусом «На модерації».',
      };
    }

    if (dishService.isExpired(target.expiresAt, nowMs)) {
      return {
        ok: false,
        error: 'Неможливо схвалити прострочене оголошення. Відхиліть його із зазначенням причини.',
      };
    }

    const nowIso = new Date(nowMs).toISOString();
    const updatedDish: Dish = {
      ...target,
      status: 'published',
      updatedAt: nowIso,
    };

    const nextDishes = [...dishes];
    nextDishes[index] = updatedDish;

    const dishSaved = storageService.set(DISHES_STORAGE_KEY, nextDishes);
    if (!dishSaved) {
      return { ok: false, error: 'Не вдалося оновити статус оголошення.' };
    }

    const decision: ModerationDecision = {
      id: generateDecisionId(),
      dishId: target.id,
      moderatorId: user.id,
      moderatorName: user.name,
      decision: 'approved',
      decidedAt: nowIso,
    };

    const existingDecisions = readAllDecisions();
    const decisionSaved = storageService.set(MODERATION_DECISIONS_STORAGE_KEY, [
      decision,
      ...existingDecisions,
    ]);

    if (!decisionSaved) {
      const rolledBack = storageService.set(DISHES_STORAGE_KEY, dishes);
      return {
        ok: false,
        error: rolledBack
          ? 'Не вдалося зберегти рішення модератора. Зміни скасовано.'
          : 'Не вдалося зберегти рішення модератора та відкотити зміну статусу. Дані можуть бути неузгодженими.',
      };
    }

    notificationService.add(target.ownerId, 'Оголошення схвалено', `Страву «${target.title}» опубліковано.`, dishEditLink(target.id), {
      type: 'moderation', eventKey: `moderation:${decision.id}`, dishId: target.id, dishTitle: target.title,
    });
    return { ok: true, dish: updatedDish, decision };
  },

  rejectDish(
    user: User | null,
    dishId: string,
    reason: string,
    nowMs: number = Date.now(),
  ): ModerationActionResult {
    const authError = ensureModerator(user);
    if (authError || !user) {
      return { ok: false, error: authError ?? 'Доступ заборонено.' };
    }

    const trimmedReason = reason.trim();
    if (!trimmedReason) {
      return { ok: false, error: 'Вкажіть обов’язкову причину відхилення оголошення.' };
    }

    const dishes = dishService.getAll();
    const index = dishes.findIndex((d) => d.id === dishId);
    if (index === -1) {
      return { ok: false, error: 'Оголошення не знайдено.' };
    }

    const target = dishes[index];
    if (target.status !== 'pending') {
      return {
        ok: false,
        error: 'Повторне рішення заборонене: модерація можлива лише для оголошень зі статусом «На модерації».',
      };
    }

    const nowIso = new Date(nowMs).toISOString();
    const updatedDish: Dish = {
      ...target,
      status: 'rejected',
      updatedAt: nowIso,
    };

    const nextDishes = [...dishes];
    nextDishes[index] = updatedDish;

    const dishSaved = storageService.set(DISHES_STORAGE_KEY, nextDishes);
    if (!dishSaved) {
      return { ok: false, error: 'Не вдалося оновити статус оголошення.' };
    }

    const decision: ModerationDecision = {
      id: generateDecisionId(),
      dishId: target.id,
      moderatorId: user.id,
      moderatorName: user.name,
      decision: 'rejected',
      reason: trimmedReason,
      decidedAt: nowIso,
    };

    const existingDecisions = readAllDecisions();
    const decisionSaved = storageService.set(MODERATION_DECISIONS_STORAGE_KEY, [
      decision,
      ...existingDecisions,
    ]);

    if (!decisionSaved) {
      const rolledBack = storageService.set(DISHES_STORAGE_KEY, dishes);
      return {
        ok: false,
        error: rolledBack
          ? 'Не вдалося зберегти рішення модератора. Зміни скасовано.'
          : 'Не вдалося зберегти рішення модератора та відкотити зміну статусу. Дані можуть бути неузгодженими.',
      };
    }

    notificationService.add(target.ownerId, 'Оголошення відхилено', `Страву «${target.title}» відхилено: ${trimmedReason}`, dishEditLink(target.id), {
      type: 'moderation', eventKey: `moderation:${decision.id}`, dishId: target.id, dishTitle: target.title,
    });
    return { ok: true, dish: updatedDish, decision };
  },
};
