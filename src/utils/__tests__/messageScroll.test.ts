import { describe, expect, it } from 'vitest';
import { historyScrollAction, isNearHistoryEnd } from '../messageScroll';

const previous = { threadKey: 'booking-1', lastMessageId: 'message-1' };
const updated = { ...previous, lastMessageId: 'message-2' };

describe('прокрутка історії діалогу', () => {
  it('відкриває історію в кінці навіть після читання старої історії іншого діалогу', () => {
    expect(historyScrollAction(undefined, previous, false)).toBe('bottom');
    expect(historyScrollAction(previous, { ...updated, threadKey: 'booking-2' }, false)).toBe('bottom');
  });

  it('після власного надсилання переходить униз, навіть якщо користувач був вище', () => {
    expect(historyScrollAction(previous, updated, false, 'message-2')).toBe('bottom');
  });

  it('під час надходження повідомлення враховує позицію до оновлення', () => {
    const dimensions = { clientHeight: 360, scrollHeight: 1000 };
    const nearEnd = isNearHistoryEnd({ ...dimensions, scrollTop: 580 });
    const readingOlder = isNearHistoryEnd({ ...dimensions, scrollTop: 320 });
    expect(historyScrollAction(previous, updated, nearEnd)).toBe('bottom');
    expect(historyScrollAction(previous, updated, readingOlder)).toBe('unread');
  });

  it('зберігає позицію під час редагування чернетки або стороннього оновлення', () => {
    expect(historyScrollAction(previous, previous, false)).toBeUndefined();
    expect(historyScrollAction(previous, { threadKey: previous.threadKey }, false)).toBeUndefined();
  });
});
