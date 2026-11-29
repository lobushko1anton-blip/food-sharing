import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent, type MutableRefObject } from 'react';
import { useLocation } from 'react-router-dom';
import { SupabaseDishImage } from '../components/dishes/SupabaseDishImage';
import { useAuth } from '../context/AuthContext';
import { loadChat, loadMessagingInbox, mergeMessageHistory, messagePageSize } from '../services/supabaseMessagingInbox';
import { supabaseMessageService, SupabaseCommunicationError, type SupabaseMessageRequest } from '../services/supabaseMessageService';
import { messageLink, type MessageTarget } from '../utils/messageLinks';
import { MessagesView } from './MessagesPage';

type ChatData = NonNullable<Awaited<ReturnType<typeof loadChat>>>;
type Chat = { href: string; status: 'loading' | 'unavailable' | 'error' } | { href: string; status: 'ready'; data: ChatData };
const olderMessagesError = 'Не вдалося завантажити раніші повідомлення.';

export function SupabaseMessagesPage() {
  const { user } = useAuth();
  return user ? <MessagingWorkspace key={user.id} accountId={user.id} /> : null;
}

function getMessageTarget(search: string): MessageTarget | null {
  const params = new URLSearchParams(search);
  const bookingId = params.get('bookingId');
  if (bookingId !== null) return { bookingId };
  const dishId = params.get('dish');
  const peerId = params.get('peer');
  return dishId && peerId ? { dishId, peerId } : null;
}

function RetryMessages({ text, retry }: { text: string; retry: () => void }) {
  return <div role="alert" className="space-y-1 text-sm"><p>{text}</p>
    <button type="button" className="font-semibold text-brand-700 underline dark:text-brand-400" onClick={retry}>Повторити</button>
  </div>;
}

function MessagingWorkspace({ accountId }: { accountId: string }) {
  const { search, key: navigationKey } = useLocation();
  const target = useMemo(() => getMessageTarget(search), [search]);
  const href = target ? messageLink(target) : '';
  const [inbox, setInbox] = useState<Awaited<ReturnType<typeof loadMessagingInbox>>>();
  const [inboxError, setInboxError] = useState(false);
  const [inboxRevision, setInboxRevision] = useState(0);
  const [chat, setChat] = useState<Chat>();
  const [chatRevision, setChatRevision] = useState(0);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [sending, setSending] = useState<ReadonlySet<string>>(new Set());
  const [retry, setRetry] = useState<ReadonlySet<string>>(new Set());
  const [olderLoadingHref, setOlderLoadingHref] = useState<string>();
  const accountLifetime = useRef<AbortController>();
  const chatLifetime = useRef<AbortController>();
  const olderInFlight = useRef<AbortSignal>();
  const sendingInFlight = useRef(new Set<string>());
  const prepared = useRef(new Map<string, SupabaseMessageRequest>());

  const refreshInbox = useCallback(() => setInboxRevision(current => current + 1), []);
  const retryInbox = () => { setInboxError(false); refreshInbox(); };
  const retryChat = () => setChatRevision(current => current + 1);
  const setFeedback = useCallback((key: string, text: string) => setErrors(current => ({ ...current, [key]: text })), []);

  useEffect(() => {
    const controller = new AbortController();
    accountLifetime.current = controller;
    return () => controller.abort();
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void loadMessagingInbox({ accountId, signal: controller.signal }).then(rows => {
      if (controller.signal.aborted) return;
      setInbox(rows);
      setInboxError(false);
    }).catch(() => { if (!controller.signal.aborted) setInboxError(true); });
    return () => controller.abort();
  }, [accountId, inboxRevision, navigationKey]);

  useEffect(() => {
    if (!target) return;
    const controller = new AbortController();
    chatLifetime.current = controller;
    const options = { accountId, signal: controller.signal };
    setChat({ href, status: 'loading' });
    setOlderLoadingHref(undefined);
    void loadChat(target, options).then(async data => {
      if (controller.signal.aborted) return;
      if (!data) { setChat({ href, status: 'unavailable' }); return; }
      setChat({ href, status: 'ready', data });
      try {
        const marked = await supabaseMessageService.markMessagesRead(data.summary.conversation.id, options);
        if (!controller.signal.aborted && marked > 0) refreshInbox();
      } catch {
        if (!controller.signal.aborted) setFeedback(href, 'Не вдалося позначити повідомлення прочитаними. Відкрийте діалог ще раз.');
      }
    }).catch(cause => {
      if (controller.signal.aborted) return;
      const unavailable = cause instanceof SupabaseCommunicationError && ['forbidden', 'invalid_input'].includes(cause.code);
      setChat({ href, status: unavailable ? 'unavailable' : 'error' });
    });
    return () => controller.abort();
  }, [accountId, chatRevision, href, navigationKey, refreshInbox, setFeedback, target]);

  const data = chat?.href === href && chat.status === 'ready' ? chat.data : undefined;

  async function loadOlder(preservePosition: () => void) {
    const signal = chatLifetime.current?.signal;
    if (!data?.olderCursor || !signal || signal.aborted || olderInFlight.current === signal) return;
    olderInFlight.current = signal;
    setOlderLoadingHref(href);
    try {
      const rows = await supabaseMessageService.listOlderMessages(data.summary.conversation.id,
        data.olderCursor, messagePageSize, { accountId, signal });
      if (signal.aborted) return;
      if (rows.some(row => !data.messages.some(existing => existing.id === row.id))) preservePosition();
      setChat(current => current?.href === href && current.status === 'ready' ? {
        ...current, data: { ...current.data, messages: mergeMessageHistory(current.data.messages, rows),
          olderCursor: rows.length === messagePageSize ? rows[rows.length - 1] : undefined },
      } : current);
      setErrors(current => current[href] === olderMessagesError ? { ...current, [href]: '' } : current);
    } catch {
      if (!signal.aborted) setFeedback(href, olderMessagesError);
    } finally {
      if (olderInFlight.current === signal) olderInFlight.current = undefined;
      if (!signal.aborted) setOlderLoadingHref(undefined);
    }
  }

  async function submit(event: FormEvent<HTMLFormElement>, sentId: MutableRefObject<string | undefined>) {
    event.preventDefault();
    const signal = accountLifetime.current?.signal;
    if (!data || !signal || signal.aborted || sendingInFlight.current.has(href)) return;
    const conversationId = data.summary.conversation.id;
    let request = prepared.current.get(href);
    const draft = (drafts[href] ?? '').trim();
    if (!request && !draft) { setFeedback(href, 'Напишіть повідомлення до 1000 символів.'); return; }
    sendingInFlight.current.add(href);
    setSending(new Set(sendingInFlight.current));
    setFeedback(href, '');
    try {
      request ??= await supabaseMessageService.prepareMessage(conversationId, draft, { accountId, signal });
      prepared.current.set(href, request);
      const result = await supabaseMessageService.sendMessage(request, signal);
      if (signal.aborted) return;
      prepared.current.delete(href);
      setRetry(current => new Set([...current].filter(key => key !== href)));
      setDrafts(current => ({ ...current, [href]: '' }));
      sentId.current = result.id;
      setChat(current => current?.href === href && current.status === 'ready' ? {
        ...current, data: { ...current.data, messages: mergeMessageHistory(current.data.messages, [result]) },
      } : current);
      refreshInbox();
    } catch (cause) {
      if (signal.aborted) return;
      const failure = cause instanceof SupabaseCommunicationError ? cause : null;
      if (request && (!failure || failure.outcomeUnknown || (retry.has(href) && failure.code === 'unauthenticated'))) {
        setRetry(current => new Set([...current, href]));
      } else {
        prepared.current.delete(href);
        setRetry(current => new Set([...current].filter(key => key !== href)));
      }
      setFeedback(href, failure?.message ?? 'Не вдалося надіслати повідомлення.');
    } finally {
      sendingInFlight.current.delete(href);
      if (!signal.aborted) setSending(new Set(sendingInFlight.current));
    }
  }

  const inboxStatus = inboxError ? <RetryMessages text="Не вдалося завантажити діалоги." retry={retryInbox} /> :
    !inbox ? <p role="status" className="text-sm">Завантажуємо діалоги…</p> : undefined;
  const chatStatus = !target || (chat?.href === href && chat.status === 'unavailable') ? undefined :
    chat?.href === href && chat.status === 'error' ? <RetryMessages text="Не вдалося відкрити діалог." retry={retryChat} /> :
      <p role="status">Завантажуємо діалог…</p>;

  return <MessagesView server userId={accountId} target={target} threads={inbox?.threads ?? []} inboxStatus={inboxStatus} chatStatus={chatStatus}
    activePeerId={data?.thread.peerId} isOpen={Boolean(data)} canSend={Boolean(data)} booking={data?.thread.booking}
    dish={data?.summary.dish ? { ...data.summary.dish, imageUrl: '' } : undefined}
    peerName={data?.thread.peerName} buyerId={data?.summary.conversation.buyerId}
    photo={data?.summary.cover && <SupabaseDishImage photo={data.summary.cover} alt={data.thread.dishTitle} lazy={false}
      className="size-9 shrink-0 rounded-lg md:size-12" />}
    renderThreadPhoto={thread => {
      const cover = inbox?.covers.get(messageLink(thread.target));
      return cover && <SupabaseDishImage photo={cover} alt="" className="size-9 shrink-0 rounded-md" />;
    }}
    draft={drafts[href] ?? ''} changeDraft={value => { setDrafts(current => ({ ...current, [href]: value })); setFeedback(href, ''); }}
    messages={data?.messages.map(row => ({ ...row, fromId: row.fromUserId })) ?? []} feedback={errors[href]} submit={submit}
    sending={sending.has(href)} retrySend={retry.has(href)}
    loadOlder={data?.olderCursor ? loadOlder : undefined} loadingOlder={olderLoadingHref === href}
  />;
}
