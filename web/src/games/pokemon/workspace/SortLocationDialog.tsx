import React, { useCallback, useEffect, useRef, useState } from "react";
import { TriangleAlert } from "lucide-react";
import type { Attempt } from "../../../commands/attempt";
import {
  getCollectionHoldings,
  type CardCategory,
  type CollectionHoldingView,
  type ElementalType,
  type TrainerType,
} from "../collection_generated";
import { HoldingError } from "../../../holdings_generated";
import {
  LocationError,
  type NewLocation,
  type TreeLocation,
} from "../../../location_generated";
import { createLocations, getLocationTree } from "../location_generated";
import {
  MoveError,
  type MoveResult,
  type SortItem,
} from "../../../moves_generated";
import { sortHoldings } from "../moves_generated";
import { READY_MADE_SETUPS, type PileCondition } from "../sorting/setup";
import { getSortingStanding } from "../sorting_generated";
import { Button } from "../../../ui/Button";
import { Checkbox } from "../../../ui/Checkbox";
import { CONTROL } from "../../../ui/control";
import { Dialog } from "../../../ui/Dialog";
import { Icon } from "../../../ui/Icon";
import { Select } from "../../../ui/Select";
import { KitLayer } from "../../../workspace/KitLayer";
import {
  indexLocations,
  type LocationIndex,
} from "../../../workspace/locationTree";
import { casefold } from "../../../workspace/locationNames";
import { plural } from "./manageLocationsModel";
import {
  BATCH_LIMIT,
  defaultChoices,
  leafChoices,
  parentChoices,
  parseRemembered,
  planSort,
  SORT_ITEM_LIMIT,
  type PileChoice,
  type PileProblem,
  type PileReview,
  type RememberedSetup,
  type SortCard,
} from "./sortLocation";

/** What a sort did, for Collection's toast. */
export type Sorted = {
  result: MoveResult;
  /** Copies that moved to a Pile for Deck need: the toast offers the Decks, where each Deck's Pick List is. */
  deckNeed: number;
};

type Props = {
  userId: string;
  source: TreeLocation;
  index: LocationIndex<TreeLocation>;
  /** The newest owner revision Collection has seen: when it passes the one the Piles were drawn from, they are read
   * again. */
  latestRevision: number | null;
  onSorted: (sorted: Sorted) => void | Promise<void>;
  onCancel: () => void;
  onTreeChanged: () => void | Promise<void>;
  returnFocus: React.RefObject<HTMLElement | null>;
};

const rememberedKey = (userId: string) =>
  `prizecheck:pokemon:sorting-setup:${userId}`;

function loadRemembered(userId: string): RememberedSetup | null {
  try {
    const raw = localStorage.getItem(rememberedKey(userId));
    return raw ? parseRemembered(JSON.parse(raw)) : null;
  } catch {
    return null;
  }
}

function saveRemembered(userId: string, remembered: RememberedSetup) {
  try {
    localStorage.setItem(rememberedKey(userId), JSON.stringify(remembered));
  } catch {
    /* A device that can't store it starts from the first setup next time. */
  }
}

/** Thrown when the pages kept naming different owner revisions: the Collection is changing as it is read. */
class Changing extends Error {}

/** Every Holding in the source and its standing, read until every page names one owner revision. */
async function readSource(
  locationId: string
): Promise<{ revision: number; cards: SortCard[] }> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const revisions = new Set<number>();
    const holdings: CollectionHoldingView[] = [];
    let cursor: string | undefined;
    try {
      do {
        const page = await getCollectionHoldings(
          { location_id: locationId, sort: "set-asc" },
          cursor
        );
        revisions.add(page.owner_revision);
        holdings.push(...page.holdings);
        cursor = page.next_cursor ?? undefined;
      } while (cursor !== undefined);
    } catch (error) {
      if (error instanceof HoldingError && error.status === 409) continue;
      throw error;
    }
    const standing = new Map<
      string,
      { owned_outside: string; deck_need: string; price_cents: string | null }
    >();
    let next: string | null = null;
    do {
      const page = await getSortingStanding({
        location_id: locationId,
        cursor: next,
      });
      revisions.add(page.owner_revision);
      for (const entry of page.editions) standing.set(entry.edition_id, entry);
      next = page.next_cursor;
    } while (next !== null);
    if (revisions.size !== 1) continue;
    return {
      revision: [...revisions][0],
      cards: holdings
        .filter((holding) => holding.location_id === locationId)
        .map((holding) => {
          const facts = standing.get(holding.edition_id);
          return {
            editionId: holding.edition_id,
            version: holding.version,
            copies: Number(holding.quantity),
            setName: holding.set_name,
            imageUrl: holding.image_url,
            facts: {
              set_id: holding.set_id,
              category: holding.category as CardCategory | null,
              elemental_types: holding.elemental_types as ElementalType[],
              trainer_type: holding.trainer_type as TrainerType | null,
            },
            standing: {
              owned_outside: Number(facts?.owned_outside ?? 0),
              deck_need: Number(facts?.deck_need ?? 0),
              price_cents:
                facts?.price_cents == null ? null : Number(facts.price_cents),
            },
          };
        }),
    };
  }
  throw new Changing();
}

const CATEGORY: Record<CardCategory, string> = {
  Pokemon: "Pokémon",
  Trainer: "Trainers",
  Energy: "Energy",
};

const dollars = (cents: number) =>
  `$${cents % 100 === 0 ? cents / 100 : (cents / 100).toFixed(2)}`;

/** What a Pile takes, in the collector's words. */
function pileLabel(condition: PileCondition): string {
  switch (condition.kind) {
    case "deck_need":
      return "Needed by a Deck";
    case "beyond":
      return `Copies Beyond ${condition.keep}`;
    case "price_at_least":
      return `Price at Least ${dollars(condition.cents)}`;
    case "category":
      return [
        CATEGORY[condition.category],
        condition.elemental_type,
        condition.trainer_type,
      ]
        .filter(Boolean)
        .join(" · ");
    case "set":
      return "Chosen Sets";
    case "each_set":
      return "One Location per Set";
    case "other":
      return "Every Other Card";
  }
}

const PROBLEM: Record<PileProblem, string> = {
  name: "Enter a name of 1 to 120 characters.",
  gone: "This Location no longer exists. Choose another.",
  deck: "A Deck has this name. Choose another Location.",
  folder:
    "This Location holds other Locations, so it can't hold cards. Choose another.",
  stocked:
    "This Location holds cards, so set Locations can't go inside it. Choose another.",
  taken: "Another Pile sends cards here. Choose another Location for the sets.",
  "set-folder":
    "A Location for one of these sets can't hold cards. Choose another.",
};

const cards = (count: number) => plural(count, "card", "cards");

/** The line under a Pile: where its cards go, or why they can't. `existing` names the Location a New Location… name
 * turned out to match. */
function note(
  review: PileReview,
  sourceName: string,
  existing: string | null
): string {
  const { state } = review;
  switch (state.kind) {
    case "skipped":
      return `Not sorted. Stays in ${sourceName}.`;
    case "stays":
      return `Stays in ${sourceName}.`;
    case "invalid":
      return PROBLEM[state.problem];
    case "moves":
      if (existing)
        return review.sets > 0
          ? `${existing} already exists. One Location for each of ${plural(review.sets, "set", "sets")} goes inside it.`
          : `${existing} already exists. Cards go there.`;
      if (review.sets > 0)
        return `One Location for each of ${plural(review.sets, "set", "sets")}${state.created ? ", in a new Location" : ""}.`;
      return state.created ? "New Location." : "";
  }
}

const SORT_REFUSED: Record<string, string> = {
  STALE_HOLDING:
    "Some cards here changed since the Piles were drawn. Nothing moved. Check the Piles and sort again.",
  INSUFFICIENT_QUANTITY:
    "Some cards here changed since the Piles were drawn. Nothing moved. Check the Piles and sort again.",
  QUANTITY_OVERFLOW:
    "A Location can't hold that many copies of a card. Nothing moved.",
};
const LOCATION_CHANGED =
  "A Location changed while you were choosing. Nothing moved. Check the Piles and sort again.";
const NO_ANSWER =
  "Sorting may not have finished. Press Sort again to check safely.";
const CHANGING = "Your collection is changing. Try again in a moment.";
const UNAVAILABLE = "Unable to read the cards here. Please retry.";

/** A sort sent with no answer yet: pressing Sort again sends it unchanged under its key, so the server applies it once
 * and answers with the first outcome and its Undo. */
type Held = {
  attempt: Attempt<{ source: string; items: SortItem[] }>;
  deckNeed: number;
  remember: RememberedSetup;
};

type Read =
  | { state: "loading" }
  | { state: "ready"; revision: number; cards: SortCard[] }
  | { state: "failed"; message: string };

/** Sort Unsorted, or Sort this Location (#808): choose a ready-made Sorting Setup, see each Pile's cards and Location,
 * change a Pile's Location or untick it, and move every Pile in one sort with one Undo. Missing Locations are created
 * first. A bottom sheet on a phone. */
export function SortLocationDialog({
  userId,
  source,
  index,
  latestRevision,
  onSorted,
  onCancel,
  onTreeChanged,
  returnFocus,
}: Props) {
  const [remembered] = useState(() => loadRemembered(userId));
  const [setupName, setSetupName] = useState(
    remembered?.setup ?? READY_MADE_SETUPS[0].name
  );
  // Each setup keeps its own choices while the collector switches between them.
  const [choices, setChoices] = useState(() =>
    Object.fromEntries(
      READY_MADE_SETUPS.map((setup) => {
        const start = defaultChoices(setup);
        // A remembered Location that is gone falls back to the one the setup names.
        return [
          setup.name,
          setup.name === remembered?.setup
            ? remembered.choices.map((choice, at) =>
                "id" in choice.target && !index.byId.has(choice.target.id)
                  ? { ...choice, target: start[at].target }
                  : choice
              )
            : start,
        ];
      })
    )
  );
  const [read, setRead] = useState<Read>({ state: "loading" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [held, setHeld] = useState<Held | null>(null);
  // Piles, by setup and Pile, whose picker the collector set to New Location…: they show the name box, even when its
  // name matches an existing Location.
  const [naming, setNaming] = useState<ReadonlySet<string>>(() => new Set());
  // Piles whose name box opened empty and hasn't been typed in: they wait to show the name problem until the collector
  // types or presses Sort.
  const [quiet, setQuiet] = useState<ReadonlySet<string>>(() => new Set());
  const generation = useRef(0);

  const reload = useCallback(async () => {
    const id = ++generation.current;
    setRead({ state: "loading" });
    try {
      const next = await readSource(source.id);
      if (id === generation.current) setRead({ state: "ready", ...next });
    } catch (cause) {
      if (id === generation.current)
        setRead({
          state: "failed",
          message: cause instanceof Changing ? CHANGING : UNAVAILABLE,
        });
    }
  }, [source.id]);
  useEffect(() => {
    void reload();
  }, [reload]);
  // A change elsewhere draws the Piles again from a fresh read before the collector can sort. Not while a sort is held:
  // it may have applied, and the next press must send it unchanged to learn its outcome.
  const revision = read.state === "ready" ? read.revision : null;
  useEffect(() => {
    if (
      !busy &&
      held === null &&
      revision !== null &&
      latestRevision !== null &&
      latestRevision > revision
    )
      void reload();
  }, [busy, held, revision, latestRevision, reload]);

  const setup = READY_MADE_SETUPS.find((entry) => entry.name === setupName)!;
  const mine = choices[setupName];
  const plan =
    read.state === "ready"
      ? planSort(setup, mine, read.cards, source.id, index)
      : null;

  function choose(at: number, change: Partial<PileChoice>) {
    setChoices((previous) => ({
      ...previous,
      [setupName]: previous[setupName].map((choice, position) =>
        position === at ? { ...choice, ...change } : choice
      ),
    }));
    setError("");
  }

  /** Creates the plan's missing Locations, batch by batch, and returns each one's id by key. */
  async function createMissing(): Promise<Map<string, string>> {
    const ids = new Map<string, string>();
    let tree = index;
    for (let at = 0; at < plan!.create.length; at += BATCH_LIMIT) {
      const batch = plan!.create.slice(at, at + BATCH_LIMIT);
      const here = new Set(batch.map((entry) => entry.key));
      // A parent from an earlier batch changed when it got its first child: send its version now.
      if (at > 0) tree = indexLocations((await getLocationTree()).locations);
      const locations = batch.map((entry): NewLocation => {
        const { key, name, parent } = entry;
        if (!parent) return { key, name };
        if ("key" in parent && here.has(parent.key))
          return { key, name, parent_key: parent.key };
        const parentId = "id" in parent ? parent.id : ids.get(parent.key)!;
        return {
          key,
          name,
          parent_id: parentId,
          parent_version: tree.byId.get(parentId)?.version,
        };
      });
      const answer = await createLocations({
        locations,
        idempotency_key: crypto.randomUUID(),
      });
      for (const entry of answer.locations)
        ids.set(entry.key, entry.location.id);
    }
    return ids;
  }

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (busy || !plan) return;
    if (!held && !plan.ready) {
      setQuiet(new Set());
      return setError("Fix the Piles marked below.");
    }
    setBusy(true);
    setError("");
    let sending = held;
    let created = false;
    try {
      if (!sending) {
        const ids = await createMissing();
        created = ids.size > 0;
        const items = plan.items.map((item): SortItem => ({
          edition_id: item.editionId,
          expected_version: item.version,
          quantity: String(item.quantity),
          destination_id: "id" in item.to ? item.to.id : ids.get(item.to.key)!,
        }));
        sending = {
          attempt: {
            command: { source: source.id, items },
            key: crypto.randomUUID(),
          },
          deckNeed: plan.deckNeed,
          remember: {
            setup: setupName,
            choices: mine.map((choice, at) => {
              const state = plan.piles[at].state;
              if (state.kind !== "moves") return choice;
              const id =
                "id" in state.dest ? state.dest.id : ids.get(state.dest.key);
              return id ? { ...choice, target: { id } } : choice;
            }),
          },
        };
      }
      const { command, key } = sending.attempt;
      const result = await sortHoldings(command.source, command.items, key);
      setHeld(null);
      saveRemembered(userId, sending.remember);
      await onSorted({ result, deckNeed: sending.deckNeed });
    } catch (cause) {
      if (cause instanceof LocationError && cause.status < 500) {
        setError(LOCATION_CHANGED);
        await onTreeChanged();
      } else if (cause instanceof MoveError && cause.status < 500) {
        setHeld(null);
        setError(SORT_REFUSED[cause.code] ?? LOCATION_CHANGED);
        await onTreeChanged();
        await reload();
      } else {
        // No answer: the cards may or may not have moved. Pressing again sends the same sort under the same key.
        setHeld(sending);
        setError(NO_ANSWER);
        if (created) await onTreeChanged();
      }
    } finally {
      setBusy(false);
    }
  }

  const leaves = leafChoices(index);
  const parents = parentChoices(index);
  // A held sort keeps the Piles as they were sent.
  const locked = busy || held !== null;

  return (
    <KitLayer>
      <Dialog
        open
        onClose={() => {
          if (!busy) onCancel();
        }}
        title={`Sort ${source.name}`}
        returnFocus={returnFocus}
      >
        <form className="flex flex-col gap-4" onSubmit={submit} noValidate>
          <Select
            label="Sorting Setup"
            value={setupName}
            disabled={locked}
            onChange={(event) => {
              setSetupName(event.target.value);
              setError("");
            }}
          >
            {READY_MADE_SETUPS.map((entry) => (
              <option key={entry.name} value={entry.name}>
                {entry.name}
              </option>
            ))}
          </Select>
          {read.state === "loading" && (
            <p role="status" className="m-0 text-meta text-text-muted">
              Reading your cards…
            </p>
          )}
          {read.state === "failed" && (
            <div role="alert" className="flex flex-col items-start gap-2">
              <p className="m-0 text-meta">{read.message}</p>
              <Button onClick={() => void reload()}>Retry</Button>
            </div>
          )}
          {plan && (
            <ul aria-label="Piles" className="m-0 flex list-none flex-col p-0">
              {setup.piles.map((pile, at) => {
                const review = plan.piles[at];
                const choice = mine[at];
                const label = `${pile.mark} · ${pileLabel(pile.condition)}`;
                const sets = pile.condition.kind === "each_set";
                const options = sets ? parents : leaves;
                const target = choice.target;
                const pileKey = `${setupName}/${at}`;
                const value = naming.has(pileKey)
                  ? "new"
                  : "id" in target
                    ? target.id
                    : (options.find(
                        (node) =>
                          node.parent_id === null &&
                          casefold(node.name) === casefold(target.name.trim())
                      )?.id ?? "new");
                const hushed =
                  review.state.kind === "invalid" && quiet.has(pileKey);
                const invalid = review.state.kind === "invalid" && !hushed;
                const noteId = `ws-sort-note-${pile.mark}`;
                const existing =
                  naming.has(pileKey) &&
                  review.state.kind === "moves" &&
                  "id" in review.state.dest
                    ? (index.byId.get(review.state.dest.id)?.name ?? null)
                    : null;
                const line = hushed ? "" : note(review, source.name, existing);
                return (
                  <li
                    key={`${setupName}-${pile.mark}`}
                    className="flex items-start gap-2 border-b border-border py-3 last:border-b-0"
                  >
                    <Checkbox
                      aria-label={`Sort Pile ${pile.mark}`}
                      checked={choice.picked}
                      disabled={locked}
                      onChange={(event) =>
                        choose(at, { picked: event.target.checked })
                      }
                    />
                    <div className="flex min-w-0 flex-1 flex-col gap-2">
                      <p className="m-0 flex flex-wrap items-baseline gap-x-2">
                        <span className="font-semibold">{label}</span>
                        <span className="text-meta text-text-muted tabular-nums">
                          {cards(review.copies)}
                        </span>
                      </p>
                      {review.images.length > 0 && (
                        <span aria-hidden="true" className="flex gap-1">
                          {review.images.map((url) => (
                            <img
                              key={url}
                              src={url}
                              alt=""
                              loading="lazy"
                              decoding="async"
                              className="block aspect-[63/88] w-10 rounded-sm bg-surface-raised object-cover"
                            />
                          ))}
                        </span>
                      )}
                      <Select
                        label={sets ? "Set Locations Go In" : "Location"}
                        aria-label={`Pile ${pile.mark} ${sets ? "Set Locations Go In" : "Location"}`}
                        value={value}
                        disabled={locked || !choice.picked}
                        aria-describedby={line ? noteId : undefined}
                        onChange={(event) => {
                          const fresh = event.target.value === "new";
                          const mark = (previous: ReadonlySet<string>) => {
                            const next = new Set(previous);
                            if (fresh) next.add(pileKey);
                            else next.delete(pileKey);
                            return next;
                          };
                          setNaming(mark);
                          setQuiet(mark);
                          choose(at, {
                            target: fresh
                              ? { name: "" }
                              : { id: event.target.value },
                          });
                        }}
                      >
                        {options.map((node) => (
                          <option key={node.id} value={node.id}>
                            {index.path(node.id)}
                          </option>
                        ))}
                        <option value="new">New Location…</option>
                      </Select>
                      {value === "new" && "name" in target && (
                        <input
                          className={CONTROL}
                          aria-label={`New Location for Pile ${pile.mark}`}
                          aria-invalid={invalid || undefined}
                          value={target.name}
                          maxLength={120}
                          autoComplete="off"
                          disabled={locked || !choice.picked}
                          onChange={(event) => {
                            setQuiet((previous) => {
                              const next = new Set(previous);
                              next.delete(pileKey);
                              return next;
                            });
                            choose(at, {
                              target: { name: event.target.value },
                            });
                          }}
                        />
                      )}
                      {line && (
                        <p
                          id={noteId}
                          className={`m-0 flex items-start gap-1 text-meta ${invalid && choice.picked ? "text-danger" : "text-text-muted"}`}
                        >
                          {invalid && (
                            <Icon
                              icon={TriangleAlert}
                              size={14}
                              className="mt-px shrink-0"
                            />
                          )}
                          <span>{line}</span>
                        </p>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
          {plan && plan.left > 0 && (
            <p className="m-0 text-meta">
              One sort moves up to {SORT_ITEM_LIMIT} different cards and
              Locations. This one moves {cards(plan.moving)}; sort again for the
              other {cards(plan.left)}.
            </p>
          )}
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
            <Button
              type="submit"
              variant="primary"
              disabled={busy || !plan || plan.moving === 0}
            >
              {busy
                ? "Sorting…"
                : `Sort ${plural(plan?.moving ?? 0, "Card", "Cards")}`}
            </Button>
          </div>
        </form>
      </Dialog>
    </KitLayer>
  );
}
