import type { CSSProperties, ReactNode } from 'react';
import type { Dish } from '../../types/dish';

type Props = {
  dish?: Dish;
  count: number;
  active: boolean;
  style: CSSProperties;
  onClick: () => void;
  photo?: ReactNode;
};

export function DishMapPinPhoto({ src, onError }: { src?: string | null; onError?: () => void }) {
  return src ? <span className="absolute top-[8px] left-1/2 -translate-x-1/2 size-[32px] overflow-hidden rounded-full border-[2px] border-white bg-white">
    <img src={src} alt="" loading="lazy" draggable={false} className="w-full h-full object-cover" onError={onError} />
  </span> : <span className="absolute top-[10px] left-1/2 -translate-x-1/2 size-[28px] grid place-items-center rounded-full bg-white text-brand-700 text-xl font-bold">•</span>;
}

/** The bottom of the SVG (x=25, y=58) is the geographic anchor. */
export function DishMapPin({ dish, count, active, style, onClick, photo }: Props) {
  const isCluster = count > 1;
  return <button
    type="button"
    onClick={onClick}
    aria-label={isCluster ? `Група: ${count} оголошень. Відкрити список страв` : `Показати страву «${dish?.title}» на мапі`}
    aria-pressed={active}
    title={isCluster ? `${count} оголошень поряд` : dish?.title}
    className={`pointer-events-auto absolute -translate-x-1/2 -translate-y-full isolate h-[60px] w-[50px] outline-none ${active ? 'z-[24]' : 'z-[12]'} focus-visible:z-[25]`}
    style={style}
  >
    <span className={`absolute bottom-0 left-0 block h-[60px] w-[50px] origin-bottom transition-transform duration-150 ${active ? 'scale-[1.18]' : 'hover:scale-110'}`}>
      <svg width="50" height="60" viewBox="0 0 50 60" fill="none" aria-hidden="true" className="absolute inset-0 drop-shadow-[0_3px_4px_rgba(0,0,0,0.4)]">
        <path
          d="M25 2.8C12.1 2.8 2.5 12.4 2.5 25.3c0 14.5 13.9 26.9 22.5 31.2 8.6-4.3 22.5-16.7 22.5-31.2C47.5 12.4 37.9 2.8 25 2.8Z"
          fill={active ? '#25B359' : '#166534'}
          stroke={active ? '#ECFDF3' : '#FFFFFF'}
          strokeWidth={active ? '3.4' : '2.8'}
          strokeLinejoin="round"
        />
      </svg>
      {isCluster ? <span className="absolute top-[9px] left-1/2 -translate-x-1/2 flex items-center justify-center size-[31px] rounded-full bg-white text-brand-700 border-2 border-brand-200 text-sm font-extrabold shadow-sm">{count > 99 ? '99+' : count}</span>
        : photo ?? <DishMapPinPhoto src={dish?.imageUrl} />}
      {active && <span className="absolute top-[-5px] right-[-5px] size-[14px] rounded-full border-[3px] border-white bg-brand-400 shadow" aria-hidden="true" />}
    </span>
  </button>;
}
