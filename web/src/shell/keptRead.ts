import { createContext, useContext, useEffect, useRef } from "react";

export const FirstReadContext = createContext<(() => void) | null>(null);

export function useFirstReadSettled(settled: boolean) {
  const report = useContext(FirstReadContext);
  useEffect(() => {
    if (settled) report?.();
  }, [settled, report]);
}

/** null skips the read; false retries the initial failure normally; true refreshes quietly. */
export function activationRead(
  everShown: boolean,
  failed: boolean,
  skip: boolean
): boolean | null {
  if (skip || (!everShown && !failed)) return null;
  return everShown;
}

/** Mount reads belong to the instance. Activation never cancels a read already in flight. */
export function useReadOnShow(
  active: boolean,
  failed: boolean,
  read: (quiet: boolean) => void,
  skip = false
) {
  const everShown = useRef(false);
  const callback = useRef(read);
  callback.current = read;
  // Only activation starts a read; data arriving or failing while shown must not start another one.
  useEffect(() => {
    if (!active) return;
    const returning = everShown.current;
    everShown.current = true;
    const quiet = activationRead(returning, failed, skip);
    if (quiet !== null) callback.current(quiet);
  }, [active]);
}

/** Reads each time the page goes from hidden to shown, the first time included, for a list that other pages change: what
 * the hidden mount read may be out of date by then. A page mounted shown has only its mount read. */
export function useReadOnEveryShow(active: boolean, read: () => void) {
  const shown = useRef(active);
  const callback = useRef(read);
  callback.current = read;
  useEffect(() => {
    if (active && !shown.current) callback.current();
    shown.current = active;
  }, [active]);
}
