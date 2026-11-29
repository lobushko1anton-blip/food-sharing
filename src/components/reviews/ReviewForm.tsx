import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Star } from 'lucide-react';

export type ReviewValues = { quality: number; freshness: number; text: string };

export function ReviewNotReceived() {
  return <div className="panel">Відгук можна залишити після отримання страви. <Link className="underline" to="/my-bookings">Мої бронювання</Link></div>;
}

function Stars({ value, onChange, label, disabled }: {
  value: number; onChange: (score: number) => void; label: string; disabled: boolean;
}) {
  return <fieldset disabled={disabled}><legend className="text-sm font-semibold mb-2">{label}</legend>
    <div className="flex gap-2">{[1, 2, 3, 4, 5].map(score =>
      <button key={score} type="button" onClick={() => onChange(score)} aria-label={`${label}: ${score} з 5`} aria-pressed={score === value}>
        <Star className={`w-9 h-9 ${score <= value ? 'fill-yellow-400 text-yellow-500' : 'text-slate-400'}`} />
      </button>)}</div>
  </fieldset>;
}

export function ReviewForm({ dishTitle, error, onSubmit, pending = false, retry = false }: {
  dishTitle: string; error: string; onSubmit: (values: ReviewValues) => void; pending?: boolean; retry?: boolean;
}) {
  const [quality, setQuality] = useState(5);
  const [freshness, setFreshness] = useState(5);
  const [comment, setComment] = useState('');
  const locked = pending || retry;
  return <section className="max-w-3xl mx-auto space-y-5">
    <Link to="/my-bookings" className="page-subtitle underline">← Мої бронювання</Link>
    <h1 className="text-3xl font-semibold">Залишити відгук</h1>
    <p className="page-subtitle">Поділіться враженнями від страви «{dishTitle}»</p>
    <form noValidate className="panel p-6 space-y-6" onSubmit={event => {
      event.preventDefault();
      if (!pending) onSubmit({ quality, freshness, text: comment });
    }}>
      <Stars value={quality} onChange={setQuality} label="Якість страви" disabled={locked} />
      <Stars value={freshness} onChange={setFreshness} label="Свіжість страви" disabled={locked} />
      <label className="block text-sm font-semibold">Ваш відгук
        <textarea id="review-comment" className={`input-brand !h-32 mt-2 py-3 resize-y ${error ? '!border-2 !border-[#d42323]' : ''}`}
          aria-invalid={Boolean(error)} maxLength={1000} required disabled={locked}
          value={comment} onChange={event => setComment(event.target.value)} placeholder="Розкажіть, чи сподобалася вам страва..." />
      </label>
      {error && <p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}
      <button className="btn-brand w-full disabled:opacity-50" type="submit" disabled={pending}>
        {pending ? 'Публікуємо…' : retry ? 'Повторити публікацію' : 'Опублікувати відгук'}
      </button>
    </form>
  </section>;
}
