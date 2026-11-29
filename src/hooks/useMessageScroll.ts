import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { historyScrollAction, isNearHistoryEnd } from '../utils/messageScroll';

const useBrowserLayoutEffect = typeof window === 'undefined' ? useEffect : useLayoutEffect;

export function useMessageScroll(threadKey: string, lastMessageId?: string, firstMessageId?: string) {
  const historyRef = useRef<HTMLDivElement>(null);
  const previous = useRef<{ threadKey: string; lastMessageId?: string }>();
  const nearEnd = useRef(true);
  const sentMessageId = useRef<string>();
  const [hasNewMessages, setHasNewMessages] = useState(false);
  const prepend = useRef<{ threadKey: string; firstMessageId?: string; scrollHeight: number; scrollTop: number }>();

  function preserveHistoryPosition() {
    const history = historyRef.current;
    if (history) prepend.current = { threadKey, firstMessageId, scrollHeight: history.scrollHeight, scrollTop: history.scrollTop };
  }

  const scrollToLatest = useCallback(() => {
    const history = historyRef.current;
    if (history) history.scrollTop = history.scrollHeight;
    nearEnd.current = true;
    setHasNewMessages(false);
  }, []);

  function handleHistoryScroll() {
    if (!historyRef.current) return;
    nearEnd.current = isNearHistoryEnd(historyRef.current);
    if (nearEnd.current) setHasNewMessages(false);
  }

  useBrowserLayoutEffect(() => {
    const current = { threadKey, lastMessageId };
    const action = historyScrollAction(previous.current, current, nearEnd.current, sentMessageId.current);
    previous.current = current;
    sentMessageId.current = undefined;
    if (action === 'bottom') scrollToLatest();
    else if (action === 'unread') setHasNewMessages(true);
  }, [threadKey, lastMessageId, scrollToLatest]);

  useBrowserLayoutEffect(() => {
    const pending = prepend.current;
    const history = historyRef.current;
    if (!pending || !history) return;
    if (pending.threadKey !== threadKey) prepend.current = undefined;
    else if (pending.firstMessageId !== firstMessageId) {
      prepend.current = undefined;
      history.scrollTop = pending.scrollTop + history.scrollHeight - pending.scrollHeight;
    }
  }, [firstMessageId, threadKey]);

  useEffect(() => {
    const history = historyRef.current;
    if (!history || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(() => { if (nearEnd.current) scrollToLatest(); });
    observer.observe(history);
    return () => observer.disconnect();
  }, [threadKey, scrollToLatest]);

  return { historyRef, hasNewMessages, handleHistoryScroll, scrollToLatest, sentMessageId, preserveHistoryPosition };
}
