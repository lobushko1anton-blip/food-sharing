export function DishReadError({ message, retry }: { message: string; retry: () => void }) {
  return <div className="panel flex flex-wrap items-center gap-x-4 gap-y-2 text-sm">
    <p role="alert">{message}</p>
    <button type="button" className="font-semibold text-brand-700 underline dark:text-brand-400" onClick={retry}>
      Спробувати ще раз
    </button>
  </div>;
}
