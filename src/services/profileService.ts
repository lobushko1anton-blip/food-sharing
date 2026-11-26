import type { User } from '../types/user';
import { bookingService } from './bookingService';
import { dishService } from './dishService';
import { moderationService } from './moderationService';
import { reviewService, type Review } from './reviewService';
import { formatRating, summarizeRatings } from '../utils/reviews';

export function getProfileActivity(user: Pick<User, 'id' | 'role'>): {
  metrics: { label: string; value: number | string; detail?: string }[];
  reviews: Review[];
  rating?: number | null;
} {
  if (user.role === 'buyer') {
    const bookings = bookingService.getByUserId(user.id);
    const reviews = reviewService.getByUser(user.id);
    return { reviews, metrics: [
      { label: 'Усі бронювання', value: bookings.length },
      { label: 'Активні бронювання', value: bookings.filter(booking => booking.status === 'active').length },
      { label: 'Отримані замовлення', value: bookings.filter(booking => booking.status === 'received').length },
      { label: 'Залишені відгуки', value: reviews.length },
    ] };
  }
  if (user.role === 'cook') {
    const dishes = dishService.getByOwnerId(user.id);
    const orders = bookingService.getAllBySellerId(user.id);
    const reviews = reviewService.getBySeller(user.id);
    const { rating } = summarizeRatings(reviews);
    return { reviews, rating, metrics: [
      { label: 'Мої страви', value: dishes.length },
      { label: 'Активні замовлення', value: orders.filter(order => order.status === 'active').length },
      { label: 'Завершені замовлення', value: orders.filter(order => order.status === 'received').length },
      { label: 'Рейтинг', value: formatRating(rating), detail: `Отримано відгуків: ${reviews.length}` },
    ] };
  }
  const decisions = moderationService.getAllDecisions().filter(decision => decision.moderatorId === user.id);
  return { reviews: [], metrics: [
    { label: 'Очікують модерації', value: moderationService.getPendingDishes().length },
    { label: 'Схвалено оголошень', value: decisions.filter(decision => decision.decision === 'approved').length },
    { label: 'Відхилено оголошень', value: decisions.filter(decision => decision.decision === 'rejected').length },
    { label: 'Усього перевірено', value: decisions.length },
  ] };
}
