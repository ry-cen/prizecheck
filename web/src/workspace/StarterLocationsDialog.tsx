import React, { useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import { attemptFor, type Attempt } from "../commands/attempt";
import type { NewLocation } from "../location_generated";
import { Button } from "../ui/Button";
import { Checkbox } from "../ui/Checkbox";
import { CONTROL } from "../ui/control";
import { Dialog } from "../ui/Dialog";
import { Icon } from "../ui/Icon";
import { Segmented } from "../ui/Segmented";
import { KitLayer } from "./KitLayer";
import type { LocationIndex } from "./locationTree";
import {
  draftsFor,
  reviewStarter,
  type StarterDraft,
  type StarterRowReview,
  type StarterSet,
} from "./starterLocations";

type Props<Result> = {
  /** The game's sets; the first is chosen to start with. */
  sets: readonly StarterSet[];
  index: LocationIndex;
  /** Creates the batch, all or none, once per key. */
  create: (locations: NewLocation[], idempotencyKey: string) => Promise<Result>;
  /** The code of a refusal, which created nothing; null when no answer came, so the Locations may or may not exist. */
  refusalCode: (cause: unknown) => string | null;
  /** Called with the answer. The dialog stays busy until it settles. */
  onCreated: (result: Result) => void | Promise<void>;
  onCancel: () => void;
  /** Reloads the Location tree after a refusal, so the rows show what is there now. */
  onTreeChanged: () => void | Promise<void>;
  /** Where focus goes when it closes; without it, the element that had focus when it opened. */
  returnFocus?: React.RefObject<HTMLElement | null>;
};

const INVALID = {
  name: "Enter a name of 1 to 120 characters.",
  deck: "A Deck has this name. Choose another name.",
  duplicate: "Another Location in this list has this name.",
};

/** The line under a row: what creating it does, or why it can't. */
function note(row: StarterRowReview, draft: StarterDraft): string {
  switch (row.kind) {
    case "skipped":
      return "Not created.";
    case "new":
      return draft.forTrade ? "New. For Trade." : "New.";
    case "exists":
      return row.notForTrade
        ? "Already exists and isn't For Trade. Turn on For Trade in its settings."
        : "Already exists.";
    case "invalid":
      return INVALID[row.reason];
  }
}

const REFUSED: Record<string, string> = {
  LOCATION_NAME_CONFLICT:
    "A Location changed while you were choosing. Review the list and create again.",
  INVALID_LOCATION_NAME: "Check the names below and create again.",
  INVALID_LOCATION_BATCH: "Check the names below and create again.",
};
const NO_ANSWER =
  "Creating may not have finished. Press Create Locations again to check safely.";
const FALLBACK = "Unable to create the Locations. Please retry.";

/** Starter Locations (#807, #953): choose a set, rename or untick its Locations, and create them in one batch. Each row
 * says whether it is new or already exists, from the tree on screen; the server makes the same call when it creates.
 * A bottom sheet on a phone. Cancel creates nothing. */
export function StarterLocationsDialog<Result>({
  sets,
  index,
  create,
  refusalCode,
  onCreated,
  onCancel,
  onTreeChanged,
  returnFocus,
}: Props<Result>) {
  const [setId, setSetId] = useState(sets[0].id);
  // Each set keeps its own edits while the collector switches between them.
  const [drafts, setDrafts] = useState<Record<string, StarterDraft[]>>(() =>
    Object.fromEntries(sets.map((set) => [set.id, draftsFor(set)]))
  );
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const retry = useRef<Attempt<NewLocation[]> | null>(null);
  const listRef = useRef<HTMLUListElement>(null);

  const rows = drafts[setId];
  const review = reviewStarter(rows, index);

  function edit(position: number, change: Partial<StarterDraft>) {
    setDrafts((previous) => ({
      ...previous,
      [setId]: previous[setId].map((draft, at) =>
        at === position ? { ...draft, ...change } : draft
      ),
    }));
    setError("");
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy) return;
    if (!review.rows.some((row) => row.kind !== "skipped"))
      return setError("Tick at least one Location.");
    if (!review.batch) {
      setError("Fix the names marked below.");
      listRef.current
        ?.querySelector<HTMLInputElement>("input[aria-invalid]")
        ?.focus();
      return;
    }
    retry.current = attemptFor(retry.current, review.batch);
    const { command, key } = retry.current;
    setBusy(true);
    setError("");
    try {
      const result = await create(command, key);
      retry.current = null;
      await onCreated(result);
    } catch (cause) {
      const code = refusalCode(cause);
      if (code === null) {
        // No answer: the Locations may or may not exist. The same key makes pressing again apply it once.
        setError(NO_ANSWER);
      } else {
        retry.current = null;
        setError(REFUSED[code] ?? FALLBACK);
        await onTreeChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  return (
    <KitLayer>
      <Dialog
        open
        onClose={() => {
          if (!busy) onCancel();
        }}
        title="Starter Locations"
        returnFocus={returnFocus}
      >
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <Segmented
            mode="choice"
            label="Starter set"
            options={sets.map((set) => ({
              value: set.id,
              label: set.label,
            }))}
            value={setId}
            onChange={(next) => {
              setSetId(next);
              setError("");
            }}
          />
          <p className="m-0 text-meta text-text-muted">
            Rename or untick any Location. Locations that already exist stay as
            they are.
          </p>
          <ul ref={listRef} className="m-0 flex list-none flex-col p-0">
            {rows.map((draft, position) => {
              const row = review.rows[position];
              const noteId = `ws-starter-note-${draft.key}`;
              const invalid = row.kind === "invalid";
              return (
                <li
                  key={`${setId}-${draft.key}`}
                  className="flex items-start gap-2 border-b border-border py-2 last:border-b-0"
                >
                  <Checkbox
                    aria-label={`Create ${draft.name.trim() || "this Location"}`}
                    checked={draft.picked}
                    disabled={busy}
                    onChange={(event) =>
                      edit(position, { picked: event.target.checked })
                    }
                  />
                  <div className="flex min-w-0 flex-1 flex-col gap-1">
                    <input
                      className={CONTROL}
                      aria-label="Location name"
                      aria-describedby={noteId}
                      aria-invalid={invalid || undefined}
                      value={draft.name}
                      maxLength={120}
                      autoComplete="off"
                      disabled={busy || !draft.picked}
                      onChange={(event) =>
                        edit(position, { name: event.target.value })
                      }
                    />
                    <p
                      id={noteId}
                      className={`m-0 flex items-start gap-1 text-meta ${invalid ? "text-danger" : "text-text-muted"}`}
                    >
                      {invalid && (
                        <Icon
                          icon={TriangleAlert}
                          size={14}
                          className="mt-px shrink-0"
                        />
                      )}
                      <span>{note(row, draft)}</span>
                    </p>
                  </div>
                </li>
              );
            })}
          </ul>
          {error && (
            <p
              role="alert"
              className="m-0 flex items-start gap-1 text-meta text-danger"
            >
              <Icon icon={TriangleAlert} size={14} className="mt-px shrink-0" />
              <span>{error}</span>
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button onClick={onCancel} disabled={busy}>
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={busy}>
              {busy ? "Creating…" : "Create Locations"}
            </Button>
          </div>
        </form>
      </Dialog>
    </KitLayer>
  );
}
