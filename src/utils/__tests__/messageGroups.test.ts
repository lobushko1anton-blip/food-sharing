import { describe, expect, it } from 'vitest';
import type { MessageThread } from '../../services/messageService';
import { groupMessageThreads } from '../messageGroups';

const general = (peerId: string): MessageThread => ({
  peerId, peerName: 'Однакове ім’я', dishId: 'dish-1', dishTitle: 'Суп', target: { dishId: 'dish-1', peerId },
});

const booking = (peerId: string, id: string, createdAt?: string): MessageThread => ({
  ...general(peerId), target: { bookingId: id },
  booking: {
    id, userId: 'viewer', sellerId: peerId, dishId: 'dish-1', dishTitle: 'Суп', dishImageUrl: '', sellerName: 'Продавець',
    location: '', portions: 1, unitPrice: 0, isFree: true, totalPrice: 0, status: 'active', createdAt,
  },
});

const withMessage = (thread: MessageThread, createdAt: string): MessageThread => ({
  ...thread, last: {
    id: 'message-1', dishId: thread.dishId, fromId: thread.peerId, fromName: thread.peerName,
    toId: 'viewer', toName: 'Покупець', text: 'Привіт', createdAt,
  },
});

describe('групування діалогів', () => {
  it('розділяє людей з однаковим ім’ям та зберігає окремі заявки однієї страви', () => {
    const first = booking('seller-1', 'booking-1');
    const second = booking('seller-1', 'booking-2');
    const question = general('seller-1');
    const other = booking('seller-2', 'booking-3');
    const groups = groupMessageThreads([question, first, other, second]);
    expect(groups.map(group => group.peerId)).toEqual(['seller-1', 'seller-2']);
    expect(groups[0].threads.map(item => item.thread.target)).toEqual([question.target, first.target, second.target]);
    expect(groups[1].threads[0].thread.target).toEqual(other.target);
  });

  it('сортує за фактичною активністю, а для порожніх заявок використовує відому дату створення', () => {
    const unknown = booking('peer-1', 'unknown', '2026-11-25');
    const empty = booking('peer-1', 'empty', '2026-11-25T08:15:00Z');
    const first = withMessage(general('peer-1'), '2026-11-25T09:00:00+02:00');
    const second = withMessage(general('peer-2'), '2026-11-25T09:15:00Z');
    const groups = groupMessageThreads([unknown, first, second, empty]);
    expect(groups.map(group => group.peerId)).toEqual(['peer-2', 'peer-1']);
    expect(groups[1].threads.map(item => item.thread.target)).toEqual([empty.target, first.target, unknown.target]);
    expect(groups[1].threads[0].activity?.dateTime).toBe(empty.booking?.createdAt);
    expect(groups[1].threads[2].activity).toBeUndefined();
  });
});
