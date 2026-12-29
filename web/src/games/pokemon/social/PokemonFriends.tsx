import type { ComponentProps } from "react";
import { FriendsProvider } from "../../../social/FriendsDrawer";
import { endingText, friendshipEnding } from "../../../social/friendshipEnding";
import type { LoanView, TradeView } from "../../../social_generated";
import { useNoteLoansChanged } from "../inbox/Inbox";

/**
 * The shared Friends drawer with Pokémon's part: a change to a friendship reads the inbox, the Loans and the Trades
 * again, and Remove Friend's and Block's question says which of them it cancels. Rendered inside the InboxProvider.
 */
export function PokemonFriends(
  props: Omit<
    ComponentProps<typeof FriendsProvider>,
    "onFriendshipChanged" | "endingText"
  >
) {
  return (
    <FriendsProvider
      {...props}
      onFriendshipChanged={useNoteLoansChanged()}
      endingText={friendshipEndingText}
    />
  );
}

function friendshipEndingText(
  loans: readonly LoanView[],
  trades: readonly TradeView[],
  collectorId: string
): string {
  return endingText(friendshipEnding(loans, trades, collectorId));
}
