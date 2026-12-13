import { Button } from "../../../ui/Button";
import type { WantListLine, WantListSection } from "../want_list_generated";
import type { WillAcceptRule } from "./tradeWantsModel";
import { swapHintText, swapLabel, type WantListSwap } from "./useWantListSwap";

/**
 * A Want List line's Swap hint (decklist import #211; the Want List's tiles and the Complete deck panel): "↻ You own a
 * playable version (PAL 254) × 1" with **Swap**, which moves that many copies of the line onto a line for the owned
 * Edition in the same Deck List. `rule` is the line's Will accept choice (Trading #275), which only changes the wording.
 */
export function SwapHint({
  section,
  line,
  swap,
  rule,
}: {
  section: WantListSection;
  line: WantListLine;
  swap: WantListSwap;
  rule?: WillAcceptRule;
}) {
  const hint = line.swap;
  if (!hint) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <p className="m-0 min-w-0 flex-1 text-meta wrap-anywhere phone:basis-full">
        <span aria-hidden="true">↻</span> {swapHintText(hint, rule)}
      </p>
      <Button
        aria-label={swapLabel(line, hint)}
        aria-disabled={swap.busy || undefined}
        onClick={() => {
          if (!swap.busy) swap.swap(section, line);
        }}
        className="shrink-0"
      >
        Swap
      </Button>
    </div>
  );
}
