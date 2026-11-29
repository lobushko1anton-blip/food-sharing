import { parseBookingTimestamp } from '../services/bookingService';
import type { MessageThread } from '../services/messageService';

type ThreadActivity = { dateTime: string; timestamp: number };
type GroupedThread<T> = { thread: T; activity?: ThreadActivity };

export function groupMessageThreads<T extends MessageThread>(threads: readonly T[]) {
  const sorted = threads.map((thread): GroupedThread<T> => {
    const dateTime = thread.last?.createdAt ?? thread.booking?.createdAt;
    const timestamp = parseBookingTimestamp(dateTime);
    return { thread, activity: dateTime && timestamp !== null ? { dateTime, timestamp } : undefined };
  }).sort((a, b) => (b.activity?.timestamp ?? Number.MIN_SAFE_INTEGER) - (a.activity?.timestamp ?? Number.MIN_SAFE_INTEGER));

  const groups = new Map<string, { peerId: string; peerName: string; threads: GroupedThread<T>[] }>();
  for (const item of sorted) {
    const { peerId, peerName } = item.thread;
    const group = groups.get(peerId);
    if (group) group.threads.push(item);
    else groups.set(peerId, { peerId, peerName, threads: [item] });
  }
  return [...groups.values()];
}
