import { useEffect, useRef, useState } from "react";

export const DECK_CHANGED = "Deck changed; export again";
export const WANT_LIST_CHANGED = "The Want List changed; export again";
export const EXPORT_FAILED = "The export could not be prepared. Try again.";

/**
 * One prepared export and the page state it belongs to. Quantities from another state are never shown: an export stops
 * showing once the page moves on from the state it was prepared for, and an answer for another state than the page's
 * asks the page to read again (`onStale`).
 */
export function usePreparedExport<View>({
  load,
  matches,
  changed,
  onStale,
  autoPrepare = false,
}: {
  load: (signal: AbortSignal) => Promise<View>;
  /** Whether an export belongs to what the page shows now. */
  matches: (view: View) => boolean;
  /** What the panel says in place of an export for another state. */
  changed: string;
  onStale?: () => void;
  /** Prepare once as the panel mounts, for a dialog opened to export. */
  autoPrepare?: boolean;
}) {
  const [view, setView] = useState<View | null>(null);
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const attempt = useRef<AbortController>(null);
  const latest = useRef({ matches, onStale });
  latest.current = { matches, onStale };

  useEffect(() => {
    if (view && !matches(view)) {
      setView(null);
      setNotice(changed);
    }
  });

  async function prepare() {
    attempt.current?.abort();
    const { signal } = (attempt.current = new AbortController());
    setBusy(true);
    setNotice("");
    setView(null);
    try {
      const result = await load(signal);
      if (signal.aborted) return;
      if (latest.current.matches(result)) setView(result);
      else {
        setNotice(changed);
        latest.current.onStale?.();
      }
    } catch {
      if (!signal.aborted) setNotice(EXPORT_FAILED);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  }

  useEffect(() => {
    if (autoPrepare) void prepare();
    return () => attempt.current?.abort();
  }, []);

  return { view, notice, busy, prepare: () => void prepare() };
}
