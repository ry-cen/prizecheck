import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
  type RefObject,
} from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { useLargeArt } from "./largeArt";

type Props = {
  /** Shown while true. The parent owns this state and sets it false in onClose. */
  open: boolean;
  onClose: () => void;
  /** The card's name: the heading, and the popup's accessible name. */
  title: string;
  /** The close button's accessible name. */
  closeLabel?: string;
  /** Where the card sits in the results ("‹ N / M ›"; index from 0), or null to hide the stepping controls (a card
   * opened on its own, such as from a link). */
  position: { index: number; total: number } | null;
  canPrevious: boolean;
  canNext: boolean;
  onPrevious: () => void;
  onNext: () => void;
  /** Changes whenever the popup shows another card (its Edition id). After a step, focus that fell out of the
   * popup (the focused control belonged to the previous card) moves to the stepping controls. */
  cardKey: string;
  /** Announced politely after each step, for example "Card 3 of 70: Bulbasaur". */
  announcement?: string;
  /** The artwork column. */
  art: ReactNode;
  /** The details column. */
  children: ReactNode;
  /** A quiet footer under both columns (Catalog's Report a Problem menu). */
  footer?: ReactNode;
  returnFocus?: RefObject<HTMLElement | null>;
  /** Back closes the popup and stays on the page (see Dialog). Leave false when the popup's own address owns its
   * history entry (the Catalog's routed card). */
  history?: boolean;
};

/** Arrow keys that belong to the focused control (text, a select, a slider or a menu) never step. */
const OWNS_ARROWS =
  "input, select, textarea, [contenteditable=''], [contenteditable='true'], [role='slider'], [role='listbox'], [role='menu'], [role='radiogroup'], [role='tablist']";

/**
 * The card popup (spec "Styling and the kit": CardPopup; #174): a Dialog that is a centred panel on desktop and a
 * bottom sheet on a phone, with "‹ N / M ›" beside ✕, and ← → stepping through the results while focus isn't in a
 * control that uses the arrows itself. The artwork sits beside the details, with a footer under both.
 *
 * It only lays out and steps. The page fills the columns and owns the data and the actions: Catalog's Browse popup
 * (games/pokemon/catalog/CatalogCardPopup), the deck builder's library (#177) and the read-only published deck (#182)
 * each pass their own details and action rows.
 */
export function CardPopup({
  open,
  onClose,
  title,
  closeLabel = "Close card details",
  position,
  canPrevious,
  canNext,
  onPrevious,
  onNext,
  cardKey,
  announcement = "",
  art,
  children,
  footer,
  returnFocus,
  history = false,
}: Props) {
  const root = useRef<HTMLDivElement>(null);
  const previous = useRef<HTMLButtonElement>(null);
  const next = useRef<HTMLButtonElement>(null);
  // The announcement is spoken only after a step, not when the popup opens (the dialog's name is read then).
  const [spoken, setSpoken] = useState("");
  const shownKey = useRef<string | null>(null);

  // ← → step through the results. Keydown reaches the document from inside the dialog, and from the body when
  // focus was lost.
  useEffect(() => {
    if (!open) return;
    function onKeyDown(event: KeyboardEvent) {
      if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return;
      const target = event.target;
      const dialog = root.current?.closest("dialog");
      if (target instanceof Element) {
        if (target !== document.body && !dialog?.contains(target)) return;
        // A nested artwork dialog owns its own keys.
        if (target !== document.body && target.closest("dialog") !== dialog)
          return;
        if (target.closest(OWNS_ARROWS)) return;
      }
      event.preventDefault();
      if (event.key === "ArrowLeft" && canPrevious) onPrevious();
      if (event.key === "ArrowRight" && canNext) onNext();
    }
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [open, canPrevious, canNext, onPrevious, onNext]);

  // A step replaced the focused control: keep focus in the popup, on the way it was stepping.
  useLayoutEffect(() => {
    if (!open) {
      shownKey.current = null;
      setSpoken("");
      return;
    }
    const stepped = shownKey.current !== null && shownKey.current !== cardKey;
    shownKey.current = cardKey;
    if (!stepped) return;
    setSpoken(announcement);
    const dialog = root.current?.closest("dialog");
    const active = document.activeElement;
    // Lost: outside the popup (the control went with the previous card), or on a step button now disabled (the end).
    const lost =
      !dialog?.contains(active) ||
      (active instanceof HTMLButtonElement && active.disabled);
    if (!dialog || !lost) return;
    const target =
      [next.current, previous.current].find(
        (button) => button && !button.disabled
      ) ?? dialog;
    target.focus();
  }, [open, cardKey, announcement]);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      closeLabel={closeLabel}
      // Stepping keeps the phone sheet full height, so › stays under the finger while the next card loads.
      size={position ? "card-steps" : "card"}
      returnFocus={returnFocus}
      history={history}
      headerActions={
        position && (
          <div
            role="group"
            aria-label="Step through the results"
            className="flex items-center"
          >
            <Button
              ref={previous}
              variant="quiet"
              icon={ChevronLeft}
              label="Previous card"
              disabled={!canPrevious}
              onClick={onPrevious}
            />
            <span className="box-content min-w-14 px-1 text-center text-meta tabular-nums text-text-muted">
              {(position.index + 1).toLocaleString()} /{" "}
              {position.total.toLocaleString()}
            </span>
            <Button
              ref={next}
              variant="quiet"
              icon={ChevronRight}
              label="Next card"
              disabled={!canNext}
              onClick={onNext}
            />
          </div>
        )
      }
    >
      <div ref={root} className="flex flex-col gap-4 text-body">
        <div className="flex gap-4 phone:flex-col phone:gap-3">
          <div
            key={cardKey}
            className="flex w-44 shrink-0 flex-col gap-2 phone:w-60 phone:self-center"
          >
            {open && art}
          </div>
          <div className="flex min-w-0 flex-1 flex-col gap-4">{children}</div>
        </div>
        {footer && <div className="border-t border-border pt-3">{footer}</div>}
        <p aria-live="polite" className="sr-only">
          {spoken}
        </p>
      </div>
    </Dialog>
  );
}

const PHONE_ART_QUERY = "(max-width: 760px)";
function subscribePhoneArt(notify: () => void) {
  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia(PHONE_ART_QUERY);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}
function phoneArtSnapshot() {
  return (
    typeof matchMedia === "function" && matchMedia(PHONE_ART_QUERY).matches
  );
}

/** Artwork at the column's width; on phones a loaded thumbnail opens the shared Dialog at full width. */
export function CardArt({
  url,
  name,
  largeUrl,
  landscape = false,
}: {
  url: string | null;
  name: string;
  /** An explicit large address (the anonymous Published Deck page has no art route); used before `url`. */
  largeUrl?: string | null;
  /** The picture is wider than it is tall, so its frame is too. */
  landscape?: boolean;
}) {
  const art = useLargeArt(url, largeUrl);
  const phone = useSyncExternalStore(
    subscribePhoneArt,
    phoneArtSnapshot,
    () => false
  );
  const thumbnail = useRef<HTMLButtonElement>(null);
  const [loaded, setLoaded] = useState<string | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);
  // The enlarged image belongs to the phone layout: leaving it must not bring the image back on return.
  if (!phone && expanded !== null) setExpanded(null);
  if (art.waiting)
    return (
      <div
        aria-hidden="true"
        className="box-border aspect-(--tile-aspect) w-full rounded-card bg-surface-raised"
      />
    );
  if (!art.src)
    return (
      <div
        role="img"
        aria-label={`Artwork unavailable for ${name}`}
        className="box-border flex aspect-(--tile-aspect) w-full items-center justify-center rounded-card bg-surface-raised p-2 text-center text-caption text-text-muted"
      >
        Artwork unavailable
      </div>
    );
  const image = (
    <img
      key={art.src}
      src={art.src}
      alt={`${name} card art`}
      onLoad={(event) => {
        if (event.currentTarget.naturalWidth > 0) setLoaded(art.src);
      }}
      onError={() => {
        setLoaded(null);
        setExpanded(null);
        art.onError();
      }}
      className={`block ${landscape ? "aspect-[7/5]" : "aspect-(--tile-aspect)"} w-full rounded-card object-contain`}
    />
  );
  if (!phone) return image;
  return (
    <>
      <button
        ref={thumbnail}
        type="button"
        aria-label={`View larger image of ${name}`}
        disabled={loaded !== art.src}
        onClick={() => setExpanded(art.src)}
        className="block min-h-tap min-w-tap w-full cursor-zoom-in rounded-card border-0 bg-transparent p-0 focus-visible:outline-2 focus-visible:outline-accent disabled:cursor-default"
      >
        {image}
      </button>
      {expanded === art.src && loaded === art.src && (
        <Dialog
          open
          onClose={() => setExpanded(null)}
          title={name}
          closeLabel="Close"
          size="wide"
          returnFocus={thumbnail}
        >
          <img
            src={art.src}
            alt={`${name} card art`}
            className="block w-full rounded-card"
          />
        </Dialog>
      )}
    </>
  );
}
