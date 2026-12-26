import { createContext, useContext, useEffect, useState } from "react";
import { figureText } from "../../prices/DeckCostLine";
import { timedRead } from "../../prices/timedRead";
import {
  useDeckCost,
  type DeckCost,
  type DeckCostFigures,
  type DeckCostSettled,
  type ReadDeckCost,
} from "../../prices/useDeckCost";
import type { DeckEdits } from "./deckEdits";
import type { DeckIndex, DeckReader, DeckSummary } from "./decks";
import { getRiftboundDeckCost } from "./prices_generated";
import { ZERO } from "./quantity";

/** Reads a Riftbound Deck's cost, from its API unless the page provides another: the fixture app does, since it makes no
 * requests. */
export const RiftboundDeckCost =
  createContext<ReadDeckCost>(getRiftboundDeckCost);

/**
 * The deck builder's cost, for the Deck List as it is saved: read while the Deck is `shown`, and again whenever its
 * revision changes. Like the Standard result, it is being checked while an edit is on its way. A change waiting for
 * Retry leaves it unavailable, and a Deck that doesn't exist yet or any more has none (undefined).
 *
 * `counting` is the settings revision of the Deck's own Want List, once read. The cost to complete follows the same
 * setting, so a cost read at an older one is read again.
 */
export function useEditorCost({
  edits,
  reader,
  shown,
  counting,
}: {
  edits: DeckEdits;
  reader: Pick<DeckReader, "deck">;
  shown: boolean;
  counting: number | undefined;
}): DeckCostSettled | undefined {
  const { location, listRevision, ownerRevision } = edits.detail;
  const exists = !!location.id && !edits.gone;
  const active = exists && shown && !edits.busy;
  const [settings, setSettings] = useState<number | null>(null);
  const cost = useDeckCost(
    location.id,
    active ? listRevision : null,
    active ? ownerRevision : null,
    async ({ settings_revision: setting }: DeckCost) => {
      if (settings !== null && setting !== null && setting > settings)
        return setSettings(setting);
      // The Deck changed elsewhere. Reading it brings the page to the new revision, whose cost is read anew.
      const fresh = await edits.withCover(
        reader.deck(location.id, new AbortController().signal)
      );
      // Copies may have moved here since it was sent, and a newer read may already be on the page.
      if (fresh && fresh.ownerRevision >= edits.detail.ownerRevision)
        edits.acceptRead(fresh);
    },
    useContext(RiftboundDeckCost),
    settings
  );
  const read = cost?.kind === "cost" ? cost.cost.settings_revision : null;
  if (read !== null && counting !== undefined && counting > read)
    setSettings(counting);
  if (!exists) return undefined;
  return edits.canRetry ? { kind: "unavailable" } : cost;
}

// The Decks list reads AT_ONCE costs at a time, top first. Each has its own deadline from when it is sent (timedRead).
const AT_ONCE = 2;
type Costs = ReadonlyMap<string, DeckCostFigures | undefined>;
const NONE: Costs = new Map();

/**
 * What it costs to complete each Deck of `index`, the Decks list as it was last read: undefined while there is none, or
 * while it is read again. A Deck List change moves no owner revision, so a cost is asked for only after the listing it
 * belongs to, and a new listing drops every earlier one. Returns each Deck's words; an empty Deck has none (null).
 */
export function useCostsToComplete(index: DeckIndex | undefined) {
  const read = useContext(RiftboundDeckCost);
  const [answered, setAnswered] = useState<{ index?: DeckIndex; costs: Costs }>(
    { costs: NONE }
  );
  useEffect(() => {
    if (!index) return;
    const controller = new AbortController();
    const waiting = index.decks.filter((deck) => deck.cardCount !== ZERO);
    async function work(listing: DeckIndex) {
      for (let deck = waiting.shift(); deck; deck = waiting.shift()) {
        const { id } = deck;
        const figures = await timedRead(
          (signal) => read(id, signal),
          controller.signal
        ).then(
          (cost) =>
            cost.owner_revision !== null &&
            cost.owner_revision < listing.ownerRevision
              ? undefined
              : cost.cost_to_complete,
          () => undefined
        );
        if (controller.signal.aborted) return;
        setAnswered((previous) => ({
          index: listing,
          costs: new Map(
            previous.index === listing ? previous.costs : NONE
          ).set(id, figures),
        }));
      }
    }
    for (let n = 0; n < AT_ONCE; n++) void work(index);
    return () => controller.abort();
  }, [index, read]);
  const costs = index && answered.index === index ? answered.costs : NONE;
  return (deck: DeckSummary): string | null =>
    deck.cardCount === ZERO
      ? null
      : costs.has(deck.id)
        ? figureText(costs.get(deck.id), "to complete")
        : "Checking prices…";
}
