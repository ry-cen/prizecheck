import {
  BuyMissingButton,
  CompleteDeckWay,
  CountedAs,
  WAY_ITEM,
  WAY_LIST,
} from "../../ui/CompleteDeck";
import { LineCost } from "../../prices/WantListCost";
import type { DeckNeeds } from "./deckNeeds";
import type { DeckWants, WantList, WantSection } from "./decks";
import { ZERO } from "./quantity";
import { useWantListCost } from "./wantListCost";

/** The Complete Deck panel's last way to finish a Deck: buying what no copy in the Collection covers (#1013), with each
 * card's estimated cost. */
export function BuyTheRest({
  wants,
  list,
  section,
  needs,
  open,
  ready,
  onBuy,
}: {
  wants: DeckWants;
  /** The Deck's Want List, and its section. */
  list: WantList;
  section: WantSection;
  needs: Pick<DeckNeeds, "refreshing" | "retry">;
  /** The panel is open: costs are read only then. */
  open: boolean;
  /** The Deck List is saved and `section` was read since. */
  ready: boolean;
  onBuy: () => void;
}) {
  // A list already being read again gets no cost of its own: the next one does.
  const cost = useWantListCost(
    wants,
    open && !needs.refreshing && section.toGet !== ZERO ? list : null,
    needs.retry
  );
  if (section.toGet === ZERO) return null;
  return (
    <CompleteDeckWay
      title="Buy the Rest"
      count={BigInt(section.toGet)}
      summary="Cards you don't own yet"
      action={
        <BuyMissingButton
          ready={ready}
          toGet={BigInt(section.toGet)}
          onBuy={onBuy}
        />
      }
    >
      <CountedAs counting={list.counting} />
      <ul aria-label="Cards to buy" className={WAY_LIST}>
        {section.lines.map((line) => (
          <li key={line.editionId} className={WAY_ITEM}>
            <span className="min-w-0 wrap-anywhere">
              <span className="tabular-nums">{line.need}×</span> {line.name}
              <span className="block text-meta text-text-muted">
                {line.place}
              </span>
            </span>
            <LineCost
              load={cost}
              deckId={section.deckId}
              editionId={line.editionId}
            />
          </li>
        ))}
      </ul>
    </CompleteDeckWay>
  );
}
