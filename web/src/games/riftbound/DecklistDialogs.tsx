import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import type { TreeNode } from "../../location_generated";
import { attemptFor, type Attempt } from "../../commands/attempt";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Select } from "../../ui/Select";
import { TextArea, TextField } from "../../ui/TextField";
import type { WriteOptions } from "./collection";
import {
  cardText,
  characters,
  DecklistRefused,
  fixesFor,
  fixRefused,
  MAX_DECK_LIST_CHANGES,
  MAX_PASTE_CHARACTERS,
  needsYou,
  noteText,
  plural,
  replaceMoves,
  reviewErrorText,
  sectionsOf,
  STALE_REPLACE_TEXT,
  statusText,
  tooManyText,
  type DecklistEntry,
  type DecklistLine,
  type DeckLists,
  type DecklistReview,
  type Pick,
} from "./decklist";
import { DeckError, type DeckChange, type DeckListState } from "./decks";
import { ZERO } from "./quantity";

const FOOTER =
  "sticky bottom-0 -mx-4 -mb-4 mt-auto flex flex-wrap items-center justify-end gap-2 border-t border-border bg-surface px-4 py-3";
const UNAVAILABLE =
  "A card on this list can't be used any more. The review is up to date now: check it and save again.";

/** What a Replace's batch does to the Deck List: "2 lines change, 1 is removed". */
function replaceText(
  replace: NonNullable<DecklistReview["replace"]>
): string | null {
  const before = new Map(
    replace.current.map((row) => [row.editionId, row.quantity])
  );
  const removed = replace.changes.filter((row) => row.quantity === ZERO).length;
  const changed = replace.changes.filter(
    (row) => row.quantity !== ZERO && before.get(row.editionId) !== row.quantity
  ).length;
  if (!removed && !changed) return "The Deck List already matches this list.";
  return [
    changed &&
      `${plural(changed, "line")} ${changed === 1 ? "changes" : "change"}`,
    removed &&
      `${plural(removed, "line")} ${removed === 1 ? "is" : "are"} removed`,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Import a list, as Pokémon's Decklist Import: paste a list, check every line the API read, fix the lines that need
 * the collector (pick one of several cards, drop a line, choose an Edition), then create a new Deck or, with `target`,
 * replace that Deck's Deck List at the revision the review read. A refused Replace (the list moved since) checks the
 * list again. A request with no answer keeps its key, so pressing the same button again applies it once. Mounted
 * while closed, so a closed dialog keeps the paste; the Decks screen remounts it after a save.
 */
export function DecklistImportDialog({
  open,
  decklists,
  target,
  replace,
  returnFocus,
  onClose,
  onCreated,
  onReplaced,
  onStale,
}: {
  open: boolean;
  decklists: DeckLists;
  /** Replace: the Deck whose Deck List the paste replaces. A new Deck otherwise. */
  target?: { deckId: string; name: string };
  /** Replace: sends the review's batch through the Deck List changes route. */
  replace?: (
    input: DeckChange,
    options: WriteOptions
  ) => Promise<DeckListState>;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  onCreated?: (result: { location: TreeNode; ownerRevision: number }) => void;
  /** A Replace was saved: `before` is the Deck List it replaced, which its Undo restores. */
  onReplaced?: (
    input: DeckChange,
    before: DecklistEntry[],
    result: DeckListState
  ) => void;
  /** A Replace was refused because the Deck List moved: the Deck screen behind reads it again. */
  onStale?: () => void;
}) {
  const [step, setStep] = useState<"paste" | "review">("paste");
  const [text, setText] = useState("");
  const [name, setName] = useState("");
  const [nameError, setNameError] = useState("");
  const [picks, setPicks] = useState<ReadonlyMap<number, Pick>>(new Map());
  const [drops, setDrops] = useState<ReadonlySet<number>>(new Set());
  const [review, setReview] = useState<DecklistReview | null>(null);
  const [checking, setChecking] = useState(false);
  const [error, setError] = useState<{ text: string; retry: boolean } | null>(
    null
  );
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState("");
  const tickets = useRef(0);
  const reading = useRef<AbortController | null>(null);
  const lifetime = useRef(new AbortController());
  const attempt = useRef<Attempt<unknown> | null>(null);
  const nameField = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const body = useRef<HTMLDivElement>(null);
  // A fix takes its controls away: focus moves to its line once the new review is on screen.
  const refocus = useRef<number | null>(null);
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => {
      controller.abort();
      reading.current?.abort();
    };
  }, []);
  useLayoutEffect(() => {
    if (refocus.current === null || checking) return;
    body.current
      ?.querySelector<HTMLElement>(`[data-line="${refocus.current}"]`)
      ?.focus();
    refocus.current = null;
  }, [review, checking]);
  useEffect(() => {
    if (step === "review") heading.current?.focus();
  }, [step]);

  const tooLong = characters(text) > MAX_PASTE_CHARACTERS;
  const ready = !!text.trim() && !tooLong && (!!target || !!name.trim());

  async function check(
    next: { picks: ReadonlyMap<number, Pick>; drops: ReadonlySet<number> },
    previous?: {
      picks: ReadonlyMap<number, Pick>;
      drops: ReadonlySet<number>;
    }
  ) {
    const ticket = ++tickets.current;
    reading.current?.abort();
    const controller = new AbortController();
    reading.current = controller;
    setChecking(true);
    setError(null);
    try {
      const answer = await decklists.review(
        {
          text,
          fixes: fixesFor(next.picks, next.drops),
          ...(target ? { deckId: target.deckId } : {}),
        },
        controller.signal
      );
      if (ticket !== tickets.current) return;
      setReview(answer);
      setStep("review");
    } catch (cause) {
      if (ticket !== tickets.current || controller.signal.aborted) return;
      if (cause instanceof DecklistRefused) {
        if (previous && fixRefused(cause.code)) {
          setPicks(previous.picks);
          setDrops(previous.drops);
          refocus.current = null;
        }
        setError({ text: reviewErrorText(cause.code), retry: false });
      } else
        setError({
          text: "The list couldn't be checked. Check your connection and try again.",
          retry: true,
        });
    } finally {
      if (ticket === tickets.current) setChecking(false);
    }
  }

  function fix(
    line: number,
    change: (picks: Map<number, Pick>, drops: Set<number>) => void
  ) {
    const next = { picks: new Map(picks), drops: new Set(drops) };
    change(next.picks, next.drops);
    setPicks(next.picks);
    setDrops(next.drops);
    setSaveError("");
    refocus.current = line;
    void check(next, { picks, drops });
  }

  function edit(value: string) {
    // Line numbers follow the text, so a changed paste starts its review over.
    setText(value);
    setReview(null);
    setPicks(new Map());
    setDrops(new Set());
    setError(null);
    setSaveError("");
    attempt.current = null;
  }

  function attemptKey(command: unknown) {
    attempt.current = attemptFor(attempt.current, command);
    return attempt.current.key;
  }

  async function save() {
    if (!review || review.toResolve > 0 || saving || checking) return;
    const signal = lifetime.current.signal;
    setSaving(true);
    setSaveError("");
    try {
      if (target && review.replace && replace) {
        const moves = replaceMoves(review.replace);
        const input: DeckChange = {
          deckId: review.replace.deckId,
          listRevision: review.replace.listRevision,
          changes: review.replace.changes,
          ...(moves.length ? { moves } : {}),
        };
        const result = await replace(input, {
          signal,
          idempotencyKey: attemptKey(input),
        });
        attempt.current = null;
        onReplaced?.(input, review.replace.current, result);
      } else {
        const input = { name: name.trim(), lines: review.deckList };
        const result = await decklists.importDeck(input, {
          signal,
          idempotencyKey: attemptKey(input),
        });
        attempt.current = null;
        onCreated?.(result);
      }
    } catch (cause) {
      if (signal.aborted) return;
      if (!(cause instanceof DeckError)) {
        // No answer: it may or may not have been saved. The same key makes pressing again apply it once.
        setSaveError(
          `Your list may not have been saved. Press ${target ? "Replace Deck List" : "Create Deck"} again to check safely.`
        );
        return;
      }
      attempt.current = null;
      if (
        cause.code === "STALE_DECK_LIST" ||
        cause.code === "EDITION_UNAVAILABLE"
      ) {
        setSaveError(
          cause.code === "STALE_DECK_LIST" ? STALE_REPLACE_TEXT : UNAVAILABLE
        );
        if (cause.code === "STALE_DECK_LIST") onStale?.();
        void check({ picks, drops });
      } else if (
        cause.code === "LOCATION_NAME_CONFLICT" ||
        cause.code === "INVALID_LOCATION_NAME"
      ) {
        setNameError(
          cause.code === "LOCATION_NAME_CONFLICT"
            ? "A Location with this name already exists."
            : "Choose a name between 1 and 120 characters."
        );
        setStep("paste");
        requestAnimationFrame(() => nameField.current?.focus());
      } else
        setSaveError(
          cause.code === "DECK_NOT_FOUND"
            ? "This Deck doesn't exist, or it was deleted."
            : "Your list couldn't be saved. Check it and try again."
        );
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  const title = target ? "Replace List" : "Import a List";
  const action = target ? "Replace Deck List" : "Create Deck";
  const overCap =
    !!review?.replace && review.replace.changes.length > MAX_DECK_LIST_CHANGES;
  const lines = review?.lines ?? [];
  const waiting = lines.filter(needsYou);

  function row(line: DecklistLine) {
    const pill = statusText(line);
    const note = noteText(line);
    const shown = line.card?.name ?? line.name;
    return (
      <li
        key={line.line}
        data-line={line.line}
        tabIndex={-1}
        className="flex flex-col gap-1 border-b border-border py-3 last:border-b-0"
      >
        <p className="m-0 flex flex-wrap items-center gap-2 text-body font-medium wrap-anywhere">
          <span>
            {line.quantity} {shown}
          </span>
          {pill && (
            <span className="rounded-control bg-surface-raised px-1.5 text-meta font-normal text-text-muted">
              {pill}
            </span>
          )}
        </p>
        {line.card && (
          <p className="m-0 text-meta text-text-muted wrap-anywhere">
            {line.card.setCode || line.card.setName} {line.card.number}
          </p>
        )}
        {line.status !== "matched" && (
          <p className="m-0 text-meta text-text-muted wrap-anywhere">
            Pasted: {line.text}
          </p>
        )}
        {note && <p className="m-0 text-meta wrap-anywhere">{note}</p>}
        {line.status === "ambiguous" && (
          <div className="flex flex-wrap gap-2">
            {line.candidates.map((card) => (
              <Button
                key={card.printingId}
                aria-disabled={checking || undefined}
                onClick={() =>
                  !checking &&
                  fix(line.line, (next) =>
                    next.set(line.line, { printingId: card.printingId })
                  )
                }
              >
                Use {cardText(card)}
              </Button>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-end gap-2">
          {line.card && line.editions.length > 1 && (
            <Select
              label={`Finish for ${line.quantity} ${shown}`}
              labelHidden
              value={line.editionId ?? ""}
              disabled={checking}
              onChange={(event) => {
                const editionId = event.currentTarget.value;
                fix(line.line, (next) => next.set(line.line, { editionId }));
              }}
            >
              {line.editions.map((edition) => (
                <option key={edition.editionId} value={edition.editionId}>
                  {edition.finish}
                </option>
              ))}
            </Select>
          )}
          {line.status === "picked" && (
            <Button
              variant="quiet"
              aria-disabled={checking || undefined}
              onClick={() =>
                !checking &&
                fix(line.line, (next) => {
                  next.delete(line.line);
                })
              }
            >
              Pick Another
            </Button>
          )}
          {line.status === "dropped" ? (
            <Button
              aria-label={`Restore ${line.quantity} ${shown}`}
              aria-disabled={checking || undefined}
              onClick={() =>
                !checking &&
                fix(line.line, (_, next) => {
                  next.delete(line.line);
                })
              }
            >
              Restore
            </Button>
          ) : (
            <Button
              variant="quiet"
              aria-label={`Drop ${line.quantity} ${shown}`}
              aria-disabled={checking || undefined}
              onClick={() =>
                !checking &&
                fix(line.line, (_, next) => {
                  next.add(line.line);
                })
              }
            >
              Drop Line
            </Button>
          )}
        </div>
      </li>
    );
  }

  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={title}
      closeLabel={`Close ${title}`}
      size="wide"
      returnFocus={returnFocus}
      bodyRef={body}
      bodyClassName="flex flex-col gap-3"
    >
      {step === "paste" ? (
        <>
          {target ? (
            <p className="m-0 text-body">
              Paste a list to replace {target.name}'s Deck List. You'll check
              every line before anything is saved.
            </p>
          ) : (
            <>
              <p className="m-0 text-body">
                Paste a list to start a new Deck. You'll check every line before
                anything is saved.
              </p>
              <TextField
                ref={nameField}
                label="Deck Name"
                required
                maxLength={120}
                value={name}
                onChange={(event) => {
                  setName(event.target.value);
                  setNameError("");
                  attempt.current = null;
                }}
              />
              {nameError && (
                <p role="alert" className="m-0 text-body text-warning">
                  {nameError}
                </p>
              )}
            </>
          )}
          <TextArea
            label="Decklist"
            rows={12}
            spellCheck={false}
            value={text}
            readOnly={saving}
            onChange={(event) => edit(event.target.value)}
          />
          <p className="m-0 text-meta text-text-muted">
            One card per line, such as 3 Fiery Blade or 3 Fiery Blade OGN-027.
            Section headers and other lines are fine.
          </p>
          {tooLong && (
            <p role="alert" className="m-0 text-body text-warning">
              {reviewErrorText("IMPORT_TOO_LONG")}
            </p>
          )}
          {error && (
            <div role="alert" className="flex flex-wrap items-center gap-2">
              <p className="m-0 text-body text-warning">{error.text}</p>
            </div>
          )}
          <div className={FOOTER}>
            <Button
              variant="primary"
              disabled={!ready}
              aria-disabled={checking || undefined}
              onClick={() => !checking && void check({ picks, drops })}
            >
              {checking ? "Checking…" : "Check List"}
            </Button>
          </div>
        </>
      ) : (
        review && (
          <>
            <h3
              ref={heading}
              tabIndex={-1}
              className="m-0 text-heading font-semibold"
            >
              {plural(review.cards, "card")} ·{" "}
              {plural(review.lines.length, "card line")}
            </h3>
            {review.replace && (
              <p className="m-0 text-body">{replaceText(review.replace)}</p>
            )}
            <p role="status" className="m-0 text-body">
              {checking
                ? "Checking…"
                : review.toResolve > 0
                  ? `${plural(review.toResolve, "line")} ${review.toResolve === 1 ? "needs" : "need"} you before you can save.`
                  : "Every line is ready."}
            </p>
            {error && (
              <div role="alert" className="flex flex-wrap items-center gap-2">
                <p className="m-0 text-body text-warning">{error.text}</p>
                {error.retry && (
                  <Button onClick={() => void check({ picks, drops })}>
                    Retry
                  </Button>
                )}
              </div>
            )}
            {waiting.length > 0 && (
              <section aria-label="Needs You">
                <h4 className="m-0 text-body font-semibold">Needs You</h4>
                <ul className="m-0 list-none p-0">{waiting.map(row)}</ul>
              </section>
            )}
            {sectionsOf(lines.filter((line) => !needsYou(line))).map(
              (section) => (
                <section key={section.key} aria-label={section.label}>
                  <h4 className="m-0 text-body font-semibold">
                    {section.label} · {plural(section.cards, "card")}
                  </h4>
                  <ul className="m-0 list-none p-0">
                    {section.lines.map(row)}
                  </ul>
                </section>
              )
            )}
            {review.ignored.length > 0 && (
              <details>
                <summary className="cursor-pointer text-meta text-text-muted">
                  {plural(review.ignored.length, "other line")} ignored
                </summary>
                <ul className="m-0 list-none p-0 text-meta text-text-muted">
                  {review.ignored.map((line) => (
                    <li key={line.line} className="wrap-anywhere">
                      {line.text}
                    </li>
                  ))}
                </ul>
              </details>
            )}
            {review.replace && overCap && (
              <p role="alert" className="m-0 text-body text-warning">
                {tooManyText(review.replace)}
              </p>
            )}
            {saveError && (
              <p role="alert" className="m-0 text-body text-warning">
                {saveError}
              </p>
            )}
            <div className={FOOTER}>
              <Button
                disabled={saving}
                onClick={() => {
                  setStep("paste");
                  setSaveError("");
                }}
              >
                Edit List
              </Button>
              <Button
                variant="primary"
                disabled={review.toResolve > 0 || overCap}
                aria-disabled={saving || checking || undefined}
                onClick={() => void save()}
              >
                {action}
              </Button>
            </div>
          </>
        )
      )}
    </Dialog>
  );
}

type Exported =
  | { kind: "loading" }
  | { kind: "ready"; text: string; copies: string }
  | { kind: "failed" };

/** The Deck List as text to copy, read afresh each time the dialog opens. */
export function DecklistExportDialog({
  open,
  decklists,
  deckId,
  name,
  returnFocus,
  onClose,
}: {
  open: boolean;
  decklists: DeckLists;
  deckId: string;
  name: string;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
}) {
  const [load, setLoad] = useState<Exported>({ kind: "loading" });
  const [copied, setCopied] = useState("");
  const [reads, reread] = useState(0);
  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoad({ kind: "loading" });
    setCopied("");
    decklists.exportText(deckId, controller.signal).then(
      (exported) => setLoad({ kind: "ready", ...exported }),
      () => !controller.signal.aborted && setLoad({ kind: "failed" })
    );
    return () => controller.abort();
  }, [open, decklists, deckId, reads]);
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Export Deck List"
      closeLabel="Close Export Deck List"
      size="wide"
      returnFocus={returnFocus}
      bodyClassName="flex flex-col gap-3"
    >
      {open &&
        (load.kind === "loading" ? (
          <p role="status" className="m-0 text-body text-text-muted">
            Writing out the list…
          </p>
        ) : load.kind === "failed" ? (
          <div role="alert" className="flex flex-col items-start gap-2">
            <p className="m-0 text-body">
              The list couldn't be read. Check your connection and try again.
            </p>
            <Button onClick={() => reread((n) => n + 1)}>Retry</Button>
          </div>
        ) : !load.text ? (
          <p className="m-0 text-body">{name}'s Deck List is empty.</p>
        ) : (
          <>
            <p className="m-0 text-body">
              {load.copies} {load.copies === "1" ? "card" : "cards"}, one line
              per card.
            </p>
            <TextArea
              label="Deck List Text"
              rows={12}
              readOnly
              spellCheck={false}
              value={load.text}
            />
            <div className="flex flex-wrap items-center gap-2">
              <Button
                variant="primary"
                onClick={() =>
                  void (
                    navigator.clipboard?.writeText(load.text) ??
                    Promise.reject(new Error("No clipboard"))
                  ).then(
                    () => setCopied("Copied."),
                    () =>
                      setCopied(
                        "Couldn't copy. Select the text and copy it yourself."
                      )
                  )
                }
              >
                Copy Text
              </Button>
              <p role="status" className="m-0 text-meta">
                {copied}
              </p>
            </div>
          </>
        ))}
    </Dialog>
  );
}
