import {
  loansEnding,
  tradesEnding,
  type FriendshipEnding,
} from "../../../social/friendshipEnding";
import type { LoanView, TradeView } from "../../../social_generated";

/**
 * What a Block would end with one collector known by trader id, for a Block outside the Friends drawer (a
 * conversation, a Near you row). Trades are matched by trader id. Loans exist only between Friends, so they count only
 * when `handle` (a Friend's) is given, matched to the Loans list by Handle, ignoring case.
 */
export function traderEnding(
  loans: readonly LoanView[] | null,
  trades: readonly TradeView[],
  traderId: string,
  handle: string | null,
  knownFriendId: string | null = null
): FriendshipEnding {
  const collectorId =
    knownFriendId ??
    trades.find((trade) => trade.other.trader_id === traderId)?.other
      .collector_id ??
    null;
  return {
    loans: collectorId === null ? 0 : loansEnding(loans ?? [], collectorId),
    ...tradesEnding(
      trades.filter((trade) => trade.other.trader_id === traderId)
    ),
  };
}
