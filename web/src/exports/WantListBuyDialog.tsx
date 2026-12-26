import { useRef, useState, type ReactNode } from "react";
import type { WantListCounting } from "../settings_generated";
import { countingLabel } from "../settings/wantListCounting";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { ExportContent } from "./ExportContent";

/**
 * **Buy on TCGplayer** on the Want List (decklist import #210): the button, and a dialog that names the scope ("Buy
 * What Gardevoir ex Needs"), the cards to get and how they are counted, over the game's own export (`children`).
 */
export function WantListBuyDialog({
  scoped,
  toGet,
  counting,
  children,
}: {
  /** The Deck the Want List is scoped to, by name, or null for every Deck. */
  scoped: string | null;
  toGet: string;
  counting: WantListCounting;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button
        ref={button}
        variant="secondary"
        className="self-center"
        disabled={toGet === "0"}
        onClick={() => setOpen(true)}
      >
        Buy on TCGplayer
      </Button>
      {/* Mounted only while open, so its title ("Buy what Gardevoir ex needs") is never in the page behind it. */}
      {open && (
        <Dialog
          open
          onClose={() => setOpen(false)}
          title={
            scoped ? `Buy What ${scoped} Needs` : "Buy the Want List Total"
          }
          closeLabel="Close TCGplayer Export"
          size="wide"
          returnFocus={button}
          bodyClassName="flex flex-col gap-4"
        >
          <p className="m-0 text-body text-text wrap-anywhere">
            {toGet} {toGet === "1" ? "card" : "cards"}, counted as{" "}
            <strong className="font-semibold">{countingLabel(counting)}</strong>
            .
          </p>
          <ExportContent>{children}</ExportContent>
        </Dialog>
      )}
    </>
  );
}

/** What the Want List's estimated costs are, beside where they get spent. */
export const WANT_LIST_COST_NOTE =
  "Estimated costs on the Want List are market prices in USD and exclude shipping and taxes.";

/** What an export with nothing to buy says. */
export const nothingToBuy = (scoped: string | null) =>
  scoped
    ? `${scoped} can be built from your Collection.`
    : "Every Deck can be built from your Collection.";
