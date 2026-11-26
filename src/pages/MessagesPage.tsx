import { useEffect, useState, type FormEvent } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import { ArrowDown, ArrowLeft, MessageCircle, Send } from 'lucide-react';
import { useAuth } from '../context/AuthContext';
import { bookingReference, parseBookingTimestamp } from '../services/bookingService';
import { dishService } from '../services/dishService';
import { messageService } from '../services/messageService';
import { bookingDetailsLink, messageLink, type MessageTarget } from '../utils/messageLinks';
import { useMessageScroll } from '../hooks/useMessageScroll';
import { MessageThreadList } from '../components/messages/MessageThreadList';
import { DishPublicCode } from '../components/dishes/DishPublicCode';

const pickupFormat = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});
const statusLabels = { active: 'Очікує отримання', received: 'Отримане', cancelled: 'Скасоване' };

export function MessagesPage() {
  const { user } = useAuth();
  const { search } = useLocation();
  const [params] = useSearchParams();
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{ threadKey: string; text: string }>();
  const [, refresh] = useState(0);
  const bookingId = params.get('bookingId');
  const dishId = params.get('dish') ?? '';
  const peerId = params.get('peer') ?? '';
  const target: MessageTarget | null = bookingId !== null ? { bookingId } : dishId && peerId ? { dishId, peerId } : null;
  const threadKey = target ? messageLink(target) : '';
  const threads = user ? messageService.getThreads(user.id) : [];
  const active = threads.find(thread => messageLink(thread.target) === threadKey);
  const booking = active?.booking;
  const dish = bookingId === null && dishId ? dishService.getById(dishId) : undefined;
  const canSendGeneral = Boolean(user && dish && peerId && user.id !== peerId && (user.id === dish.ownerId || peerId === dish.ownerId));
  const canSend = Boolean(booking) || canSendGeneral;
  const isOpen = canSend || Boolean(active);
  const peerName = active?.peerName ?? (dish?.ownerId === peerId ? dish.seller.name : 'Покупець');
  const draft = drafts[threadKey] ?? '';
  const pickup = booking ? parseBookingTimestamp(booking.pickupAt) : null;
  const messages = user && isOpen
    ? booking ? messageService.getBookingThread(user.id, booking.id) : messageService.getThread(user.id, peerId, dishId)
    : [];
  const { historyRef, hasNewMessages, handleHistoryScroll, scrollToLatest, sentMessageId } =
    useMessageScroll(isOpen ? threadKey : '', messages[messages.length - 1]?.id);

  useEffect(() => {
    const handleStorage = () => refresh(value => value + 1);
    window.addEventListener('storage', handleStorage);
    return () => window.removeEventListener('storage', handleStorage);
  }, []);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!user || !canSend) return;
    const result = booking
      ? messageService.sendForBooking(user, booking.id, draft)
      : messageService.send(user, dishId, peerId, peerName, draft);
    if (result.ok) {
      sentMessageId.current = result.message.id;
      setDrafts(current => ({ ...current, [threadKey]: '' }));
      setFeedback(undefined);
      refresh(value => value + 1);
    } else setFeedback({ threadKey, text: result.error });
  }

  if (!user) return <section className="panel py-12 text-center">
    Увійдіть, щоб обмінюватися повідомленнями. <Link className="underline" to="/login" state={{ from: `/messages${search}` }}>Увійти</Link>
  </section>;

  const buyerId = booking?.userId ?? (user.role === 'cook' ? peerId : user.id);
  const dishPhoto = booking?.dishImageUrl || dish?.imageUrl;
  const dishTitle = booking?.dishTitle ?? dish?.title;
  const showsChat = target !== null;
  const backButton = <Link to="/messages" aria-label="Назад до діалогів"
    className="flex size-8 shrink-0 items-center justify-center rounded-lg border border-brand-700/40 text-brand-700 dark:text-brand-400 md:hidden">
    <ArrowLeft size={17} aria-hidden="true"/>
  </Link>;

  return <section className="flex min-h-0 flex-1 flex-col gap-3 lg:gap-5">
    <div className={`messages-heading shrink-0 ${showsChat ? 'hidden md:block' : ''}`}>
      <h1 className="text-3xl font-semibold">Повідомлення</h1>
      <p className="page-subtitle mt-1">Уточнюйте деталі страви або бронювання.</p>
    </div>
    <div className="grid min-h-0 flex-1 grid-rows-[minmax(0,1fr)] gap-5 md:grid-cols-[minmax(220px,330px)_minmax(0,1fr)]">
      <aside className={`panel min-h-0 min-w-0 flex-col border p-4 !border-brand-700/60 ${showsChat ? 'hidden md:flex' : 'flex'}`}>
        <h2 id="message-dialogs-heading" className="mb-3 shrink-0 text-xl font-semibold">Діалоги</h2>
        <MessageThreadList key={user.id} userId={user.id} threads={threads} activeLink={threadKey} activePeerId={active?.peerId}/>
      </aside>
      <div className={`min-h-0 min-w-0 flex-col overflow-hidden rounded-2xl border border-brand-700/50 bg-white dark:bg-[#1e2c39] ${showsChat ? 'flex' : 'hidden md:flex'}`}>
        {isOpen ? <>
          <header className="messages-chat-header flex shrink-0 items-start gap-2 border-b border-brand-700/20 p-3 md:gap-3 md:p-4">
            {backButton}
            {dishPhoto && <img src={dishPhoto} alt={dishTitle ?? ''} className="size-9 shrink-0 rounded-lg bg-blush object-cover md:size-12 dark:bg-slate-700"/>}
            <div className="min-w-0 flex-1 space-y-0.5 md:space-y-1">
              <h2 className="truncate font-semibold" title={peerName}>{peerName}</h2>
              {booking ? <>
                <p className="page-subtitle truncate text-xs" title={booking.dishTitle}>{booking.dishTitle}</p>
                <Link className="block w-fit max-w-full break-words text-sm font-semibold text-brand-700 underline dark:text-brand-400"
                  to={bookingDetailsLink(booking.id, user.id !== booking.userId)}>Заявка {bookingReference(booking)}</Link>
                <p className="text-xs">{booking.portions} порц. · {statusLabels[booking.status]}</p>
                <p className="text-xs">Заплановане отримання: {pickup === null ? 'час невідомий' : <time dateTime={booking.pickupAt}>{pickupFormat.format(pickup)}</time>}</p>
              </> : dish ? <>
                <Link className="page-subtitle block truncate text-xs underline" title={dish.title} to={`/dishes/${dishId}`}>{dish.title}</Link>
                <DishPublicCode code={dish.publicCode}/>
              </>
                : <p className="page-subtitle text-xs">Оголошення недоступне</p>}
            </div>
            <MessageCircle className="hidden shrink-0 text-brand-700 md:block dark:text-brand-400" aria-hidden="true"/>
          </header>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div ref={historyRef} onScroll={handleHistoryScroll} role="log" aria-label="Історія повідомлень" tabIndex={0}
              className="message-scroll min-h-0 flex-1 overflow-y-auto overscroll-contain">
              <div className="flex min-h-full flex-col justify-end gap-3 p-3 md:p-4">
                {!messages.length && <p className="my-auto text-center text-sm opacity-75">{booking ? 'Почніть діалог щодо цієї заявки.' : 'Почніть діалог про цю страву.'}</p>}
                {messages.map(message => <div key={message.id}
                  className={`min-w-0 max-w-[85%] shrink-0 rounded-xl border p-3 ${message.fromId === buyerId ? 'self-end border-brand-700/40 bg-blush dark:bg-[#354849]' : 'self-start border-brand-700/20 bg-white dark:bg-slate-700'}`}>
                  <p className="whitespace-pre-wrap break-words text-sm">{message.text}</p>
                  <p className="page-subtitle mt-1 text-[11px]">{new Date(message.createdAt).toLocaleString('uk-UA', { hour: '2-digit', minute: '2-digit', day: '2-digit', month: '2-digit' })}</p>
                </div>)}
              </div>
            </div>
            {hasNewMessages && <button type="button" onClick={scrollToLatest}
              className="absolute bottom-2 left-1/2 flex -translate-x-1/2 items-center gap-1.5 whitespace-nowrap rounded-full border border-brand-700/40 bg-white px-3 py-1.5 text-xs font-semibold text-brand-700 shadow dark:bg-slate-800 dark:text-brand-400">
              <ArrowDown size={14} aria-hidden="true"/> Нові повідомлення
            </button>}
          </div>
          {canSend && <form noValidate className="flex shrink-0 gap-2 border-t border-brand-700/20 p-3" onSubmit={submit}>
            <label className="sr-only" htmlFor="message">Повідомлення</label>
            <input key={threadKey} id="message" className="input-brand min-w-0 text-base lg:text-sm" maxLength={1000} required value={draft}
              onChange={event => {
                const value = event.target.value;
                setDrafts(current => ({ ...current, [threadKey]: value }));
                setFeedback(undefined);
              }} placeholder="Напишіть повідомлення..."/>
            <button type="submit" className="btn-brand shrink-0 !px-4" aria-label="Надіслати"><Send size={19}/></button>
          </form>}
          {feedback?.threadKey === threadKey && <p role="alert" className="shrink-0 px-3 pb-3 text-sm text-red-700 dark:text-red-300">{feedback.text}</p>}
        </> : <div className="flex flex-1 flex-col items-center justify-center gap-3 p-8 text-center">
          {showsChat && backButton}
          <MessageCircle size={44} className="text-brand-700" aria-hidden="true"/>
          <p className="font-semibold">{bookingId === null ? 'Оберіть діалог або відкрийте страву з каталогу' : 'Діалог цієї заявки недоступний'}</p>
          <Link to="/" className="text-brand-700 underline dark:text-brand-400">До каталогу</Link>
        </div>}
      </div>
    </div>
  </section>;
}
