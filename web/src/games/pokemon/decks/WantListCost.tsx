import { createContext, useContext, useEffect, useRef, useState } from "react";
import type { DeckCostFigures } from "../prices_generated";
import type { WantList, WantListSection } from "../want_list_generated";
import { CheaperVersionsOffer } from "./CheaperVersions";
import {
  savingText,
  switchChanges,
  switchedMessage,
} from "./cheaperVersionsModel";
import type { WantListSwap } from "./useWantListSwap";
import {
  getWantListCost,
  type WantListCost,
} from "../want_list_cost_generated";

// The Want List's cost (decklist import #210): one price access per Want List answer (GET /api/want-list/cost, ADR 0006),
// read after the page has drawn. It is shown only for the answer it names: the same scope, counting, settings and
// inventory revisions and Deck Lists digest. An answer for another state asks the page to read the Want List again,
// once; the cost of that new answer follows.
const CLIENT_TIMEOUT_MS = 3_500;

export type CostLoad =
  | { kind: "checking" }
  | { kind: "ready"; cost: WantListCost }
  | { kind: "unavailable" };

const CHECKING: CostLoad = { kind: "checking" };

/** Whether a cost answer belongs to the Want List answer on the page. */
function answers(cost: WantListCost, list: WantList): boolean {
  return (
    cost.deck_id === list.deck_id &&
    cost.want_list_counting === list.want_list_counting &&
    cost.settings_revision === list.settings_revision &&
    cost.owner_revision === list.owner_revision &&
    cost.deck_lists_digest === list.deck_lists_digest
  );
}

/**
 * Reads the cost of `list` once per Want List answer. `onChanged` reads the Want List again when the cost was captured
 * at another state; if the next cost doesn't match either, the cost is unavailable rather than asked for again.
 */
export function useWantListCost(
  list: WantList | null,
  onChanged: () => void,
  /** Also read what cheaper versions save (#794): only the Want List page shows it. */
  cheaper = false
): CostLoad {
  const [state, setState] = useState<{ list: WantList; load: CostLoad }>();
  // The Deck scope a re-read was asked for; a re-read for another scope is not this one's.
  const reread = useRef<string | null | false>(false);
  useEffect(() => {
    if (!list) return;
    if (reread.current !== false && reread.current !== list.deck_id)
      reread.current = false;
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), CLIENT_TIMEOUT_MS);
    let live = true;
    const settle = (load: CostLoad) => {
      if (live) setState({ list, load });
    };
    getWantListCost(list.deck_id, controller.signal, cheaper)
      .then((cost) => {
        // Nothing was captured (an exhausted budget or a failed capture): the total says so, with no figures.
        if (cost.owner_revision === null || answers(cost, list)) {
          reread.current = false;
          settle({ kind: "ready", cost });
        } else if (reread.current === false) {
          reread.current = list.deck_id;
          if (live) onChanged();
        } else settle({ kind: "unavailable" });
      })
      .catch(() => {
        reread.current = false;
        settle({ kind: "unavailable" });
      })
      .finally(() => clearTimeout(timer));
    return () => {
      live = false;
      clearTimeout(timer);
      controller.abort();
    };
    // onChanged is a fresh closure on every render; only a new Want List answer starts a new access.
  }, [list]);
  // A cost read for an earlier answer is never shown against a later one.
  return state && list && state.list === list ? state.load : CHECKING;
}

/** The page's cost, for the pieces inside the Want List view. */
export const WantListCostContext = createContext<CostLoad>(CHECKING);

const plural = (count: string, word: string) =>
  `${count} ${word}${count === "1" ? "" : "s"}`;

function unpricedOf(figure: DeckCostFigures): string {
  return (
    BigInt(figure.total_copies ?? "0") - BigInt(figure.priced_copies ?? "0")
  ).toString();
}

/**
 * One figure as a line, a section or a combined row reads it: "$0.50", "$0.75 + 1 unpriced" when some copies have no
 * price (never counted as $0), "No price" when none has, "Price unavailable" when the prices couldn't be read in time.
 */
export function costText(figure: DeckCostFigures): string {
  switch (figure.status) {
    case "priced": {
      const unpriced = unpricedOf(figure);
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

function useReady(): WantListCost | null {
  const load = useContext(WantListCostContext);
  return load.kind === "ready" ? load.cost : null;
}

/** A section's cost beside "N cards to get"; nothing for a Deck that needs nothing, or before the cost arrives. */
export function SectionCost({ deckId }: { deckId: string }) {
  const cost = useReady();
  const figure = cost?.sections.find(
    (section) => section.deck_id === deckId
  )?.cost;
  if (!figure || figure.status === "empty") return null;
  return (
    <span className="text-meta tabular-nums text-text-muted">
      {costText(figure)}
    </span>
  );
}

/**
 * A Deck's "Save $X with cheaper versions" and its Use cheaper versions action (#794): the switches go to the
 * section's Deck in one batch, with Undo in a toast, as Swap does.
 */
export function SectionCheaper({
  section,
  swap,
  named = false,
}: {
  section: WantListSection;
  swap: WantListSwap;
  /** Name the Deck on the button, where several Decks' sections share the page. */
  named?: boolean;
}) {
  const cost = useReady();
  const cheaper = cost?.sections.find(
    (entry) => entry.deck_id === section.deck_id
  )?.cheaper_versions;
  return (
    <CheaperVersionsOffer
      cheaper={cheaper}
      coverage="unpriced"
      deckName={named ? section.name : undefined}
      busy={swap.busy}
      onApply={(lines) =>
        swap.apply(
          section,
          switchChanges(lines),
          switchedMessage(lines, section.name)
        )
      }
    />
  );
}

/** The combined total's "Save $X with cheaper versions" (#794); each Deck's section offers its own switches. */
export function TotalCheaper() {
  const text = savingText(useReady()?.cheaper_total, "unpriced");
  if (!text) return null;
  return (
    <p className="m-0 text-meta tabular-nums text-text-muted wrap-anywhere">
      {text}
    </p>
  );
}

/**
 * A line's cost and its price each, under its "N of M" ("$0.50 · $0.25 each"), or "No price". It sits in the line's
 * right-hand column on a desktop and below the line on a phone.
 */
export function LineCost({
  compact = false,
  deckId,
  editionId,
}: {
  compact?: boolean;
  deckId: string;
  editionId: string;
}) {
  const cost = useReady();
  const line = cost?.sections
    .find((section) => section.deck_id === deckId)
    ?.lines.find((item) => item.edition_id === editionId);
  if (!line) return null;
  const parts = [costText(line.cost)];
  if (line.price_each) parts.push(`${line.price_each} each`);
  return (
    <p
      className={
        compact
          ? "m-0 text-meta tabular-nums text-text-muted wrap-anywhere"
          : "col-start-2 m-0 text-right text-meta tabular-nums text-text-muted wrap-anywhere phone:col-start-1 phone:text-left"
      }
    >
      {parts.join(" · ")}
    </p>
  );
}

/** A combined row's cost. */
export function RowCost({ editionId }: { editionId: string }) {
  const cost = useReady();
  const row = cost?.combined.find((item) => item.edition_id === editionId);
  if (!row) return null;
  return (
    <span className="shrink-0 text-meta tabular-nums text-text-muted">
      {costText(row.cost)}
    </span>
  );
}

/** " · $19.30" (or " · $19.30 + 2 unpriced") for the combined total's title, once its cost is priced. */
export function useTotalCostSuffix(): string {
  const cost = useReady();
  return cost && cost.total.status === "priced"
    ? ` · ${costText(cost.total)}`
    : "";
}

/**
 * The summary's estimated cost and how many cards are priced (spec "The Want List page"). Unpriced cards are reported
 * on their own line and never counted as $0.
 */
export function CostSummary({ compact = false }: { compact?: boolean }) {
  const load = useContext(WantListCostContext);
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
      const unpriced = unpricedOf(total);
      if (unpriced !== "0")
        notes.push(`${plural(unpriced, "card")} without a price, not counted`);
    } else {
      value = "Price unavailable";
    }
  }
  return (
    <p
      className={`m-0 flex min-w-0 max-w-full ${compact ? "flex-row flex-wrap items-baseline gap-x-2" : "flex-col"}`}
    >
      <span className="text-meta text-text-muted">Estimated cost</span>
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
