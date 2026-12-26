import { createContext, useContext } from "react";
import {
  CHECKING,
  CostSummary as SharedCostSummary,
  LineCost as SharedLineCost,
  RowCost as SharedRowCost,
  SectionCost as SharedSectionCost,
  totalCostSuffix,
  useWantListCost as useSharedWantListCost,
  type CostLoad as SharedCostLoad,
} from "../../../prices/WantListCost";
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

export { costText } from "../../../prices/WantListCost";

export type CostLoad = SharedCostLoad<WantListCost>;

/** The shared cost read (prices/WantListCost.tsx) with Pokémon's Want List and API. */
export function useWantListCost(
  list: WantList | null,
  onChanged: () => void,
  /** Also read what cheaper versions save (#794): only the Want List page shows it. */
  cheaper = false
): CostLoad {
  return useSharedWantListCost({
    list,
    pins: (list) => list,
    read: (deckId, signal) => getWantListCost(deckId, signal, cheaper),
    onChanged,
  });
}

/** The page's cost, for the pieces inside the Want List view. */
export const WantListCostContext = createContext<CostLoad>(CHECKING);

function useReady(): WantListCost | null {
  const load = useContext(WantListCostContext);
  return load.kind === "ready" ? load.cost : null;
}

export function SectionCost(props: { deckId: string }) {
  return (
    <SharedSectionCost load={useContext(WantListCostContext)} {...props} />
  );
}

export function LineCost(props: { deckId: string; editionId: string }) {
  return <SharedLineCost load={useContext(WantListCostContext)} {...props} />;
}

export function RowCost(props: { editionId: string }) {
  return <SharedRowCost load={useContext(WantListCostContext)} {...props} />;
}

export function CostSummary(props: { compact?: boolean }) {
  return (
    <SharedCostSummary load={useContext(WantListCostContext)} {...props} />
  );
}

export function useTotalCostSuffix(): string {
  return totalCostSuffix(useContext(WantListCostContext));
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
