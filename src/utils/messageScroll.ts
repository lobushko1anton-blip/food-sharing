type ScrollPosition = { scrollTop: number; scrollHeight: number; clientHeight: number };
type HistoryPosition = { threadKey: string; lastMessageId?: string };

export function isNearHistoryEnd({ scrollTop, scrollHeight, clientHeight }: ScrollPosition): boolean {
  return scrollHeight - clientHeight - scrollTop <= 80;
}

export function historyScrollAction(
  previous: HistoryPosition | undefined, current: HistoryPosition, nearEnd: boolean, sentMessageId?: string,
): 'bottom' | 'unread' | undefined {
  if (previous?.threadKey !== current.threadKey || (sentMessageId && sentMessageId === current.lastMessageId)) return 'bottom';
  if (!current.lastMessageId || previous.lastMessageId === current.lastMessageId) return undefined;
  return nearEnd ? 'bottom' : 'unread';
}
