export type MessageTarget = { bookingId: string } | { dishId: string; peerId: string };

export function messageLink(target: MessageTarget): string {
  const params = new URLSearchParams('bookingId' in target
    ? { bookingId: target.bookingId }
    : { dish: target.dishId, peer: target.peerId });
  return `/messages?${params}`;
}

export function bookingListPath(isSeller: boolean): string {
  return isSeller ? '/orders' : '/my-bookings';
}

export function bookingDetailsLink(bookingId: string, isSeller: boolean): string {
  return `${bookingListPath(isSeller)}?${new URLSearchParams({ bookingId })}`;
}
