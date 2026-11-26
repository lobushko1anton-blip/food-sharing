import { useEffect, useRef, useState } from 'react';

export const highlightedBookingClass = 'scroll-mt-24 ring-2 ring-brand-500 dark:ring-brand-400 !bg-brand-50 dark:!bg-[#203d34]';

export function useBookingFocus(bookingId: string | null) {
  const target = useRef<HTMLElement>(null);
  const [highlighted, setHighlighted] = useState(bookingId !== null);

  useEffect(() => {
    if (!bookingId || !target.current) {
      setHighlighted(false);
      return;
    }
    setHighlighted(true);
    target.current.scrollIntoView({ block: 'start' });
    target.current.focus({ preventScroll: true });
    const timeout = window.setTimeout(() => setHighlighted(false), 3000);
    return () => window.clearTimeout(timeout);
  }, [bookingId]);

  return { target, highlighted };
}
