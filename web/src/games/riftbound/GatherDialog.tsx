import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { TriangleAlert } from "lucide-react";
import { attemptFor, type Attempt } from "../../commands/attempt";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Icon } from "../../ui/Icon";
import { Select } from "../../ui/Select";
import {
  GatherRefused,
  type DeckLine,
  type DeckWants,
  type GatherResult,
  type PickList,
  type PickRow,
} from "./decks";
import {
  copiesText,
  defaultChoice,
  gatherItems,
  locationsText,
  offersSuggestion,
  rowCopies,
  sourceLabel,
  stillOffered,
  SUGGESTED,
  takesFor,
  takesText,
  type GatherChoice,
} from "./gather";

type Load =
  { kind: "loading" } | { kind: "ready"; list: PickList } | { kind: "failed" };

const CHANGED =
  "Your cards or this Deck List changed since this list was read, so nothing was moved. The list is up to date again: check it and confirm once more.";

/**
 * Gather, as in Pokémon: the Deck's Pick List as a dialog, one row per Deck List line with copies owned elsewhere, each
 * with a source picker (the suggestion or any one Location that holds the card), where its copies come from, and a
 * warning when a source is another Deck that would be left short. Confirm picked confirms the ticked rows and Confirm
 * all every row, each as one Move with one Undo record. A request with no answer keeps its key, so pressing the same
 * confirmation again applies it once; a refusal moved nothing, so the list is read again.
 */
export function GatherDialog({
  open,
  wants,
  deckId,
  lines,
  focusEdition,
  returnFocus,
  onClose,
  onConfirmed,
  onChanged,
}: {
  open: boolean;
  wants: DeckWants;
  deckId: string;
  /** The Deck's lines, for each card's name and Edition. */
  lines: readonly DeckLine[];
  /** The copy sheet's card: its row starts picked and takes focus. Null from Gather All. */
  focusEdition: string | null;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  /** A confirmation succeeded. The Deck closes the dialog, reads itself again and says what moved with its Undo. */
  onConfirmed: (result: GatherResult) => void;
  /** A confirmation was refused because the cards changed: the Deck reads itself again. */
  onChanged: () => void;
}) {
  const idBase = useId();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [choices, setChoices] = useState<Map<string, GatherChoice>>(
    () => new Map()
  );
  const [picked, setPicked] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const reads = useRef(0);
  const retry = useRef<Attempt<unknown> | null>(null);
  const focused = useRef(false);
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);

  async function read() {
    const ticket = ++reads.current;
    try {
      const list = await wants.pickList(deckId, lifetime.current.signal);
      if (ticket !== reads.current) return;
      const present = new Set(list.rows.map((row) => row.editionId));
      setPicked(
        (current) => new Set([...current].filter((id) => present.has(id)))
      );
      setChoices((current) => {
        const kept = new Map<string, GatherChoice>();
        for (const row of list.rows) {
          const choice = current.get(row.editionId);
          if (choice && stillOffered(row, choice))
            kept.set(row.editionId, choice);
        }
        return kept;
      });
      setLoad({ kind: "ready", list });
    } catch {
      if (ticket === reads.current && !lifetime.current.signal.aborted)
        setLoad({ kind: "failed" });
    }
  }

  // Each opening reads the Pick List afresh and starts with only the copy sheet's card picked.
  useEffect(() => {
    if (!open) {
      // The next opening must not draw, or focus a row of, the list this one read or is still reading.
      reads.current += 1;
      setLoad({ kind: "loading" });
      return;
    }
    retry.current = null;
    focused.current = false;
    setError("");
    setChoices(new Map());
    setPicked(new Set(focusEdition ? [focusEdition] : []));
    setLoad({ kind: "loading" });
    void read();
  }, [open]);

  // Opened from the copy sheet: once the rows are drawn, that card's row takes focus. The row's scroll margin
  // keeps it above the Confirm buttons, which stick to the bottom of the list.
  useLayoutEffect(() => {
    if (!open || !focusEdition || focused.current || load.kind !== "ready")
      return;
    focused.current = true;
    const box = document.getElementById(`${idBase}-pick-${focusEdition}`);
    box?.focus();
    box?.closest("li")?.scrollIntoView({ block: "nearest" });
  }, [open, focusEdition, load]);

  const rows = load.kind === "ready" ? load.list.rows : [];
  const allItems = gatherItems(rows, choices);
  const allCopies = allItems.reduce((n, item) => n + BigInt(item.quantity), 0n);
  const allSources = new Set(allItems.map((item) => item.sourceId)).size;
  const pickedRows = rows.filter((row) => picked.has(row.editionId));

  async function confirm(chosen: readonly PickRow[]) {
    if (busy || load.kind !== "ready") return;
    const items = gatherItems(chosen, choices);
    if (!items.length) return;
    const listRevision = load.list.listRevision;
    retry.current = attemptFor(retry.current, { items, listRevision });
    const { key } = retry.current;
    setBusy(true);
    setError("");
    try {
      const result = await wants.gather(
        { deckId, listRevision, items },
        { signal: lifetime.current.signal, idempotencyKey: key }
      );
      retry.current = null;
      onConfirmed(result);
    } catch (cause) {
      if (lifetime.current.signal.aborted) return;
      if (!(cause instanceof GatherRefused)) {
        // No answer: the copies may or may not have moved. The same key makes pressing again apply it once.
        setError(
          "Gathering may not have finished. Press the same button again to check safely."
        );
      } else {
        retry.current = null;
        setError(
          cause.code === "REPLAY_OUTCOME_UNAVAILABLE"
            ? "This may already have been gathered. The list is up to date again: check it before confirming."
            : CHANGED
        );
        void read();
        onChanged();
      }
    } finally {
      if (!lifetime.current.signal.aborted) setBusy(false);
    }
  }

  const lineOf = (editionId: string) =>
    lines.find((line) => line.edition.id === editionId);

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Gather Cards You Own"
      closeLabel="Close Gather"
      size="wide"
      returnFocus={returnFocus}
      bodyClassName="flex flex-col gap-3"
    >
      {open && (
        <>
          {load.kind === "loading" ? (
            <p role="status" className="m-0 text-body text-text-muted">
              Finding where your cards are…
            </p>
          ) : load.kind === "failed" ? (
            <>
              <p role="status" className="m-0 text-body text-text-muted">
                The Pick List couldn't be loaded. Check your connection and try
                again.
              </p>
              <Button className="self-start" onClick={() => void read()}>
                Retry
              </Button>
            </>
          ) : rows.length === 0 ? (
            <p className="m-0 text-body text-text-muted">
              Every copy you own for this Deck List is already in this Deck.
            </p>
          ) : (
            <>
              <p className="m-0 text-meta text-text-muted">
                {copiesText(allCopies)} from {locationsText(allSources)}. Copies
                outside your Decks come first, from as few Locations as
                possible; another Deck only when nothing else has the card.
              </p>
              <ul
                aria-label="Cards to gather"
                className="m-0 flex list-none flex-col p-0"
              >
                {rows.map((row) => {
                  const line = lineOf(row.editionId);
                  const name = line?.edition.name ?? "Card";
                  const place = line
                    ? `${line.edition.set.name} · ${line.edition.number} · ${line.edition.finish}`
                    : "";
                  const choice =
                    choices.get(row.editionId) ?? defaultChoice(row);
                  const takes = takesFor(row, choice);
                  return (
                    <li
                      key={row.editionId}
                      className="grid scroll-mb-24 grid-cols-[auto_minmax(0,1fr)] items-start gap-x-2 border-b border-border py-3 last:border-b-0"
                    >
                      <label className="inline-flex size-control cursor-pointer items-center justify-center phone:size-tap">
                        <input
                          id={`${idBase}-pick-${row.editionId}`}
                          type="checkbox"
                          className="m-0 size-4 accent-accent"
                          aria-label={`Pick ${name}${place ? `, ${place}` : ""}`}
                          checked={picked.has(row.editionId)}
                          onChange={(event) => {
                            const on = event.currentTarget.checked;
                            setPicked((current) => {
                              const next = new Set(current);
                              if (on) next.add(row.editionId);
                              else next.delete(row.editionId);
                              return next;
                            });
                          }}
                        />
                      </label>
                      <div className="flex min-w-0 flex-col gap-1">
                        <p className="m-0 text-body font-medium wrap-anywhere">
                          {name}
                        </p>
                        {place && (
                          <p className="m-0 text-meta text-text-muted wrap-anywhere">
                            {place}
                          </p>
                        )}
                        <Select
                          label={`Source for ${name}`}
                          labelHidden
                          value={choice}
                          onChange={(event) => {
                            const value = event.currentTarget.value;
                            setChoices((current) =>
                              new Map(current).set(row.editionId, value)
                            );
                          }}
                        >
                          {offersSuggestion(row) && (
                            <option value={SUGGESTED}>
                              Suggested:{" "}
                              {locationsText(
                                row.sources.filter((s) => s.suggested !== "0")
                                  .length
                              )}
                            </option>
                          )}
                          {row.sources.map((source) => (
                            <option
                              key={source.locationId}
                              value={source.locationId}
                            >
                              {sourceLabel(source)}: {source.available} here
                            </option>
                          ))}
                        </Select>
                        <p className="m-0 text-meta text-text-muted wrap-anywhere">
                          {copiesText(rowCopies(takes))}: {takesText(takes)}
                        </p>
                        {takes
                          .filter((take) => take.shortBy > 0n)
                          .map((take) => (
                            <p
                              key={take.source.locationId}
                              className="m-0 flex items-start gap-1 text-meta text-warning wrap-anywhere"
                            >
                              <Icon icon={TriangleAlert} />
                              Leaves {sourceLabel(take.source)}{" "}
                              {take.shortBy.toString()} short
                            </p>
                          ))}
                      </div>
                    </li>
                  );
                })}
              </ul>
            </>
          )}
          {error && (
            <p role="alert" className="m-0 text-body text-warning">
              {error}
            </p>
          )}
          {rows.length > 0 && (
            <div className="sticky bottom-0 -mx-4 -mb-4 mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface px-4 py-3">
              <Button
                disabled={pickedRows.length === 0}
                aria-disabled={busy || undefined}
                onClick={() => void confirm(pickedRows)}
              >
                {pickedRows.length
                  ? `Confirm ${pickedRows.length} Picked`
                  : "Confirm Picked"}
              </Button>
              <Button
                variant="primary"
                aria-disabled={busy || undefined}
                onClick={() => void confirm(rows)}
              >
                Confirm All
              </Button>
            </div>
          )}
        </>
      )}
    </Dialog>
  );
}
