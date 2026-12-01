import { useEffect, useState } from "react";

type Settled = { value: unknown } | { error: Error };

const reads = new WeakMap<Promise<unknown>, Settled>();

/**
 * A loader's value, or once it settles, the promise a loader deferred so the
 * page paints before the read answers. While a promise is pending, the last
 * value stays shown; before any, null. A failed read throws to the route's
 * error component, as the loader would have.
 */
export function useSettled<T>(value: T | Promise<T>): T | null {
  const [latest, setLatest] = useState<{ value: T } | null>(
    value instanceof Promise ? null : { value },
  );
  const [, setFailures] = useState(0);
  if (!(value instanceof Promise) && latest?.value !== value)
    setLatest({ value });
  useEffect(() => {
    if (!(value instanceof Promise)) return;
    let current = true;
    const keep = (read: Settled) => {
      reads.set(value, read);
      if (!current) return;
      if ("value" in read) setLatest({ value: read.value as T });
      else setFailures((count) => count + 1);
    };
    value.then(
      (settled) => keep({ value: settled }),
      (error: unknown) =>
        keep({
          error: error instanceof Error ? error : new Error(String(error)),
        }),
    );
    return () => {
      current = false;
    };
  }, [value]);
  if (!(value instanceof Promise)) return value;
  const read = reads.get(value);
  if (read && "error" in read) throw read.error;
  if (read) return read.value as T;
  return latest?.value ?? null;
}
