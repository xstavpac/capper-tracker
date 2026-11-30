// A client read that failed, said in one compact frosted pill with a Retry that asks again.
export function LoadError({ message, onRetry }: { message: string; onRetry: () => void }) {
  return (
    <div
      role="alert"
      className="mx-auto flex w-fit items-center gap-2 rounded-full border border-white/90 bg-white/75 px-3 py-1 text-xs font-medium text-muted-foreground shadow-sm backdrop-blur-sm dark:border-border dark:bg-card/80"
    >
      <span>{message}</span>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          onRetry();
        }}
        className="font-semibold text-foreground underline underline-offset-2"
      >
        Retry
      </button>
    </div>
  );
}
