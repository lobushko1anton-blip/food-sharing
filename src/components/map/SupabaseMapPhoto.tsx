import { useEffect, useRef, useState } from 'react';
import { ImageOff } from 'lucide-react';
import { DishMapPinPhoto } from './DishMapPin';

type PhotoResource = { url: string; revoke: () => void };
type LoadPhoto = (path: string, signal: AbortSignal) => Promise<PhotoResource>;

async function loadPhoto(path: string, signal: AbortSignal) {
  const { supabaseDishService } = await import('../../services/supabaseDishService');
  signal.throwIfAborted();
  return supabaseDishService.createPhotoUrl({ storagePath: path }, signal);
}

/** Share a private download within one map until its last consumer releases it. */
export function createMapPhotoCache(load: LoadPhoto = loadPhoto) {
  type Entry = { url: Promise<string | null>; consumers: number; dispose: () => void };
  const entries = new Map<string, Entry>();

  return (path: string) => {
    let entry = entries.get(path);
    if (!entry) {
      const controller = new AbortController();
      let resource: PhotoResource | undefined;
      const url = load(path, controller.signal).then(photo => {
        if (controller.signal.aborted) {
          photo.revoke();
          return null;
        }
        resource = photo;
        return photo.url;
      }).catch(() => null);
      entry = { url, consumers: 0, dispose: () => {
        controller.abort();
        resource?.revoke();
      } };
      entries.set(path, entry);
    }

    const acquired = entry;
    acquired.consumers += 1;
    let released = false;
    return { url: acquired.url, release() {
      if (released) return;
      released = true;
      acquired.consumers -= 1;
      if (acquired.consumers === 0) {
        entries.delete(path);
        acquired.dispose();
      }
    } };
  };
}

type PhotoProps = {
  path?: string;
  acquire: ReturnType<typeof createMapPhotoCache>;
} & ({ pin: true } | { pin?: false; className: string });

export function SupabaseMapPhoto(props: PhotoProps) {
  return <MapPhotoResource key={props.path} {...props} />;
}

function MapPhotoResource({ path, acquire, ...presentation }: PhotoProps) {
  const target = useRef<HTMLSpanElement>(null);
  const [url, setUrl] = useState<string | null>(null);

  useEffect(() => {
    if (!path) return;
    let lease: ReturnType<typeof acquire> | undefined;
    let disposed = false;
    const load = () => {
      if (disposed || lease) return;
      lease = acquire(path);
      void lease.url.then(source => {
        if (!disposed) setUrl(source);
      });
    };
    let observer: IntersectionObserver | undefined;
    if (target.current && typeof IntersectionObserver !== 'undefined') {
      observer = new IntersectionObserver(entries => {
        if (!entries.some(entry => entry.isIntersecting)) return;
        observer?.disconnect();
        load();
      });
      observer.observe(target.current);
    } else load();

    return () => {
      disposed = true;
      observer?.disconnect();
      lease?.release();
    };
  }, [acquire, path]);

  const clear = () => setUrl(null);
  return presentation.pin ? <span ref={target} className="pointer-events-none absolute inset-0" aria-hidden="true">
    <DishMapPinPhoto src={url} onError={clear} />
  </span> : <span ref={target} className={`flex items-center justify-center overflow-hidden bg-slate-100 dark:bg-slate-800 ${presentation.className}`}>
    {url ? <img src={url} alt="" className="h-full w-full object-cover" onError={clear} />
      : <ImageOff size={18} className="text-slate-500 dark:text-slate-400" aria-hidden="true" />}
  </span>;
}
