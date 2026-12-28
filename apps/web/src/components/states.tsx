export function LoadingState({ label = "Loading…" }: { label?: string }) {
  return (
    <p role="status" className="py-8 text-center text-sm text-stone-500">
      {label}
    </p>
  );
}

export function ErrorState({ message }: { message: string }) {
  return (
    <p
      role="alert"
      className="rounded-lg border border-red-200 bg-red-50 dark:bg-red-950 px-4 py-3 text-sm text-red-800 dark:text-red-200"
    >
      {message}
    </p>
  );
}

export function EmptyState({ message }: { message: string }) {
  return (
    <div className="rounded-lg border border-dashed border-stone-300 bg-white dark:bg-stone-900 px-4 py-10 text-center text-sm text-stone-500">
      {message}
    </div>
  );
}

/** Pulsing placeholder rows while a list loads (aria-busy for assistive tech). */
export function SkeletonRows({ count = 3 }: { count?: number }) {
  return (
    <div aria-busy="true" className="space-y-2">
      {Array.from({ length: count }, (_, i) => (
        <div
          key={i}
          className="h-12 animate-pulse rounded-lg border border-stone-200 dark:border-stone-800 bg-stone-100 dark:border-stone-800 dark:bg-stone-900"
        />
      ))}
    </div>
  );
}

export function errorMessage(err: unknown): string {
  return err instanceof Error ? err.message : "Something went wrong";
}
