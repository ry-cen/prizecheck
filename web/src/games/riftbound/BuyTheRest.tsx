import {
  BuyMissingButton,
  CompleteDeckWay,
  CountedAs,
  WAY_ITEM,
  WAY_LIST,
} from "../../ui/CompleteDeck";
import type { WantList, WantSection } from "./decks";
import { ZERO } from "./quantity";

/** The Complete Deck panel's last way to finish a Deck: buying what no copy in the Collection covers (#1013). */
export function BuyTheRest({
  section,
  counting,
  ready,
  onBuy,
}: {
  /** The Deck's part of its Want List. */
  section: WantSection;
  counting: WantList["counting"];
  /** The Deck List is saved and `section` was read since. */
  ready: boolean;
  onBuy: () => void;
}) {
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
      <CountedAs counting={counting} />
      <ul aria-label="Cards to buy" className={WAY_LIST}>
        {section.lines.map((line) => (
          <li key={line.editionId} className={WAY_ITEM}>
            <span className="min-w-0 wrap-anywhere">
              <span className="tabular-nums">{line.need}×</span> {line.name}
              <span className="block text-meta text-text-muted">
                {line.place}
              </span>
            </span>
          </li>
        ))}
      </ul>
    </CompleteDeckWay>
  );
}
