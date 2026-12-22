import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { LoadingScreen } from "../public/LoadingScreen";
import { Button } from "../ui/Button";
import { readSession, signedInUser, type Session } from "./session";

/** What a game's page tells RestoredPage about itself. */
export type ShownAccount = {
  /** Whose page is on screen: null when signed out, undefined while the page is empty or still finding out. */
  shown: () => string | null | undefined;
  /** Shows the page for whoever is signed in now. */
  changed: (session: Session) => void;
};

/**
 * What a hidden page isn't told. Keys: Escape would close its dialogs, or the cover (a browser lets a repeated Escape
 * past onCancel). Focus moving to the cover and back: a field that saves when left would save what is half typed. Tab
 * and Enter still work Retry, being the browser's own.
 */
const HELD_EVENTS = ["keydown", "focus", "focusin", "blur", "focusout"];

/**
 * Each game is its own document, so the browser's Back can show one again exactly as it was left, after the account
 * changed in the other. The page is hidden as it is left, so it comes back hidden, and stays so until the gateway says
 * who is signed in: the same collector gets it back as it was, anyone else gets their own through `changed`. A check
 * that fails offers Retry over the hidden page. Hidden means `data-withheld` on the root element (tailwind.css), which
 * keeps the page's state, scroll positions and open dialogs.
 */
export function RestoredPage({
  account,
}: {
  account: { readonly current: ShownAccount };
}) {
  const [state, setState] = useState<"checking" | "failed" | null>(null);
  const left = useRef<{ title: string; focus: Element | null } | null>(null);
  // Counts checks and departures: an answer that arrives after a later one says nothing.
  const turn = useRef(0);
  /** True from hiding the page until focus is back on it. */
  const held = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);

  function withhold() {
    turn.current++;
    held.current = true;
    left.current ??= { title: document.title, focus: document.activeElement };
    document.documentElement.dataset.withheld = "";
    document.title = "PrizeCheck";
    flushSync(() => setState("checking"));
  }
  function release(session: Session) {
    const page = left.current;
    left.current = null;
    const same = signedInUser(session) === account.current.shown();
    flushSync(() => {
      if (!same) account.current.changed(session);
      setState(null);
    });
    delete document.documentElement.dataset.withheld;
    if (same && page) {
      document.title = page.title;
      if (page.focus instanceof HTMLElement && page.focus.isConnected)
        page.focus.focus({ preventScroll: true });
    }
    held.current = false;
  }
  async function check() {
    const mine = ++turn.current;
    setState("checking");
    let session: Session | null = null;
    try {
      session = await readSession();
    } catch {
      /* Reported below. */
    }
    if (mine !== turn.current) return;
    // A gateway error is JSON too, and says nothing about who is signed in.
    if (typeof session?.signedIn === "boolean") release(session);
    else setState("failed");
  }

  useEffect(() => {
    const onPageHide = (event: PageTransitionEvent) => {
      if (event.persisted) withhold();
    };
    const onPageShow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      withhold();
      void check();
    };
    const onHidden = (event: Event) => {
      if (!held.current) return;
      event.stopImmediatePropagation();
      if (event instanceof KeyboardEvent && event.key === "Escape")
        event.preventDefault();
    };
    for (const type of HELD_EVENTS)
      window.addEventListener(type, onHidden, true);
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      for (const type of HELD_EVENTS)
        window.removeEventListener(type, onHidden, true);
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      turn.current++;
      delete document.documentElement.dataset.withheld;
    };
  }, []);

  // Modal, so it is over, and reachable past, a dialog left open on the page.
  const open = state !== null;
  const cover = () => {
    if (dialog.current && !dialog.current.open) dialog.current.showModal();
  };
  useLayoutEffect(() => {
    if (!open) return;
    cover();
    // Back within the page can open one of its dialogs, which would lie unseen over this one and take its clicks.
    const observer = new MutationObserver((records) => {
      const opened = records.some(
        ({ target }) =>
          target !== dialog.current &&
          target instanceof HTMLDialogElement &&
          target.open
      );
      if (!opened) return;
      dialog.current?.close();
      cover();
    });
    observer.observe(document, { subtree: true, attributeFilter: ["open"] });
    return () => observer.disconnect();
  }, [open]);

  if (!open) return null;
  return (
    <dialog
      ref={dialog}
      data-restored-page=""
      aria-label="PrizeCheck"
      onCancel={(event) => event.preventDefault()}
      onClose={cover}
      className="fixed inset-0 m-0 box-border h-dvh max-h-none w-full max-w-none border-0 bg-bg p-0"
    >
      <LoadingScreen
        message={
          state === "failed"
            ? "Service temporarily unavailable. Please retry."
            : ""
        }
        action={
          state === "failed" && (
            <Button onClick={() => void check()}>Retry</Button>
          )
        }
      />
    </dialog>
  );
}
