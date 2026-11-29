import { useState } from 'react';
import { useAuth } from '../context/AuthContext';
import { dishService } from '../services/dishService';
import { moderationService } from '../services/moderationService';
import type { Dish } from '../types/dish';
import { MyDishesView } from '../components/dishes/MyDishesView';

export function MyDishesPage() {
  const { user } = useAuth();
  const [dishes, setDishes] = useState<Dish[]>(() =>
    user ? dishService.getByOwnerId(user.id) : [],
  );
  const [feedback, setFeedback] = useState<{ type: 'error' | 'success'; text: string } | null>(null);

  if (!user) {
    return null;
  }

  const refresh = () => {
    setDishes(dishService.getByOwnerId(user.id));
  };

  const handlePause = (dishId: string) => {
    const res = dishService.pauseDish(user, dishId);
    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error ?? 'Помилка призупинення.' });
      return;
    }
    setFeedback({ type: 'success', text: 'Оголошення призупинено.' });
    refresh();
  };

  const handleResume = (dishId: string) => {
    const res = dishService.resumeDish(user, dishId);
    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error ?? 'Помилка відновлення.' });
      return;
    }
    setFeedback({ type: 'success', text: 'Оголошення відновлено.' });
    refresh();
  };

  const handleSubmitDraft = (dishId: string) => {
    const res = dishService.submitDraft(user, dishId);
    if (!res.ok) {
      setFeedback({ type: 'error', text: res.error ?? 'Не вдалося надіслати на модерацію.' });
      return;
    }
    setFeedback({ type: 'success', text: 'Чернетку надіслано на модерацію.' });
    refresh();
  };

  return <MyDishesView dishes={dishes} feedback={feedback} onPause={handlePause} onResume={handleResume}
    onSubmit={handleSubmitDraft} rejectionReason={dish => {
      const decision = moderationService.getLatestDecision(dish.id);
      return decision?.decision === 'rejected' ? decision.reason : undefined;
    }} />;
}
