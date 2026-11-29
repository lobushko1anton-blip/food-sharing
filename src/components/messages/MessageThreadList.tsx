import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { ChevronDown } from 'lucide-react';
import { bookingReference } from '../../services/bookingService';
import type { MessageThread } from '../../services/messageService';
import { groupMessageThreads } from '../../utils/messageGroups';
import { messageLink } from '../../utils/messageLinks';
import { DishPublicCode } from '../dishes/DishPublicCode';

const activityFormat = new Intl.DateTimeFormat('uk-UA', {
  day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
});

function readExpandedGroups(storageKey: string): Set<string> {
  try {
    const value: unknown = JSON.parse(sessionStorage.getItem(storageKey) ?? '[]');
    if (Array.isArray(value)) return new Set(value.filter((id): id is string => typeof id === 'string'));
  } catch {
    // Налаштування вкладки необов’язкові для відображення діалогів.
  }
  return new Set();
}

export type InboxThread = MessageThread & { unreadCount?: number };

export function MessageThreadList({ userId, threads, activeLink, activePeerId, persistGroups = true, status, renderPhoto }: {
  userId: string; threads: readonly InboxThread[]; activeLink: string; activePeerId?: string;
  persistGroups?: boolean; status?: ReactNode; renderPhoto?: (thread: InboxThread) => ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const activeItem = useRef<HTMLAnchorElement>(null);
  const lastOpened = useRef<{ link: string; peerId: string }>();
  const id = useId();
  const storageKey = `food_sharing_expanded_message_groups_v1:${userId}`;
  const [expanded, setExpanded] = useState(() => {
    const saved = persistGroups ? readExpandedGroups(storageKey) : new Set<string>();
    if (activePeerId) saved.add(activePeerId);
    return saved;
  });

  useEffect(() => {
    if (!activePeerId) return;
    lastOpened.current = { link: activeLink, peerId: activePeerId };
    setExpanded(current => current.has(activePeerId) ? current : new Set([...current, activePeerId]));
  }, [activePeerId, activeLink]);

  useEffect(() => {
    if (!persistGroups) return;
    try { sessionStorage.setItem(storageKey, JSON.stringify([...expanded])); } catch { /* Стан доступний у межах сторінки. */ }
  }, [storageKey, expanded, persistGroups]);

  const returning = !activeLink ? lastOpened.current : undefined;
  const revealLink = activePeerId ? activeLink : returning?.link;
  const revealPeer = activePeerId ?? returning?.peerId;
  const canReveal = Boolean(revealPeer && expanded.has(revealPeer));
  useEffect(() => {
    const viewport = list.current;
    if (!viewport || !canReveal || !revealLink) return;
    const reveal = () => {
      if (!viewport.clientHeight) return;
      const selected = activeItem.current ?? Array.from(viewport.querySelectorAll('a'))
        .find(link => link.getAttribute('href') === revealLink);
      if (!selected) return;
      const top = viewport.getBoundingClientRect().top + viewport.clientTop;
      const bottom = top + viewport.clientHeight;
      const item = selected.getBoundingClientRect();
      if (item.top < top) viewport.scrollTop += item.top - top;
      else if (item.bottom > bottom) viewport.scrollTop += item.bottom - bottom;
    };
    reveal();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(reveal);
    observer.observe(viewport);
    return () => observer.disconnect();
  }, [canReveal, revealLink]);

  const toggle = (peerId: string) => setExpanded(current => {
    const next = new Set(current);
    if (next.has(peerId)) next.delete(peerId);
    else next.add(peerId);
    return next;
  });
  const groups = groupMessageThreads(threads);

  return <div ref={list} role="region" aria-labelledby="message-dialogs-heading" tabIndex={0}
    className="message-scroll min-h-0 flex-1 space-y-2 overflow-y-auto overscroll-contain pr-1">
    {status ?? (!groups.length && <p className="text-sm">Діалогів поки немає. Напишіть продавцеві зі сторінки страви.</p>)}
    {groups.map((group, index) => {
      const open = expanded.has(group.peerId);
      const groupId = `${id}-${index}`;
      const activeGroup = group.peerId === activePeerId;
      const unread = group.threads.reduce((total, { thread }) => total + (thread.unreadCount ?? 0), 0);
      return <div key={group.peerId} className={`rounded-xl border ${activeGroup ? 'border-brand-700/70 dark:border-brand-500' : 'border-brand-700/20'} bg-white/50 dark:bg-slate-800`}>
        <button type="button" aria-expanded={open} aria-controls={groupId} onClick={() => toggle(group.peerId)}
          className="flex min-h-12 w-full items-center gap-2.5 rounded-xl px-3 py-2.5 text-left focus-visible:-outline-offset-2">
          <span aria-hidden="true" className="flex size-9 shrink-0 items-center justify-center rounded-full bg-brand-50 font-bold text-brand-700 dark:bg-brand-700/25 dark:text-brand-300">
            {group.peerName.trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join('').toLocaleUpperCase('uk-UA') || '?'}
          </span>
          <span className="min-w-0 flex-1 truncate text-sm font-semibold" title={group.peerName}>{group.peerName}</span>
          {unread > 0 && <UnreadBadge count={unread} />}
          <ChevronDown size={17} aria-hidden="true" className={`shrink-0 text-brand-700 dark:text-brand-400 ${open ? 'rotate-180' : ''}`}/>
        </button>
        <ul id={groupId} hidden={!open} className="space-y-1 border-t border-brand-700/20 p-2">
          {open && group.threads.map(({ thread, activity }) => {
            const link = messageLink(thread.target);
            const selected = link === activeLink;
            return <li key={link}>
              <Link ref={selected ? activeItem : undefined} to={link} aria-current={selected ? 'page' : undefined}
                className={`flex min-h-12 items-start gap-2 rounded-lg border px-2.5 py-2 focus-visible:-outline-offset-2 ${selected ? 'border-brand-700 bg-white dark:border-brand-400 dark:bg-slate-900' : 'border-transparent hover:bg-white/75 dark:hover:bg-slate-900/60'}`}>
                {renderPhoto?.(thread) ?? (thread.dishImageUrl && <img key={thread.dishImageUrl} src={thread.dishImageUrl} alt="" loading="lazy" className="size-9 shrink-0 rounded-md bg-blush object-cover dark:bg-slate-700"
                  onError={event => { event.currentTarget.hidden = true; }}/>) }
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-semibold" title={thread.dishTitle}>{thread.dishTitle}</span>
                  <span className="page-subtitle block break-words text-xs">{thread.booking ? bookingReference(thread.booking) : 'Загальні питання'}</span>
                  {!thread.booking && <DishPublicCode code={thread.dishPublicCode}/>}
                  {thread.last && <span className="block truncate text-xs opacity-75">{thread.last.text}</span>}
                  {activity && <time dateTime={activity.dateTime} className="page-subtitle block text-[11px]">{activityFormat.format(activity.timestamp)}</time>}
                </span>
                {!!thread.unreadCount && <UnreadBadge count={thread.unreadCount} />}
              </Link>
            </li>;
          })}
        </ul>
      </div>;
    })}
  </div>;
}

function UnreadBadge({ count }: { count: number }) {
  return <span aria-label={`Непрочитаних повідомлень: ${count}`}
    className="shrink-0 rounded-full bg-brand-700 px-2 py-0.5 text-xs font-semibold text-white">{count}</span>;
}
