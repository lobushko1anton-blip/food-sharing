import { useEffect, useState } from 'react';

type ReadState<T> = { status: 'loading' } | { status: 'error' } | { status: 'ready'; data: T };

export function useSupabaseDishRead<T>(load: (signal: AbortSignal) => Promise<T>) {
  const [state, setState] = useState<ReadState<T>>({ status: 'loading' });
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal).then(data => {
      if (!controller.signal.aborted) setState({ status: 'ready', data });
    }).catch(() => {
      if (!controller.signal.aborted) setState({ status: 'error' });
    });
    return () => controller.abort();
  }, [load, attempt]);

  return {
    state,
    retry() {
      setState({ status: 'loading' });
      setAttempt(current => current + 1);
    },
  };
}
