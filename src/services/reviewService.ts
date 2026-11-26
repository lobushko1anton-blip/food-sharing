import type { User } from '../types/user';
import { bookingReference, bookingService } from './bookingService';
import { storageService } from './storageService';
import { dishService } from './dishService';
import { authService } from './authService';
import { notificationService } from './notificationService';
import { readAllBookings } from './bookingStorage';
import { newestReviewsFirst, summarizeRatings, type RatingSummary } from '../utils/reviews';
export const REVIEWS_KEY='food_sharing_reviews_v1';
export type Review={id:string;bookingId:string;dishId:string;buyerId:string;buyerName:string;quality:number;freshness:number;text:string;createdAt?:string|null};
const all=():Review[]=>{const v=storageService.get<unknown>(REVIEWS_KEY,[]);return Array.isArray(v)?v.filter((r):r is Review=>Boolean(r&&typeof r==='object'&&typeof (r as Review).bookingId==='string')):[];};
function withDisplayNames(reviews: Review[]): Review[] {
 const names = authService.getPublicDisplayNames();
 return names.size ? reviews.map(review => ({ ...review, buyerName: names.get(review.buyerId) ?? review.buyerName })) : reviews;
}
function reviewsBySeller(): Map<string, Review[]> {
 const reviews = all();
 const groups = new Map<string, Review[]>();
 if (!reviews.length) return groups;
 const owners = new Map(dishService.getAll().map(dish => [dish.id, dish.ownerId]));
 const bookings = new Map(readAllBookings().map(booking => [booking.id, booking]));
 for (const review of reviews) {
  const booking = bookings.get(review.bookingId);
  const owner = owners.get(review.dishId);
  if (booking && (booking.dishId !== review.dishId || (booking.sellerId && owner && booking.sellerId !== owner))) continue;
  const sellerId = booking?.sellerId || owner;
  if (!sellerId) continue;
  const group = groups.get(sellerId);
  if (group) group.push(review);
  else groups.set(sellerId, [review]);
 }
 return groups;
}
export const reviewService={
 getByDish(id:string){return withDisplayNames(newestReviewsFirst(all().filter(r=>r.dishId===id)));},
 getByUser(id:string){return withDisplayNames(newestReviewsFirst(all().filter(r=>r.buyerId===id)));},
 getBySeller(id: string) { return withDisplayNames(newestReviewsFirst(reviewsBySeller().get(id) ?? [])); },
 getSellerRatings(): ReadonlyMap<string, RatingSummary> {
  return new Map(Array.from(reviewsBySeller(), ([sellerId, reviews]) => [sellerId, summarizeRatings(reviews)]));
 },
 getByBooking(id:string){return all().find(r=>r.bookingId===id);},
 getAll(){return withDisplayNames(all());},
 create(user:User|null,bookingId:string,quality:number,freshness:number,text:string){
  if(!user||user.role!=='buyer')return {ok:false,error:'Лише авторизований покупець може залишити відгук.'};
  const booking=bookingService.getByUserId(user.id).find(b=>b.id===bookingId);
  if(!booking)return {ok:false,error:'Бронювання не знайдено.'};
  if(booking.status!=='received')return {ok:false,error:'Відгук можна залишити після отримання страви.'};
  if(all().some(r=>r.bookingId===bookingId))return {ok:false,error:'Відгук для цього бронювання вже існує.'};
  if(!Number.isInteger(quality)||quality<1||quality>5||!Number.isInteger(freshness)||freshness<1||freshness>5)return {ok:false,error:'Оцінка повинна бути від 1 до 5.'};
  const trimmed=text.trim();if(!trimmed||trimmed.length>1000)return {ok:false,error:'Напишіть коментар до 1000 символів.'};
  const review:Review={id:`rev-${Date.now()}-${Math.random().toString(36).slice(2)}`,bookingId,dishId:booking.dishId,buyerId:user.id,buyerName:user.name,quality,freshness,text:trimmed,createdAt:new Date().toISOString()};
  if(!storageService.set(REVIEWS_KEY,[review,...all()]))return {ok:false,error:'Не вдалося зберегти відгук.'};
  const dish=dishService.getById(booking.dishId);
  if(dish)notificationService.add(dish.ownerId,'Новий відгук',`${user.name} оцінив(ла) страву «${booking.dishTitle}».`,`/dishes/${encodeURIComponent(booking.dishId)}`,{
    type: 'review', eventKey: `review:${review.id}`, dishId: dish.id, dishTitle: booking.dishTitle,
    bookingId: booking.id, reference: bookingReference(booking),
  });
  return {ok:true,review};
 }
};
