import { useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { Star } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { bookingService } from '../services/bookingService';
import { reviewService } from '../services/reviewService';
export function ReviewPage(){
 const {id}=useParams();const {user}=useAuth();const nav=useNavigate();const booking=user&&user.role==='buyer'?bookingService.getByUserId(user.id).find(b=>b.id===id):undefined;
 const [quality,setQuality]=useState(5),[freshness,setFreshness]=useState(5),[comment,setComment]=useState(''),[error,setError]=useState('');
 const submit=(e:FormEvent)=>{e.preventDefault();if(!id)return;const r=reviewService.create(user,id,quality,freshness,comment);if(r.ok&&booking)nav(`/dishes/${booking.dishId}`,{state:{reviewCreated:true}});else setError(r.error||'Не вдалося опублікувати відгук.');};
 if(!user)return <div className="panel">Для відгуку потрібно <Link className="underline" to="/login" state={{from:window.location.pathname}}>увійти</Link>.</div>;
 if(!booking)return <div className="panel">Бронювання не знайдено або недоступне.</div>;
 if(booking.status!=='received')return <div className="panel">Відгук можна залишити після отримання страви. <Link className="underline" to="/my-bookings">Мої бронювання</Link></div>;
 if(reviewService.getByBooking(booking.id))return <div className="panel">Відгук для цього бронювання вже існує. <Link className="underline" to={`/dishes/${booking.dishId}`}>Переглянути</Link></div>;
 const stars=(value:number,set:(n:number)=>void,label:string)=><fieldset><legend className="text-sm font-semibold mb-2">{label}</legend><div className="flex gap-2">{[1,2,3,4,5].map(n=><button key={n} type="button" onClick={()=>set(n)} aria-label={`${label}: ${n} з 5`} aria-pressed={n===value}><Star className={`w-9 h-9 ${n<=value?'fill-yellow-400 text-yellow-500':'text-slate-400'}`}/></button>)}</div></fieldset>;
 return <section className="max-w-3xl mx-auto space-y-5"><Link to="/my-bookings" className="page-subtitle underline">← Мої бронювання</Link><h1 className="text-3xl font-semibold">Залишити відгук</h1><p className="page-subtitle">Поділіться враженнями від страви «{booking.dishTitle}»</p><form noValidate className="panel p-6 space-y-6" onSubmit={submit}>{stars(quality,setQuality,'Якість страви')}{stars(freshness,setFreshness,'Свіжість страви')}<label className="block text-sm font-semibold">Ваш відгук<textarea className={`input-brand !h-32 mt-2 py-3 resize-y ${error ? '!border-2 !border-[#d42323]' : ''}`} aria-invalid={Boolean(error)} maxLength={1000} required value={comment} onChange={e=>setComment(e.target.value)} placeholder="Розкажіть, чи сподобалася вам страва..."/></label>{error&&<p role="alert" className="text-red-700 dark:text-red-300">{error}</p>}<button className="btn-brand w-full" type="submit">Опублікувати відгук</button></form></section>;
}
