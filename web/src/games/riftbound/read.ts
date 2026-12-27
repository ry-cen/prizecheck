import { useEffect, useState } from "react";
export type ReadState<T> = {
  key: string;
  value?: T;
  failed?: boolean;
  error?: unknown;
};
/** The inputs of one read: an answer is current only for the read that produced it. */
type Request = { load: unknown; attempt: number; shown: number };
/** Keyed render + cleanup guard: even a reader ignoring abort cannot publish a superseded response. No shared cache.
 * An answer for the same key stays on screen while it is read again (`refreshing`), as it is whenever the view is shown
 * again or its reader changes. A failure doesn't: the read that follows it starts as if there had been none. */
export function useRead<T>(
  key: string,
  load: (signal: AbortSignal) => Promise<T>,
  active = true
) {
  const [state, setState] = useState<ReadState<T> & { from?: Request }>({
    key: "",
  });
  const [attempt, retry] = useState(0);
  // Each time the view is shown again it reads again. Counted while rendering, so no frame passes the earlier answer
  // off as current.
  const [shown, setShown] = useState(0);
  const [wasActive, setWasActive] = useState(active);
  if (active !== wasActive) {
    setWasActive(active);
    if (active) setShown((n) => n + 1);
  }
  useEffect(() => {
    if (!active) return;
    let current = true;
    const controller = new AbortController();
    const from = { load, attempt, shown };
    setState((previous) =>
      previous.key === key && previous.value !== undefined ? previous : { key }
    );
    load(controller.signal).then(
      (value) => {
        if (current) setState({ key, value, from });
      },
      (error) => {
        if (current) setState({ key, failed: true, error, from });
      }
    );
    return () => {
      current = false;
      controller.abort();
    };
  }, [key, active, attempt, load, shown]);
  const stale =
    state.from?.load !== load ||
    state.from.attempt !== attempt ||
    state.from.shown !== shown;
  const { from: _, ...read }: ReadState<T> & { from?: Request } =
    state.key === key && !(state.failed && stale) ? state : { key };
  return {
    ...read,
    /** The answer shown came from an earlier read; a newer one is under way, or starts when the view is shown. */
    refreshing: read.value !== undefined && stale,
    retry: () => retry((n) => n + 1),
    /** Puts what the collector has changed since into the answer kept for `key`, or forgets it (undefined), so the view
     * doesn't show it out of date while it is read again. It is no newer read: `refreshing` stays as it was. */
    amend: (amended: string, change: (value: T) => T | undefined) =>
      setState((previous) => {
        if (previous.key !== amended || previous.value === undefined)
          return previous;
        const value = change(previous.value);
        return value === undefined ? { key: amended } : { ...previous, value };
      }),
  };
}
