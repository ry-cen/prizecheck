import {
  useEffect,
  useId,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { ChevronDown } from "lucide-react";
import { Button } from "../ui/Button";
import { Icon } from "../ui/Icon";
import { Select } from "../ui/Select";
import { totalCopies, type AddQueue } from "./addQueue";
import { addAllLabel, cards, QUEUE_HINT } from "./catalogText";
import type { Place } from "../workspace/useStorageLeaves";

// The bar lists this many of the most recently queued cards, then says how many more there are.
const SHOWN = 6;

/**
 * How the bar lays itself out. "full" on a wider screen: the Location, the queued cards, Clear and Add in the bar.
 * "compact" on a phone (#775), where the bar is pinned with the search box and filters: one row saying how many cards
 * go to which Location, with Add, and the rest (the Location picker, the queued cards and Clear) a tap away, so the
 * tiles keep their room while the collector searches and queues again. That rest drops down over the controls and
 * tiles instead of pushing them down, so opening it never moves a tile; a tap elsewhere or Escape closes it.
 */
type Layout = "full" | "compact";

const PHONE_QUERY = "(max-width: 760px)";
function subscribeLayout(notify: () => void) {
  if (typeof matchMedia !== "function") return () => {};
  const query = matchMedia(PHONE_QUERY);
  query.addEventListener("change", notify);
  return () => query.removeEventListener("change", notify);
}
function layoutNow(): Layout {
  return typeof matchMedia === "function" && matchMedia(PHONE_QUERY).matches
    ? "compact"
    : "full";
}

type Props<E> = {
  /** The Location the gallery was opened for (Collection's Add cards from a Location): shown, not chosen. */
  fixed: Place | null;
  /** The Locations the picker offers (Storage Leaves, by path), its choice, and whether they are still loading. */
  options: Place[];
  targetId: string | null;
  onTarget: (id: string) => void;
  optionsText: string;
  queue: AddQueue<E>;
  /** A queued Card Edition in a few words: "Bulbasaur MEG 001 Reverse Holo". */
  words: (edition: E) => string;
  /** False while there is no Location to add to (the picker still loading, or no Storage Leaf). */
  ready: boolean;
  /** Not ready only because the picker is still loading: Add ignores presses but can take focus, and keeps it. */
  waiting: boolean;
  busy: boolean;
  /** Why the last Add N cards added nothing, or "". */
  failure: string;
  /** An earlier add that may have completed was settled by the last Add (#196), or "". */
  settled: string;
  /** A note under the queue, such as the 200-Edition limit, or "". */
  note: string;
  /** Dialog only: the latest Clear's Undo, shown where the queue was. */
  recovery: { message: string; onUndo: () => void } | null;
  onClear: () => void;
  onAdd: () => void;
};

/**
 * The add queue's one bar (#175, spec "Catalog": Adding cards), pinned with the search box (PinnedControls): Adding to
 * [Location], the queued cards, Clear and Add N cards. The Catalog page shows it once a card is queued (#775);
 * Collection's Add cards always does. On a phone it is compact (Layout).
 */
export function AddBar<E>({
  fixed,
  options,
  targetId,
  onTarget,
  optionsText,
  queue,
  words,
  ready,
  waiting,
  busy,
  failure,
  settled,
  note,
  recovery,
  onClear,
  onAdd,
}: Props<E>) {
  const layout = useSyncExternalStore<Layout>(
    subscribeLayout,
    layoutNow,
    () => "full"
  );
  const messageId = useId();
  const detailsId = useId();
  const [open, setOpen] = useState(false);
  const expanded = open && layout === "compact";
  const section = useRef<HTMLElement>(null);
  const summary = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!expanded) return;
    const away = (event: PointerEvent) => {
      if (!section.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", away);
    return () => document.removeEventListener("pointerdown", away);
  }, [expanded]);
  const total = totalCopies(queue);
  const queued = Array.from(queue);
  // Emptied while open: the next queued card starts closed again.
  if (open && queued.length === 0) setOpen(false);
  const recent = queued.slice(-SHOWN);
  const hidden = queued.length - recent.length;

  const picker = (
    <Select
      label="Location to add to"
      labelHidden
      value={targetId ?? ""}
      disabled={!options.length}
      onChange={(event) => onTarget(event.target.value)}
    >
      {options.length > 0 && targetId === null && (
        <option value="" disabled>
          Choose a Location
        </option>
      )}
      {options.length ? (
        options.map((place) => (
          <option key={place.id} value={place.id}>
            {place.label}
          </option>
        ))
      ) : (
        <option value="">{optionsText}</option>
      )}
    </Select>
  );
  const addingTo = (
    <div
      className={`flex min-w-0 items-center gap-2 ${layout === "full" ? "flex-wrap" : "flex-1"}`}
    >
      <span className="text-meta font-semibold text-accent-strong">
        Adding To
      </span>{" "}
      {fixed ? (
        <strong className="min-w-0 text-body wrap-anywhere">
          {fixed.label}
        </strong>
      ) : (
        <div className={layout === "full" ? "w-56 min-w-0" : "min-w-0 flex-1"}>
          {picker}
        </div>
      )}
    </div>
  );
  const undo = recovery && (
    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
      <p id={messageId} className="m-0 text-meta text-text">
        {recovery.message}
      </p>
      <Button
        data-recovery-action="bar"
        aria-describedby={messageId}
        onClick={recovery.onUndo}
      >
        Undo
      </Button>
    </div>
  );
  const list = (
    <ul
      aria-label="Cards to add"
      className="m-0 flex min-w-0 flex-1 list-none flex-wrap items-center gap-1.5 p-0"
    >
      {recent.map(([editionId, item]) => (
        <li
          key={editionId}
          className={`box-border min-w-0 max-w-full whitespace-normal break-words border border-border-strong bg-surface px-2 py-0.5 text-meta tabular-nums ${layout === "full" ? "rounded-round" : "w-full rounded-control"}`}
        >
          {item.count}× {words(item.edition)}
        </li>
      ))}
      {hidden > 0 && (
        <li className="text-meta text-text-muted">and {hidden} more</li>
      )}
    </ul>
  );
  const clear = (
    <Button disabled={total === 0} onClick={onClear}>
      Clear Queue
    </Button>
  );
  const add = (
    <Button
      data-queue-add
      variant="primary"
      disabled={total === 0 || !(ready || waiting)}
      aria-disabled={busy || (waiting && total > 0) || undefined}
      onClick={onAdd}
    >
      {addAllLabel(total)}
    </Button>
  );
  const to =
    fixed?.label ?? options.find((place) => place.id === targetId)?.label;

  return (
    <section
      ref={section}
      aria-label="Add to a Location"
      className={`relative box-border flex flex-col rounded-panel border border-accent-border bg-surface-raised ${layout === "full" ? "px-3 py-2" : "p-1.5"}`}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !expanded) return;
        // Taken here, so the Add cards dialog stays open and document-level Escape handlers leave it alone.
        event.preventDefault();
        setOpen(false);
        summary.current?.focus();
      }}
    >
      {layout === "full" ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          {addingTo}
          {queued.length === 0 && undo ? (
            undo
          ) : queued.length === 0 ? (
            <p className="m-0 min-w-0 flex-1 text-meta text-text-muted">
              {QUEUE_HINT}
            </p>
          ) : (
            list
          )}
          <div className="ml-auto flex shrink-0 items-center gap-2">
            {clear}
            {add}
          </div>
        </div>
      ) : queued.length === 0 ? (
        <div className="flex min-h-control-phone items-center gap-2 px-1.5">
          {undo || addingTo}
        </div>
      ) : (
        <>
          <div className="flex items-center gap-2">
            <button
              ref={summary}
              type="button"
              aria-expanded={expanded}
              aria-controls={detailsId}
              onClick={() => setOpen(!expanded)}
              className="group m-0 box-border flex h-control-phone min-w-0 flex-1 cursor-pointer items-center justify-between gap-1.5 rounded-control border border-border-strong bg-surface px-3 text-left font-sans text-control text-text aria-expanded:border-accent-border aria-expanded:bg-surface-selected aria-expanded:text-accent-strong"
            >
              <span className="min-w-0 truncate">
                {to ? `${cards(total)} to ${to}` : `${cards(total)} queued`}
              </span>
              <Icon
                icon={ChevronDown}
                size={16}
                className="shrink-0 group-aria-expanded:rotate-180"
              />
            </button>
            {add}
          </div>
          <div
            id={detailsId}
            hidden={!expanded}
            className="absolute inset-x-0 top-full z-(--layer-panel) mt-1 flex flex-col gap-2 rounded-panel border border-accent-border bg-surface-raised p-3"
          >
            {addingTo}
            {list}
            <div className="flex">{clear}</div>
          </div>
        </>
      )}
      {note && <p className="m-0 mt-1.5 text-meta text-text-muted">{note}</p>}
      {/* Always mounted, so a screen reader announces each result. */}
      <p
        aria-live="polite"
        className={`m-0 text-meta text-text${settled ? " mt-1.5" : ""}`}
      >
        {settled}
      </p>
      <p
        role="alert"
        className={`m-0 text-meta text-danger${failure ? " mt-1.5" : ""}`}
      >
        {failure}
      </p>
    </section>
  );
}
