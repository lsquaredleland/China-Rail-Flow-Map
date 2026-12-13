/* One lazily fetched pack file (React-free). It is fetched at most once at a
   time, kept once it lands, and merged into its context (the atlas) once both
   exist; a file that beats its context waits until apply() is called again.
   A failed fetch clears the in-flight mark, so the next ensure() retries; a
   failed check drops the file, so the next ensure() fetches it again. */
export interface ResourceSpec<T, C> {
  /** Fetch, parse and guard the file; a rejection is a failed load. */
  fetch: () => Promise<T>;
  /** What the file merges into; null until it exists. */
  context: () => C | null;
  /** Check the file against its context; a throw drops the file (onCheckFail). */
  check?: (d: T, c: C) => void;
  /** Merge the (checked) file. Runs on every apply, so it must be idempotent. */
  onApply: (d: T, c: C) => void;
  /** A fetch is starting. */
  onStart?: () => void;
  /** The file landed, before it is applied. */
  onLoaded?: () => void;
  /** The fetch, its guard or the merge that follows it threw. */
  onError: (err: Error) => void;
  onCheckFail?: (err: Error) => void;
}

export interface Resource<T> {
  /** Merge the file if it is here, else fetch it unless a fetch is in flight. */
  ensure: () => void;
  /** Merge the file if both it and its context are here. */
  apply: () => void;
  /** Hand in a file fetched elsewhere (it is applied by the next apply()). */
  set: (d: T) => void;
  has: () => boolean;
}

export function createResource<T, C>(s: ResourceSpec<T, C>): Resource<T> {
  let value: T | null = null;
  let inFlight = false;
  const apply = () => {
    const c = s.context();
    if (value === null || c === null) return;
    if (s.check) {
      try {
        s.check(value, c);
      } catch (err) {
        value = null;
        s.onCheckFail?.(err instanceof Error ? err : new Error(String(err)));
        return;
      }
    }
    s.onApply(value, c);
  };
  return {
    ensure: () => {
      if (value !== null) {
        apply();
        return;
      }
      if (inFlight) return;
      inFlight = true;
      s.onStart?.();
      s.fetch()
        .then((d) => {
          value = d;
          inFlight = false;
          s.onLoaded?.();
          apply();
        })
        .catch((err: Error) => {
          inFlight = false;
          s.onError(err);
        });
    },
    apply,
    set: (d) => {
      value = d;
    },
    has: () => value !== null,
  };
}
