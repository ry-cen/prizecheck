import { useEffect, useRef, useState } from "react";
import type { WantListCounting } from "../settings_generated";
import { unpricedCopies, withoutPrice } from "./coverage";
import { READ_TIMEOUT_MS } from "./timedRead";
import type { DeckCostFigures } from "./useDeckCost";

// The Want List's cost (decklist import #210): one price access per Want List answer (GET /api/want-list/cost, ADR 0006),
// read after the page has drawn. It is shown only for the answer it names: the same scope, counting, settings and
// inventory revisions and Deck Lists digest. An answer for another state asks the page to read the Want List again,
// once; the cost of that new answer follows. Each game reads its own; the words and the rules are here.

/** The Want List answer a cost belongs to. */
export type WantListPins = {
  deck_id: string | null;
  want_list_counting: WantListCounting | null;
  settings_revision: number | null;
  owner_revision: number | null;
  deck_lists_digest: string | null;
};
/** A Want List's cost, as both games' APIs answer it. Its pins but the scope are null when nothing was captured. */
export type WantListCost = WantListPins & {
  total: DeckCostFigures;
  sections: {
    deck_id: string;
    cost: DeckCostFigures;
    lines: {
      edition_id: string;
      price_each: string | null;
      cost: DeckCostFigures;
    }[];
  }[];
  combined: { edition_id: string; cost: DeckCostFigures }[];
};

export type CostLoad<Cost extends WantListCost = WantListCost> =
  | { kind: "checking" }
  | { kind: "ready"; cost: Cost }
  | { kind: "unavailable" };

export const CHECKING = { kind: "checking" } as const;

/** Whether a cost answer belongs to the Want List answer on the page. */
const answers = (cost: WantListPins, list: WantListPins) =>
  cost.deck_id === list.deck_id &&
  cost.want_list_counting === list.want_list_counting &&
  cost.settings_revision === list.settings_revision &&
  cost.owner_revision === list.owner_revision &&
  cost.deck_lists_digest === list.deck_lists_digest;

/**
 * Reads the cost of `list` once per Want List answer. `onChanged` reads the Want List again when the cost was captured
 * at another state; if the next cost doesn't match either, the cost is unavailable rather than asked for again.
 */
export function useWantListCost<List, Cost extends WantListCost>({
  list,
  pins,
  read,
  onChanged,
}: {
  list: List | null;
  pins: (list: List) => WantListPins;
  read: (deckId: string | null, signal: AbortSignal) => Promise<Cost>;
  onChanged: () => void;
}): CostLoad<Cost> {
  const [state, setState] = useState<{ list: List; load: CostLoad<Cost> }>();
  // The Deck scope a re-read was asked for; a re-read for another scope is not this one's.
  const reread = useRef<string | null | false>(false);
  useEffect(() => {
    if (!list) return;
    const shown = pins(list);
    if (reread.current !== false && reread.current !== shown.deck_id)
      reread.current = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), READ_TIMEOUT_MS);
    // A replaced list's read decides nothing, even one that answers after it is aborted.
    let live = true;
    let answered = false;
    const settle = (load: CostLoad<Cost>) => setState({ list, load });
    read(shown.deck_id, controller.signal)
      .then((cost) => {
        if (!live) return;
        answered = true;
        // Nothing was captured (an exhausted budget or a failed capture): the total says so, with no figures.
        if (cost.owner_revision === null || answers(cost, shown)) {
          reread.current = false;
          settle({ kind: "ready", cost });
        } else if (reread.current === false) {
          reread.current = shown.deck_id;
          onChanged();
        } else settle({ kind: "unavailable" });
      })
      .catch(() => {
        if (!live) return;
        answered = true;
        reread.current = false;
        settle({ kind: "unavailable" });
      })
      .finally(() => clearTimeout(timer));
    return () => {
      live = false;
      // A list replaced before its cost answered was not replaced by the re-read, so the next one has its own.
      if (!answered) reread.current = false;
      clearTimeout(timer);
      controller.abort();
    };
    // The callbacks are fresh closures on every render; only a new Want List answer starts a new access.
  }, [list]);
  // A cost read for an earlier answer is never shown against a later one.
  return state && list && state.list === list ? state.load : CHECKING;
}

/**
 * One figure as a line, a section or a combined row reads it: "$0.50", "$0.75 + 1 unpriced" when some copies have no
 * price (never counted as $0), "No price" when none has, "Price unavailable" when the prices couldn't be read in time.
 */
export function costText(figure: DeckCostFigures): string {
  switch (figure.status) {
    case "priced": {
      const unpriced = unpricedCopies(figure);
      return unpriced === "0"
        ? figure.display_amount!
        : `${figure.display_amount} + ${unpriced} unpriced`;
    }
    case "empty":
      return figure.display_amount ?? "$0.00";
    case "no_quotes":
      return "No price";
    default:
      return "Price unavailable";
  }
}

const ready = (load: CostLoad) => (load.kind === "ready" ? load.cost : null);

/** A section's cost beside "N cards to get"; nothing for a Deck that needs nothing, or before the cost arrives. */
export function SectionCost({
  load,
  deckId,
}: {
  load: CostLoad;
  deckId: string;
}) {
  const figure = ready(load)?.sections.find(
    (section) => section.deck_id === deckId
  )?.cost;
  if (!figure || figure.status === "empty") return null;
  return (
    <span className="text-meta tabular-nums text-text-muted">
      {costText(figure)}
    </span>
  );
}

/** A line's cost and its price each ("$0.50 · $0.25 each"), or "No price". */
export function LineCost({
  load,
  deckId,
  editionId,
}: {
  load: CostLoad;
  deckId: string;
  editionId: string;
}) {
  const line = ready(load)
    ?.sections.find((section) => section.deck_id === deckId)
    ?.lines.find((item) => item.edition_id === editionId);
  if (!line) return null;
  const parts = [costText(line.cost)];
  if (line.price_each) parts.push(`${line.price_each} each`);
  return (
    <p className="m-0 text-meta tabular-nums text-text-muted wrap-anywhere">
      {parts.join(" · ")}
    </p>
  );
}

/** A combined row's cost. */
export function RowCost({
  load,
  editionId,
}: {
  load: CostLoad;
  editionId: string;
}) {
  const row = ready(load)?.combined.find(
    (item) => item.edition_id === editionId
  );
  if (!row) return null;
  return (
    <span className="shrink-0 text-meta tabular-nums text-text-muted">
      {costText(row.cost)}
    </span>
  );
}

/** " · $19.30" (or " · $19.30 + 2 unpriced") for the combined total's title, once its cost is priced. */
export function totalCostSuffix(load: CostLoad): string {
  const cost = ready(load);
  return cost && cost.total.status === "priced"
    ? ` · ${costText(cost.total)}`
    : "";
}

/**
 * The summary's estimated cost and how many cards are priced (spec "The Want List page"). Unpriced cards are reported
 * on their own line and never counted as $0.
 */
export function CostSummary({
  load,
  compact = false,
}: {
  load: CostLoad;
  compact?: boolean;
}) {
  let value = "Checking prices…";
  const notes: string[] = [];
  if (load.kind === "unavailable") {
    value = "Price unavailable";
  } else if (load.kind === "ready") {
    const total = load.cost.total;
    const copies = total.total_copies ?? "0";
    if (total.status === "empty") {
      value = total.display_amount ?? "$0.00";
      notes.push("Nothing to buy");
    } else if (total.status === "no_quotes") {
      value = "Price unavailable";
      notes.push(`0/${copies} cards priced`);
    } else if (total.status === "priced") {
      value = total.display_amount!;
      notes.push(`${total.priced_copies}/${copies} cards priced`);
      const unpriced = unpricedCopies(total);
      if (unpriced !== "0")
        notes.push(`${withoutPrice(unpriced)}, not counted`);
    } else {
      value = "Price unavailable";
    }
  }
  return (
    <p
      className={`m-0 flex min-w-0 max-w-full ${compact ? "flex-row flex-wrap items-baseline gap-x-2" : "flex-col"}`}
    >
      <span className="text-meta text-text-muted">Estimated Cost</span>
      <span
        className={`${compact ? "text-body" : "text-heading"} font-semibold tabular-nums wrap-anywhere`}
      >
        {value}
      </span>
      {notes.map((note) => (
        <span key={note} className="text-meta tabular-nums text-text-muted">
          {note}
        </span>
      ))}
    </p>
  );
}
