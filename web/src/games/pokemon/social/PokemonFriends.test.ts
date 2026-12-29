import { createElement as h, type ComponentProps } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";
import type { FriendsProvider } from "../../../social/FriendsDrawer";
import type { LoanView, TradeView } from "../../../social_generated";
import { PokemonFriends } from "./PokemonFriends";

type DrawerProps = ComponentProps<typeof FriendsProvider>;

const drawer = vi.hoisted(() => vi.fn<(props: DrawerProps) => null>());
const noteLoansChanged = vi.hoisted(() => vi.fn());
vi.mock("../../../social/FriendsDrawer", () => ({ FriendsProvider: drawer }));
vi.mock("../inbox/Inbox", () => ({
  useNoteLoansChanged: () => noteLoansChanged,
}));

it("reads the Loans and Trades again after a friendship changes, and says which of them it cancels", () => {
  drawer.mockReturnValue(null);
  renderToStaticMarkup(
    h(PokemonFriends, {
      onPrivacy: () => {},
      onOpenCollection: () => {},
      children: null,
    })
  );
  const { onFriendshipChanged, endingText } = drawer.mock.lastCall![0];

  onFriendshipChanged!();
  expect(noteLoansChanged).toHaveBeenCalledOnce();

  const loans = [
    { state: "requested", other: { collector_id: "misty" } },
    { state: "requested", other: { collector_id: "brock" } },
  ] as LoanView[];
  const trades = [
    { state: "proposed", other: { collector_id: "misty" } },
  ] as TradeView[];
  expect(endingText(loans, trades, "misty")).toBe(
    "This cancels 1 open Loan that hasn't been handed over and 1 Trade Proposal."
  );
});
