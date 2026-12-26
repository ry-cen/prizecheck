import { useEffect, useRef, useState } from "react";

// The cost route answers within the gateway's three-second budget; a slower answer becomes "unavailable".
const CLIENT_TIMEOUT_MS = 3_500;

/** What the pages read of one figure of a Deck's cost. */
export type DeckCostFigures = {
  status: "priced" | "empty" | "no_quotes" | "incomplete";
  total_copies: string | null;
  priced_copies: string | null;
  display_amount: string | null;
};
/** What the pages read of a Deck's cost: the cards in the Deck, its Deck List and what completes it. Each game's own
 * answer has these fields. */
export type DeckCost = DeckCostFigures & {
  owner_revision: number | null;
  deck_list_revision: number | null;
  settings_revision: number | null;
  deck_list_cost: DeckCostFigures;
  cost_to_complete: DeckCostFigures;
};
/** A game's own read of a Deck's cost. */
export type ReadDeckCost<Cost extends DeckCost = DeckCost> = (
  deckId: string,
  signal: AbortSignal
) => Promise<Cost>;

export type DeckCostSettled<Cost extends DeckCost = DeckCost> =
  { kind: "cost"; cost: Cost } | { kind: "unavailable" } | null;

/**
 * The Deck's cost (`/decks/{id}/cost`, through the game's own `read`), read once per Deck read: the deck builder's
 * header shows its Deck List cost and cost to complete, and Collection's Deck banner (#181) also shows its Holdings cost
 * from the same answer. null while the request is pending.
 *
 * An answer belongs to one inventory revision and one Deck List revision. An answer for the revisions drawn is
 * shown; one naming a newer revision calls `onNewerRevision` (the page reads the Deck again, which asks again);
 * one for an older revision belongs to no live request and ends as "unavailable" instead of waiting. So does a newer
 * one whose `onNewerRevision` returns a promise, once that has settled and brought no other revision.
 *
 * A page that draws the Deck's need (the deck builder's Buy missing) also passes the settings revision it read (#208):
 * the cost to complete follows the Want List counting setting, which moves neither revision above.
 *
 * A Target Format change advances the Deck List revision but not the cards, so the cost it was drawn for still stands.
 * `cardsRevision` is the revision that last changed the cards (`useCardsRevision`): only it, the Deck and the other
 * revisions start a new access, while an answer is still checked against the current `deckListRevision`. A Deck List
 * revision change alone keeps a cost already held, but restarts a request that has not answered (it could name the new
 * revision, which nothing would then read again).
 *
 * An answer is returned only for the inputs it was asked for: from the render that changes them it is null, so nothing
 * drawn from the old answer (the cheaper-versions review's switches, which are relative to the Deck as read) can be
 * used in the frame before the new request starts.
 */
export function useDeckCost<Cost extends DeckCost>(
  deckId: string,
  deckListRevision: number | null,
  ownerRevision: number | null,
  onNewerRevision: (cost: Cost) => void | Promise<void>,
  read: ReadDeckCost<Cost>,
  settingsRevision: number | null = null,
  cardsRevision: number | null = deckListRevision
): DeckCostSettled<Cost> {
  const [settled, setSettled] = useState<{
    inputs: readonly unknown[];
    value: DeckCostSettled<Cost>;
  } | null>(null);
  // The answer held and the inputs the last run asked for, so a Deck List revision change alone can keep a held cost.
  const held = useRef<DeckCostSettled<Cost>>(null);
  const asked = useRef<readonly unknown[] | null>(null);
  const latest = useRef({
    deckList: deckListRevision,
    owner: ownerRevision,
    settings: settingsRevision,
  });

  useEffect(() => {
    latest.current = {
      deckList: deckListRevision,
      owner: ownerRevision,
      settings: settingsRevision,
    };
    const inputs = [deckId, cardsRevision, ownerRevision, settingsRevision];
    const unchanged = asked.current !== null && same(inputs, asked.current);
    asked.current = inputs;
    const settle = (value: DeckCostSettled<Cost>) => {
      held.current = value;
      setSettled({ inputs, value });
    };
    // Only the Deck List revision moved (a Target Format change) and a cost is held: it still stands.
    if (unchanged && held.current?.kind === "cost") return;
    settle(null);
    if (cardsRevision === null || ownerRevision === null) return;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
    let live = true;
    read(deckId, controller.signal)
      .then((cost) => {
        if (!live) return;
        const owner = cost.owner_revision ?? null;
        const deckList = cost.deck_list_revision ?? null;
        const settings = cost.settings_revision ?? null;
        const ownerMatches = owner === null || owner === ownerRevision;
        const listMatches =
          deckList === null || deckList === latest.current.deckList;
        const settingsMatch =
          settingsRevision === null ||
          settings === null ||
          settings === settingsRevision;
        if (ownerMatches && listMatches && settingsMatch)
          settle({ kind: "cost", cost });
        else if (
          (owner !== null && owner > (latest.current.owner ?? 0)) ||
          (deckList !== null && deckList > (latest.current.deckList ?? 0)) ||
          (settingsRevision !== null &&
            settings !== null &&
            settings > (latest.current.settings ?? 0))
        ) {
          const end = () => {
            if (live) settle({ kind: "unavailable" });
          };
          void onNewerRevision(cost)?.then(end, end);
        } else settle({ kind: "unavailable" });
      })
      .catch(() => {
        if (live) settle({ kind: "unavailable" });
      })
      .finally(() => clearTimeout(timer));
    return () => {
      live = false;
      clearTimeout(timer);
      controller.abort();
    };
    // onNewerRevision and read are fresh closures on every render; only the Deck and its revisions start a new access.
  }, [
    deckId,
    deckListRevision,
    cardsRevision,
    ownerRevision,
    settingsRevision,
  ]);

  return settled &&
    same(settled.inputs, [
      deckId,
      cardsRevision,
      ownerRevision,
      settingsRevision,
    ])
    ? settled.value
    : null;
}

function same(left: readonly unknown[], right: readonly unknown[]): boolean {
  return (
    left.length === right.length &&
    left.every((input, index) => input === right[index])
  );
}

/**
 * The Deck List revision that last changed the cards: `revision` follows the Deck List, except a revision named by
 * `formatOnly` (the one a Target Format change produced), which leaves it where it was.
 */
export function useCardsRevision(
  revision: number | null,
  formatOnly: number | null
): number | null {
  const cards = useRef<number | null>(null);
  const next =
    revision === null
      ? null
      : cards.current === null ||
          (revision !== cards.current && revision !== formatOnly)
        ? revision
        : cards.current;
  // Committed after the render, so a render React discards leaves the ref as it was.
  useEffect(() => {
    cards.current = next;
  });
  return next;
}
