import { useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { ReviewForm, ReviewNotReceived } from '../components/reviews/ReviewForm';
import { useAuth } from '../context/AuthContext';
import { bookingService } from '../services/bookingService';
import { reviewService } from '../services/reviewService';

export function ReviewPage() {
  const { id } = useParams();
  const { user } = useAuth();
  const navigate = useNavigate();
  const booking = user?.role === 'buyer' ? bookingService.getByUserId(user.id).find(row => row.id === id) : undefined;
  const [error, setError] = useState('');

  if (!user) return <div className="panel">Для відгуку потрібно <Link className="underline" to="/login" state={{from: window.location.pathname}}>увійти</Link>.</div>;
  if (!booking) return <div className="panel">Бронювання не знайдено або недоступне.</div>;
  if (booking.status !== 'received') return <ReviewNotReceived />;
  if (reviewService.getByBooking(booking.id)) return <div className="panel">Відгук для цього бронювання вже існує. <Link className="underline" to={`/dishes/${booking.dishId}`}>Переглянути</Link></div>;

  return <ReviewForm dishTitle={booking.dishTitle} error={error} onSubmit={({ quality, freshness, text }) => {
    const result = reviewService.create(user, booking.id, quality, freshness, text);
    if (result.ok) navigate(`/dishes/${booking.dishId}`, { state: { reviewCreated: true } });
    else setError(result.error || 'Не вдалося опублікувати відгук.');
  }} />;
}
