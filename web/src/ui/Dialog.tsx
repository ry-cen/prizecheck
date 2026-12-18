import React, {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { X } from "lucide-react";
import { noteModalOpener } from "./modalOpener";
import { focusableIn } from "./focusable";
import { Icon } from "./Icon";
import { ScrollArea } from "./ScrollArea";
import {
  closeLayer,
  demoteLayer,
  layerEntry,
  openLayer,
} from "./historyLayers";
import { focusPageFallback } from "../shell/restorePageFocus";

type Props = {
  /** Shown as a modal while true. The parent owns this state and sets it false in onClose. */
  open: boolean;
  /** Escape, the close button, a press on the scrim, or the browser closing the dialog. */
  onClose: () => void;
  /** The visible heading; it is also the dialog's accessible name. */
  title: string;
  /** The close button's accessible name, for example "Close locations". */
  closeLabel?: string;
  /** "left": a full-height drawer along the left edge at every width (a page's side content); "right": the
   * same along the right edge (a page's header panel, such as Collection's Filters & display). Without it
   * the dialog is centred on desktop and a bottom sheet on a phone (760 px or narrower). With "right", `size="wide"`
   * makes the drawer 480 px wide and fill the screen on a phone (the deck builder's Complete deck). */
  side?: "left" | "right";
  /** "wide": a centred panel up to 760 px wide on desktop that fills the screen on a phone, for a dialog
   * that holds a long list (Manage locations). "card": the same centred panel on desktop, but a bottom sheet
   * on a phone, as a plain Dialog is (CardPopup, #174). "card-steps": "card", but the phone sheet keeps its full
   * height whatever it holds, so header controls pressed again and again (CardPopup's ‹ ›) never move while the
   * content beneath them loads or changes length. "steady": a plain Dialog whose controls must not move while something beneath them loads (a Deck's
   * card sheet, #917). On desktop its top edge is fixed (where a 640 px dialog would start centred) and it grows
   * downward with its content up to 640 px; on a phone it is a fixed 85% bottom sheet.
   * Ignored with `side`, except "wide" with "right". */
  size?: "wide" | "card" | "card-steps" | "steady";
  /** Controls drawn in the header just before the close button, such as CardPopup's "‹ N / M ›" (#174). */
  headerActions?: ReactNode;
  /** The scrolling content box, for a dialog that scrolls it itself (a drag that scrolls near its edges). */
  bodyRef?: React.Ref<HTMLDivElement>;
  /** Layout classes for the content box (scroll padding). Never colours or sizes. */
  bodyClassName?: string;
  /** Where focus goes when it closes. Preferred over whatever had focus when it opened, because Safari
   * doesn't focus a button on click or tap, so the opener isn't always document.activeElement. */
  returnFocus?: React.RefObject<HTMLElement | null>;
  /** This dialog owns a history entry while open (a layer overlay, docs above). Leave false for a dialog whose
   * own address owns its entry (a routed overlay) and for a leave guard's question. */
  history?: boolean;
  children: ReactNode;
};

// The browser's own dialog styles (border, padding, margin, maximum sizes, colours), which Preflight only partly
// resets, are all set here. Each property is set once per width, so no two classes compete.
const FRAME =
  "flex-col overflow-hidden bg-surface p-0 text-text backdrop:bg-scrim open:flex";
// There is no --space-16 token: a max-height that names it is invalid and drops out, so the centred panel grew past the
// screen and its frame clipped the body instead of letting it scroll (#365). Name only tokens tokens.css defines.
// A phone bottom sheet hangs from the bottom of 100dvh by its own height rather than sitting at bottom:0. Firefox on
// iPhone drew a bottom:0 sheet out of sight (only the scrim showed) while drawers measured from the top with dvh
// showed (#364), so the sheet takes the same top-down measure as the drawers.
const PLAIN_SIZE = "max-h-[calc(100dvh-var(--space-8)-var(--space-8))]";
const PLAIN_REST =
  "w-dialog max-w-[calc(100vw-var(--space-8))] rounded-dialog border border-border-strong phone:inset-x-0 phone:top-[100dvh] phone:bottom-auto phone:m-0 phone:-translate-y-full phone:max-h-[85dvh] phone:w-full phone:max-w-none phone:rounded-b-none phone:border-x-0 phone:border-b-0";
const PLAIN = `inset-0 m-auto ${PLAIN_SIZE} ${PLAIN_REST}`;
const CENTRED = `${PLAIN} h-fit`;
// CENTRED with its top edge pinned on desktop, where a 640 px dialog centred in the window would start (at least
// --space-8 from the top on a short window). It grows downward with its content up to 640 px, then scrolls, so
// content that arrives beneath the controls never moves them. A phone keeps one 85dvh bottom sheet, which hangs
// from the bottom and would move its controls if it were sized to its content.
const STEADY = `inset-x-0 top-[max(var(--space-8),calc((100dvh-640px)/2))] bottom-auto m-auto h-fit max-h-[min(640px,calc(100dvh-var(--space-8)-var(--space-8)))] ${PLAIN_REST} phone:h-[85dvh]`;
const LEFT =
  "inset-y-0 left-0 right-auto m-0 h-dvh max-h-none w-drawer max-w-none rounded-none border-y-0 border-l-0 border-r border-border-strong";
const RIGHT =
  "inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-drawer max-w-none rounded-none border-y-0 border-r-0 border-l border-border-strong";
const RIGHT_WIDE =
  "inset-y-0 right-0 left-auto m-0 h-dvh max-h-none w-dialog max-w-[100vw] rounded-none border-y-0 border-r-0 border-l border-border-strong phone:w-full phone:border-l-0";
const WIDE =
  "inset-0 m-auto h-fit max-h-[min(860px,calc(100dvh-var(--space-8)-var(--space-8)))] w-[min(760px,calc(100vw-var(--space-6)-var(--space-6)))] max-w-none rounded-dialog border border-border-strong phone:h-dvh phone:max-h-none phone:w-full phone:rounded-none phone:border-0";
// WIDE on desktop, CENTRED's bottom sheet on a phone, a little taller so a card's details fit.
const CARD =
  "inset-0 m-auto h-fit max-h-[min(860px,calc(100dvh-var(--space-8)-var(--space-8)))] w-[min(760px,calc(100vw-var(--space-6)-var(--space-6)))] max-w-none rounded-dialog border border-border-strong phone:inset-x-0 phone:top-[100dvh] phone:bottom-auto phone:m-0 phone:-translate-y-full phone:max-h-[92dvh] phone:w-full phone:rounded-b-none phone:border-x-0 phone:border-b-0";
// CARD whose phone sheet is always its tallest: a sheet hangs from the bottom, so one sized to its content moves its
// header each time the content changes length, and a step's tap could land after › had jumped away.
const CARD_STEPS = `${CARD} phone:h-[92dvh]`;

// Modal siblings can close in either order (Back or a breakpoint can remove the lower sheet).
// Capture the original overflow once, and restore it only after the last modal releases its lock.
const scrollLocks = new Map<HTMLElement, { count: number; overflow: string }>();
function lockScroll(body: HTMLElement) {
  let lock = scrollLocks.get(body);
  if (!lock) {
    lock = { count: 0, overflow: body.style.overflow };
    scrollLocks.set(body, lock);
  }
  lock.count += 1;
  body.style.overflow = "hidden";
  return () => {
    if (--lock.count === 0) {
      body.style.overflow = lock.overflow;
      scrollLocks.delete(body);
    }
  };
}

/**
 * The kit's one dialog, on the native <dialog> element (ADR 0012). It opens with showModal(), so the
 * rest of the page is inert and the scrim is the ::backdrop. It moves focus to its first control, or to
 * the element marked data-autofocus (React's autoFocus writes no attribute, and its own focus call runs
 * before the dialog is shown, so it can't be used here), keeps Tab inside, closes on Escape, the close
 * button and a press on the scrim, and returns focus to the element that had it when it opened. It has
 * no entry animation.
 *
 * With `history` the dialog is a layer overlay: it owns one browser history entry at the page's address while it
 * is open. Back closes it exactly as Escape does and leaves the page where it was; closing it any other way removes
 * the entry again, so the next Back leaves the page. Forward never reopens it, and it is not URL-addressable
 * (a reload shows the page without it). A dialog whose open state comes from the address (a routed sheet) leaves
 * `history` off, because its own entry already does this.
 */
export function Dialog({
  open,
  onClose,
  title,
  closeLabel = "Close",
  side,
  size,
  headerActions,
  returnFocus,
  bodyRef,
  bodyClassName,
  history = false,
  children,
}: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const pressedScrim = useRef(false);
  const openRef = useRef(open);
  openRef.current = open;
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const layer = useRef<string | null>(null);
  // Set while Back is closing this dialog, so closing it does not pop the entry Back already left.
  const gone = useRef(false);
  // The scroll lock this dialog holds while shown, released exactly once (by detaching or by closing).
  const unlock = useRef<(() => void) | null>(null);
  const restoreFocus = useRef<(byBack: boolean) => void>(() => {});
  // A dialog whose owner refuses to close it after its entry went with a page that is gone (a command still
  // running): hidden, not trapping focus or scrolling, and asked to close after every render until the owner does.
  const [detached, setDetached] = useState(false);
  const detachRef = useRef(() => {});
  detachRef.current = () => {
    const dialog = ref.current;
    if (!dialog) return;
    if (dialog.open) dialog.close();
    unlock.current?.();
    unlock.current = null;
    restoreFocus.current(true);
    setDetached(true);
  };
  const handleGone = useRef((owner: string | null, jumped?: boolean) => {
    gone.current = true;
    layer.current = null;
    onCloseRef.current();
    // The owner may refuse (a Move that is running). Back then goes on to leave the page, as it did before dialogs
    // had entries, and the dialog stays until its command settles. When the page is no longer where the dialog sat
    // (a second Back, a link, a guard), it is detached instead.
    setTimeout(() => {
      gone.current = false;
      if (!openRef.current || !ref.current?.open) return;
      // Only a Back that landed on the entry under the layer goes on; a jump off the page restored a plain entry.
      if (!jumped && owner !== null && layerEntry() === owner)
        window.history.back();
      else detachRef.current();
    }, 0);
  }).current;
  // Another modal opened over this one: its entry was taken away on purpose, and it goes on as a plain dialog.
  const handleDemoted = useRef(() => {
    layer.current = null;
  }).current;
  const requestEntry = useRef(() => openLayer(handleGone, handleDemoted));
  useEffect(() => {
    if (detached && open) onCloseRef.current();
  });
  useEffect(() => {
    if (!open && detached) setDetached(false);
  }, [open, detached]);

  useLayoutEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    const returnTo =
      returnFocus?.current ??
      (document.activeElement instanceof HTMLElement &&
      document.activeElement !== document.body
        ? document.activeElement
        : null);
    if (returnTo) noteModalOpener(dialog, returnTo);
    // Before showModal() and the first focus(): the router records the opener for this page's entry here. Only a
    // single dialog takes an entry: with another modal already open, a live layer gives its entry up and both go on
    // as plain dialogs.
    if (document.querySelector("dialog[open]")) demoteLayer();
    else if (history && layer.current === null)
      layer.current = requestEntry.current();
    if (!dialog.open) dialog.showModal();
    const first =
      dialog.querySelector<HTMLElement>("[autofocus], [data-autofocus]") ??
      focusableIn(dialog)[0] ??
      dialog;
    first.focus();
    // The page behind a modal doesn't scroll.
    unlock.current = lockScroll(dialog.ownerDocument.body);
    restoreFocus.current = (byBack) => {
      if (returnTo?.isConnected && returnTo.getClientRects().length)
        returnTo.focus({ preventScroll: true });
      else if (!byBack) {
        // Nothing to return to (a deep-linked sheet): the page's heading, never the body. A moment later, so a
        // page that gives focus back itself (a control redrawn after a read) goes first.
        setTimeout(() => {
          const active = document.activeElement;
          // A closed dialog's last focus can still read as the active element until the browser's next frame.
          if (!active || active === document.body || dialog.contains(active))
            focusPageFallback();
        }, 0);
      }
    };
    return () => {
      unlock.current?.();
      unlock.current = null;
      if (dialog.open) dialog.close();
      const byBack = gone.current;
      gone.current = false;
      if (layer.current !== null) {
        closeLayer(layer.current);
        layer.current = null;
      }
      restoreFocus.current(byBack);
    };
  }, [open]);

  function onKeyDown(event: React.KeyboardEvent<HTMLDialogElement>) {
    if (event.key === "Escape") {
      // A control inside that takes Escape itself (a drag in progress, a confirmation inside the dialog)
      // calls preventDefault first; the dialog then stays open (#166).
      if (event.defaultPrevented) return;
      // Handled here so the browser's own cancel never runs, and so document-level Escape handlers
      // (Collection's selection) see it as taken.
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key !== "Tab") return;
    const items = focusableIn(event.currentTarget);
    if (!items.length) {
      event.preventDefault();
      return;
    }
    const first = items[0];
    const last = items[items.length - 1];
    const active = document.activeElement;
    const inside = event.currentTarget.contains(active);
    if (event.shiftKey && (active === first || !inside)) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && (active === last || !inside)) {
      event.preventDefault();
      first.focus();
    }
  }

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      className={`${FRAME} ${side === "left" ? LEFT : side === "right" ? (size === "wide" ? RIGHT_WIDE : RIGHT) : size === "wide" ? WIDE : size === "card" ? CARD : size === "card-steps" ? CARD_STEPS : size === "steady" ? STEADY : CENTRED}`}
      style={detached ? { display: "none" } : undefined}
      onKeyDown={onKeyDown}
      onCancel={(event) => {
        // React passes a nested dialog's cancel and close events up to this one (a card popup over Collection's Add
        // cards, #175): only this dialog's own events close it.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
      onClose={(event) => {
        // A nested dialog's close (the card popup's, inside Add cards) is not this one's.
        if (event.target !== event.currentTarget) return;
        // The browser can close a modal itself (a repeated Escape); keep the parent's state in step.
        // A queued `close` from an earlier close can arrive after a quick reopen: the dialog is open
        // again then, and that stale event must not shut it.
        if (openRef.current && !event.currentTarget.open) onClose();
      }}
      onPointerDown={(event) => {
        pressedScrim.current = event.target === event.currentTarget;
      }}
      onClick={(event) => {
        // A press on the ::backdrop targets the <dialog> itself; the content fills the rest of it.
        if (pressedScrim.current && event.target === event.currentTarget)
          onClose();
        pressedScrim.current = false;
      }}
    >
      <div className="flex min-h-0 flex-1 flex-col">
        {/* A stepping card's controls keep to the top of a phone header, so a name that wraps grows it downward and
            leaves ‹ › where they were; the title keeps the controls' height, so one line still sits level with them. */}
        <div
          className={`flex items-center justify-between gap-2 border-b border-border py-2 pl-4 pr-2 ${size === "card-steps" ? "phone:items-start" : ""}`}
        >
          <h2
            id={titleId}
            className={`m-0 text-heading font-semibold ${size === "card-steps" ? "phone:flex phone:min-h-tap phone:items-center" : ""}`}
          >
            {title}
          </h2>
          <div className="flex shrink-0 items-center gap-1">
            {headerActions}
            <button
              type="button"
              aria-label={closeLabel}
              // A card popup opens with focus on ✕, not on its first step button.
              data-autofocus={
                size === "card" || size === "card-steps" ? "" : undefined
              }
              onClick={onClose}
              className="inline-flex size-control cursor-pointer items-center justify-center rounded-control border-0 bg-transparent p-0 text-text-muted hover:bg-surface-raised hover:text-text phone:size-tap"
            >
              <Icon icon={X} size={18} />
            </button>
          </div>
        </div>
        {/* The overlay scroll bar's rail sits inside the <dialog> (it is in the top layer), beside the body that scrolls.
            PinnedControls' "dialog" -top-4 takes back the body's p-4: change them together. */}
        <ScrollArea
          className="flex-1"
          bothAxes
          viewportRef={bodyRef}
          viewportClassName={`p-4${bodyClassName ? ` ${bodyClassName}` : ""}`}
        >
          {children}
        </ScrollArea>
      </div>
    </dialog>
  );
}
