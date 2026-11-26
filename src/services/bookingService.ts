import { Booking, BookingActionResult } from '../types/booking';
import { User } from '../types/user';
import { dishService } from './dishService';
import { authService } from './authService';
import { notificationService } from './notificationService';
import { storageService } from './storageService';
import { messageService } from './messageService';
import { getPickupWindowIssue } from '../utils/pickupValidation';
import { BOOKINGS_STORAGE_KEY, bookingReference, bookingSellerId, readAllBookings } from './bookingStorage';

export { bookingReference } from './bookingStorage';

const generateBookingId = (): string => {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `bkg-${crypto.randomUUID()}`;
  }
  return `bkg-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
};

export function parseBookingTimestamp(value?: string | null): number | null {
  if (!value || !/\d{2}:\d{2}/.test(value)) return null;
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) ? timestamp : null;
}

const newestFirst = (a: Booking, b: Booking): number =>
  (parseBookingTimestamp(b.createdAt) ?? Number.MIN_SAFE_INTEGER) - (parseBookingTimestamp(a.createdAt) ?? Number.MIN_SAFE_INTEGER);

function withDisplayNames(bookings: Booking[]): Booking[] {
  const names = authService.getPublicDisplayNames();
  if (!names.size) return bookings;
  return bookings.map(booking => ({
    ...booking,
    buyerName: names.get(booking.userId) ?? booking.buyerName,
    sellerName: names.get(bookingSellerId(booking) ?? '') ?? booking.sellerName,
  }));
}

export const bookingService = {
  getAllBySellerId(sellerId: string): Booking[] {
    return withDisplayNames(readAllBookings().filter(booking => bookingSellerId(booking) === sellerId).sort(newestFirst));
  },

  confirmReceived(user: User | null, bookingId: string): BookingActionResult {
    if (!user || user.role !== 'cook') return {ok:false,error:'Підтвердити видачу може лише кухар.'};
    const bookings = readAllBookings();
    const idx = bookings.findIndex(b => b.id === bookingId);
    if (idx < 0) return {ok:false,error:'Бронювання не знайдено.'};
    const b = bookings[idx];
    if (bookingSellerId(b) !== user.id) return {ok:false,error:'Це не ваше замовлення.'};
    if (b.status !== 'active') return {ok:false,error:'Замовлення вже завершене або скасоване.'};
    const completed:Booking={...b,status:'received',receivedAt:new Date().toISOString()};
    bookings[idx]=completed;
    if(!storageService.set(BOOKINGS_STORAGE_KEY,bookings))return {ok:false,error:'Не вдалося зберегти підтвердження.'};
    notificationService.addBookingEvent(completed, 'received');
    return {ok:true,booking:completed};
  },

  getByUserId(userId: string): Booking[] {
    return withDisplayNames(readAllBookings()
      .filter((b) => b.userId === userId)
      .sort(newestFirst));
  },

  createBooking(user: User | null, dishId: string, portions: number, options?: { pickupAt?: string; comment?: string }): BookingActionResult {
    if (!user) {
      return { ok: false, error: 'Для бронювання необхідно авторизуватися.' };
    }

    if (user.role !== 'buyer') {
      return { ok: false, error: 'Бронювання страв доступне лише користувачам із роллю «Покупець».' };
    }

    if (!Number.isInteger(portions) || portions < 1) {
      return { ok: false, field: 'portions', error: 'Кількість порцій має бути цілим числом не менше 1.' };
    }

    const dish = dishService.getById(dishId);
    if (!dish) {
      return { ok: false, error: 'Обрану страву не знайдено.' };
    }

    if (dish.status !== 'published') {
      return { ok: false, error: 'Ця страва наразі недоступна для бронювання.' };
    }

    if (dishService.isExpired(dish.expiresAt)) {
      return { ok: false, error: 'Строк придатності цієї страви вже закінчився.' };
    }

    if (dish.portionsAvailable < 1) {
      return { ok: false, field: 'portions', error: 'Усі порції цієї страви вже заброньовано.' };
    }

    if (portions > dish.portionsAvailable) {
      return {
        ok: false,
        field: 'portions',
        error: `Неможливо забронювати ${portions} порц. Доступно лише ${dish.portionsAvailable}.`,
      };
    }

    const comment = options?.comment?.trim() || '';
    if (comment.length > 1000) return { ok: false, field: 'comment', error: 'Коментар продавцю не може перевищувати 1000 символів.' };
    if (options?.pickupAt) {
      const pickupIssue = getPickupWindowIssue(Date.parse(options.pickupAt), Date.parse(dish.expiresAt));
      if (pickupIssue) {
        const error = pickupIssue === 'at-or-after-expiration'
          ? 'Час отримання має бути раніше завершення терміну придатності страви.'
          : 'Виберіть майбутню дату й час отримання.';
        return { ok: false, error, pickupIssue };
      }
    }

    const updatedDish = dishService.adjustPortions(dish.id, -portions);
    if (!updatedDish) {
      return { ok: false, error: 'Не вдалося оновити кількість доступних порцій. Спробуйте ще раз.' };
    }

    const newBooking: Booking = {
      id: generateBookingId(),
      userId: user.id,
      sellerId: dish.ownerId,
      buyerName: user.name,
      dishId: dish.id,
      dishTitle: dish.title,
      dishImageUrl: dish.imageUrl,
      sellerName: dish.seller.name,
      location: dish.location,
      pickupAddress: dish.pickupAddress,
      portions,
      unitPrice: dish.isFree ? 0 : dish.price,
      isFree: dish.isFree,
      totalPrice: dish.isFree ? 0 : dish.price * portions,
      status: 'active',
      createdAt: new Date().toISOString(),
      pickupAt: options?.pickupAt || undefined,
      sellerComment: comment || undefined,
    };
    newBooking.reference = bookingReference(newBooking);

    const existing = readAllBookings();
    const saved = storageService.set(BOOKINGS_STORAGE_KEY, [newBooking, ...existing]);

    if (!saved) {
      // Відкат порцій із перевіркою результату
      const rolledBackDish = dishService.adjustPortions(dish.id, portions);
      if (!rolledBackDish) {
        return {
          ok: false,
          error:
            'Не вдалося зберегти бронювання та відновити попередню кількість порцій. Дані можуть бути неузгодженими.',
        };
      }
      return { ok: false, error: 'Не вдалося зберегти бронювання. Зміни скасовано.' };
    }

    notificationService.addBookingEvent(newBooking, 'created');
    const commentResult = comment ? messageService.sendForBooking(user, newBooking.id, comment) : null;
    return { ok: true, booking: newBooking, commentError: commentResult && !commentResult.ok
      ? `Бронювання створено, але коментар не надіслано: ${commentResult.error}` : undefined };
  },

  cancelBooking(userId: string, bookingId: string): BookingActionResult {
    const bookings = readAllBookings();
    const index = bookings.findIndex((b) => b.id === bookingId && b.userId === userId);

    if (index === -1) {
      return { ok: false, error: 'Бронювання не знайдено або у вас немає прав на його скасування.' };
    }

    const target = bookings[index];

    // Захист від повторного скасування та подвійного повернення порцій
    if (target.status !== 'active') {
      return { ok: false, error: 'Це бронювання вже скасоване.' };
    }

    // 1. Якщо страва ще існує в каталозі, спочатку повертаємо порції
    const dishExists = Boolean(dishService.getById(target.dishId));
    if (dishExists) {
      const restoredDish = dishService.adjustPortions(target.dishId, target.portions);
      if (!restoredDish) {
        return {
          ok: false,
          error: 'Не вдалося повернути порції в доступний залишок. Скасування не виконано.',
        };
      }
    }

    // 2. Оновлюємо статус бронювання
    const updatedBooking: Booking = {
      ...target,
      status: 'cancelled',
      cancelledAt: new Date().toISOString(),
    };

    const nextBookings = [...bookings];
    nextBookings[index] = updatedBooking;

    const saved = storageService.set(BOOKINGS_STORAGE_KEY, nextBookings);
    if (!saved) {
      // Відкат повернених порцій із перевіркою результату
      if (dishExists) {
        const rolledBackDish = dishService.adjustPortions(target.dishId, -target.portions);
        if (!rolledBackDish) {
          return {
            ok: false,
            error:
              'Не вдалося зберегти скасування та відновити попередню кількість порцій. Дані можуть бути неузгодженими.',
          };
        }
      }
      return {
        ok: false,
        error: 'Не вдалося зберегти скасування. Зміни скасовано.',
      };
    }

    notificationService.addBookingEvent(updatedBooking, 'cancelled');
    return { ok: true, booking: updatedBooking };
  },
};
