import { useEffect, useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import type { SupabaseDishPhoto } from '../../services/supabaseDishService';

type PhotoProps = {
  photo?: SupabaseDishPhoto; alt: string; className?: string; lazy?: boolean;
};

export function SupabaseDishImage(props: PhotoProps) {
  return <DishImageResource key={props.photo?.storagePath} {...props} />;
}

function DishImageResource({ photo, alt, className = '', lazy = true }: PhotoProps) {
  const container = useRef<HTMLSpanElement>(null);
  const [source, setSource] = useState<string | null>(null);
  const path = photo?.storagePath;

  useEffect(() => {
    if (!path) return;
    const controller = new AbortController();
    let revoke: (() => void) | undefined;
    const load = () => {
      void import('../../services/supabaseDishService').then(({ supabaseDishService }) => {
        controller.signal.throwIfAborted();
        return supabaseDishService.createPhotoUrl({ storagePath: path }, controller.signal);
      })
        .then(resource => {
          if (controller.signal.aborted) resource.revoke();
          else {
            revoke = resource.revoke;
            setSource(resource.url);
          }
        }).catch(() => {
          if (!controller.signal.aborted) setSource(null);
        });
    };
    let observer: IntersectionObserver | undefined;
    if (lazy && container.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (controller.signal.aborted || !entries.some(entry => entry.isIntersecting)) return;
        observer?.disconnect();
        load();
      });
      observer.observe(container.current);
    } else load();
    return () => {
      controller.abort();
      observer?.disconnect();
      revoke?.();
    };
  }, [lazy, path]);

  return <span ref={container} className={`flex items-center justify-center overflow-hidden bg-slate-100 dark:bg-slate-800 ${className}`}>
    {source
      ? <img src={source} alt={alt} className="h-full w-full object-cover" onError={() => setSource(null)} />
      : <ImageOff size={18} className="text-slate-500 dark:text-slate-400" aria-label={alt ? 'Фото недоступне' : undefined} aria-hidden={!alt} />}
  </span>;
}
