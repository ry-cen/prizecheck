import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { restorePageScroll } from "../../shell/restorePageScroll";
import { installLayerRouter } from "../../ui/historyLayers";
import type { LibraryFilters } from "./catalog";
import { dialogEntry } from "./dialogEntry";

/** What the collector leaves at a history entry, for Back and Forward. */
type Memory = {
  scroll?: number;
  /** A deck builder's Library, whose filters are not in the address. */
  library?: LibraryFilters;
};
/** Entries remembered, so a long visit doesn't grow without end. */
const REMEMBERED = 128;

const stateNow = (): Record<string, unknown> =>
  history.state && typeof history.state === "object" ? history.state : {};

/**
 * Riftbound's place in the browser's history. Every entry has an id in its state and, for this visit, what was left at
 * it: Back and Forward put the page where it was, while its cards load, and a new page starts at the top. A reload finds
 * its own position in the entry's state. An open dialog can have an entry of its own (`dialogEntry`), which is part of
 * the entry it covers.
 *
 * `page` holds everything whose height the position depends on.
 */
export function useHistoryEntries(
  game: string,
  page: RefObject<HTMLElement | null>
) {
  const memories = useRef(new Map<string, Memory>()).current;
  const entry = useRef("");
  const [dialogs] = useState(() => dialogEntry(game, () => entry.current));
  // Where to put the page once what it now shows has rendered: a new object each time.
  const [place, setPlace] = useState(() => {
    const { scroll } = stateNow();
    return { scroll: typeof scroll === "number" && scroll > 0 ? scroll : 0 };
  });

  const keep = useCallback((left: Memory) => {
    const memory = { ...memories.get(entry.current), ...left };
    memories.delete(entry.current);
    memories.set(entry.current, memory);
    if (memories.size > REMEMBERED)
      memories.delete(memories.keys().next().value!);
  }, []);
  /** Takes the entry now in the browser as the one shown, and says whether it is another one. An entry reached without
   * `push` (a first load, a native link, Back to it) gets its id here; another game's state is never replaced. */
  const arrive = useCallback(() => {
    const { scroll, ...state } = stateNow();
    const ours = !("game" in state) || state.game === game;
    const id =
      ours && typeof state.entry === "string"
        ? state.entry
        : crypto.randomUUID();
    if (ours && (!state.game || state.entry !== id || scroll !== undefined))
      history.replaceState({ game, ...state, entry: id }, "");
    if (entry.current === id) return false;
    if (entry.current) keep({ scroll: window.scrollY });
    entry.current = id;
    return true;
  }, [game, keep]);
  const push = useCallback(
    (hash: string, detail: boolean) => {
      keep({ scroll: window.scrollY });
      entry.current = crypto.randomUUID();
      // A page opened from a dialog takes the dialog's entry, so Back goes to the page under it.
      history[dialogs.covered() ? "replaceState" : "pushState"](
        { game, entry: entry.current, ...(detail && { detail }) },
        "",
        hash
      );
    },
    [game, keep]
  );
  const replace = useCallback(
    (hash: string, detail: boolean) => {
      if (dialogs.covered()) {
        history.replaceState(history.state, "", hash);
        dialogs.readdress(hash);
        return;
      }
      history.replaceState(
        { game, entry: entry.current, ...(detail && { detail }) },
        "",
        hash
      );
    },
    [game]
  );
  useEffect(() => {
    const uninstall = installLayerRouter(dialogs.router);
    return () => {
      uninstall();
      dialogs.stop();
    };
  }, []);

  useLayoutEffect(() => {
    if (place.scroll) return restorePageScroll(page.current, place.scroll);
    if (window.scrollY) window.scrollTo(0, 0);
  }, [place]);
  useEffect(() => {
    const { scrollRestoration } = history;
    history.scrollRestoration = "manual";
    const leave = () => {
      const state = stateNow();
      if (state.game === game)
        history.replaceState({ ...state, scroll: window.scrollY }, "");
    };
    // Chrome drops a state written in pagehide when it reloads; Safari on iPhone fires no beforeunload.
    window.addEventListener("beforeunload", leave);
    window.addEventListener("pagehide", leave);
    return () => {
      history.scrollRestoration = scrollRestoration;
      window.removeEventListener("beforeunload", leave);
      window.removeEventListener("pagehide", leave);
    };
  }, [game]);

  return {
    arrive,
    push,
    replace,
    keep,
    /** For a page about to be pushed: true when it must wait for a dialog's entry to go, and runs then. */
    wait: dialogs.wait,
    /** The browser moved: true when only a dialog's entry came or went, so the page shown stays. */
    moved: dialogs.moved,
    start: dialogs.start,
    /** What was left at the entry shown. */
    left: () => memories.get(entry.current),
    /** Puts the page `scroll` down once the view chosen with it has rendered. */
    goTo: useCallback((scroll = 0) => setPlace({ scroll }), []),
  };
}
