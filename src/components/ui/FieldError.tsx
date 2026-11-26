export function FieldError({ id, message, className = 'mt-1.5 text-[#d42323] dark:text-[#ff9292]' }: {
  id: string;
  message?: string;
  className?: string;
}) {
  return message ? <p id={`${id}-error`} role="alert" className={`text-xs leading-normal ${className}`}>{message}</p> : null;
}
export const invalidFieldClass = '!border-2 !border-[#d42323] focus:!ring-red-500';
export const authFieldClass = (invalid: boolean): string =>
  `input-brand mt-2 font-normal ${invalid ? invalidFieldClass : ''}`;
