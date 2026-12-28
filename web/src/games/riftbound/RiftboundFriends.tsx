import { FriendsButton, FriendsProvider } from "../../social/FriendsDrawer";
import { endingText, friendshipEnding } from "../../social/friendshipEnding";
import type { LoanView, TradeView } from "../../social_generated";

/** The shared Friends drawer and its button, for Riftbound's header. Loans and Trades are only in Pokémon, so Remove
 * Friend's and Block's question says that is where it cancels them. */
export function RiftboundFriends({ onPrivacy }: { onPrivacy: () => void }) {
  return (
    <FriendsProvider onPrivacy={onPrivacy} endingText={pokemonEndingText}>
      <div className="phone:hidden">
        <FriendsButton />
      </div>
      <FriendsButton phone />
    </FriendsProvider>
  );
}

function pokemonEndingText(
  loans: readonly LoanView[],
  trades: readonly TradeView[],
  collectorId: string
): string {
  return endingText(friendshipEnding(loans, trades, collectorId), "Pokémon");
}
