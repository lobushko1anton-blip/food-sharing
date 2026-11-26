export function DishPublicCode({ code, className = '' }: { code?: string; className?: string }) {
  if (!code) return null;
  return <span className={`page-subtitle block break-words text-xs ${className}`}>
    Код оголошення: <span className="font-mono font-semibold">{code}</span>
  </span>;
}
