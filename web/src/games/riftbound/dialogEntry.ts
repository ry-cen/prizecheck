import type { LayerRouter } from "../../ui/historyLayers";

type Open = {
  token: string;
  onGone: (owner: string | null, jumped?: boolean) => void;
  onDemoted: () => void;
  /** The address the page took while the dialog was open, for the entry underneath. */
  hash?: string;
};
/** A dialog's entry on its way out by a Back of the app's own. */
type Leaving = {
  /** The token of the entry that is going. */
  token: unknown;
  /** Whether that Back was asked for; until then a page or another dialog can take the entry over. */
  sent: boolean;
  timer: ReturnType<typeof setTimeout>;
  hash?: string;
  /** What waits for the entry underneath: a page to go to, or a dialog's own entry. */
  page?: () => void;
  dialog?: Open;
};
/** A Back that has not landed by now never will. */
const LANDS_MS = 1_500;

const stateNow = (): Record<string, unknown> =>
  history.state && typeof history.state === "object" ? history.state : {};

/**
 * Riftbound's side of "a dialog owns one history entry" (`ui/historyLayers`): Back closes the dialog and leaves the page
 * where it was. The dialog's entry has the id of the entry it covers and its own token in `layer`, so the page never
 * takes it for another place. One dialog at a time has an entry; a card popup keeps its own, routed one.
 *
 * @param entryShown the id of the entry the page shows.
 */
export function dialogEntry(game: string, entryShown: () => string) {
  let open: Open | null = null;
  let leaving: Leaving | null = null;

  /** Whether the browser is on a dialog's entry, open or not. */
  const covered = () => {
    const state = stateNow();
    return state.game === game && typeof state.layer === "string";
  };
  const cover = (dialog: Open, how: "pushState" | "replaceState") => {
    open = dialog;
    history[how]({ game, entry: entryShown(), layer: dialog.token }, "");
  };
  const stop = () => {
    if (leaving) clearTimeout(leaving.timer);
    const left = leaving;
    leaving = null;
    return left;
  };
  const send = (going: Leaving) => {
    clearTimeout(going.timer);
    going.sent = true;
    going.timer = setTimeout(() => {
      if (leaving !== going) return;
      stop();
      going.dialog?.onDemoted();
      going.page?.();
    }, LANDS_MS);
    history.back();
  };
  /** Takes the entry away, a moment later: the press that closed the dialog may also open a page. */
  const leave = (hash?: string) => {
    stop();
    const going: Leaving = {
      token: stateNow().layer,
      sent: false,
      hash,
      timer: setTimeout(() => send(going), 0),
    };
    leaving = going;
    open = null;
    return going;
  };

  const router: LayerRouter = {
    address: () => location.pathname + location.search + location.hash,
    entry: entryShown,
    layered: covered,
    open: (onGone, onDemoted) => {
      const { game: at, detail } = stateNow();
      if (open || at !== game || detail === true) return null;
      const dialog: Open = { token: crypto.randomUUID(), onGone, onDemoted };
      if (!leaving) cover(dialog, "pushState");
      else if (leaving.page || leaving.dialog) return null;
      else if (leaving.sent) leaving.dialog = dialog;
      else {
        dialog.hash = stop()?.hash;
        cover(dialog, "replaceState");
      }
      return dialog.token;
    },
    close: (token) => {
      if (leaving?.dialog?.token === token) leaving.dialog = undefined;
      else if (open?.token === token) leave(open.hash);
    },
    demote: () => {
      const dialog = leaving?.dialog ?? open;
      if (leaving) leaving.dialog = undefined;
      else if (open) leave(open.hash);
      dialog?.onDemoted();
    },
  };

  return {
    router,
    covered,
    /** Before a page is pushed. True: `page` runs once the dialog's entry is gone. False: push now, over the dialog's
     * entry if `covered`. A card popup (`detail`) leaves the dialog open under it. */
    wait(page: () => void, detail: boolean): boolean {
      if (!covered()) return false;
      const dialog = open ?? leaving?.dialog;
      const going = leaving ?? leave(open?.hash);
      going.dialog = undefined;
      if (detail) dialog?.onDemoted();
      else dialog?.onGone(entryShown(), true);
      if (!going.sent && going.hash === undefined) {
        stop();
        return false;
      }
      going.page = page;
      if (!going.sent) send(going);
      return true;
    },
    /** The page's address changed under the dialog; the entry underneath takes it when it shows again. */
    readdress(hash: string) {
      const covering = open ?? leaving;
      if (covering) covering.hash = hash;
    },
    /** The page has just loaded. A dialog doesn't outlive a reload, so its entry goes and its address stays. */
    start() {
      if (covered()) send(leave(location.hash));
    },
    /** The browser moved. True: only a dialog's entry came or went, so the page stays. */
    moved(): boolean {
      const { layer, entry } = stateNow();
      if (covered() && layer === (open ?? leaving)?.token) return true;
      const dialog = open;
      const left = stop();
      open = null;
      // Back on the entry the dialog covered: the page under it never changed.
      const under = !covered() && entry === entryShown();
      const hash = dialog?.hash ?? left?.hash;
      if (under && hash !== undefined)
        history.replaceState(history.state, "", hash);
      dialog?.onGone(entryShown(), !under);
      if (left?.dialog && under) cover(left.dialog, "pushState");
      else left?.dialog?.onDemoted();
      if (under) left?.page?.();
      // A closed dialog's entry, reached by Back or Forward, is not a place.
      if (covered() && !open) send(leave());
      return covered() || ((!!dialog || !!left) && under);
    },
    /** The page is gone; an entry still here goes the next time it shows. */
    stop,
  };
}
