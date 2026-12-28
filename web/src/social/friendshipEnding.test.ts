import { expect, it } from "vitest";
import type { LoanView, TradeView } from "../social_generated";
import { endingText, friendshipEnding } from "./friendshipEnding";

const loan = (state: LoanView["state"], rest: Partial<LoanView> = {}) =>
  ({
    state,
    other: { collector_id: "misty", display_name: "Misty" },
    you_confirmed_handover: false,
    they_confirmed_handover: false,
    ...rest,
  }) as LoanView;
const trade = (state: TradeView["state"], rest: Partial<TradeView> = {}) =>
  ({
    state,
    other: { collector_id: "misty" },
    you_confirmed_swap: false,
    they_confirmed_swap: false,
    ...rest,
  }) as TradeView;
const brock = { collector_id: "brock", display_name: "Brock" };

it("counts the Loans nobody handed over and the Trades nobody confirmed, with this collector only", () => {
  expect(
    friendshipEnding(
      [
        loan("requested"),
        loan("offered"),
        loan("accepted"),
        loan("accepted", { you_confirmed_handover: true }),
        loan("accepted", { they_confirmed_handover: true }),
        loan("closed"),
        loan("requested", { other: brock }),
      ],
      [
        trade("proposed"),
        trade("proposed"),
        trade("accepted"),
        trade("accepted", { you_confirmed_swap: true }),
        trade("accepted", { they_confirmed_swap: true }),
        trade("closed"),
        trade("proposed", { other: brock as TradeView["other"] }),
      ],
      "misty"
    )
  ).toEqual({ loans: 3, proposals: 2, trades: 1, staying: 2 });
});

const LOANS = [
  "",
  "1 open Loan that hasn't been handed over",
  "2 open Loans that haven't been handed over",
];
const PROPOSALS = ["", "1 Trade Proposal", "2 Trade Proposals"];
const TRADES = [
  "",
  "1 Trade that hasn't been swapped",
  "2 Trades that haven't been swapped",
];
const STAYING = [
  "",
  "1 Trade that one of you has confirmed stays open so it can finish.",
  "2 Trades that one of you has confirmed stay open so they can finish.",
];
const COUNTS = [0, 1, 2];
const COMBINATIONS = COUNTS.flatMap((loans) =>
  COUNTS.flatMap((proposals) =>
    COUNTS.flatMap((trades) =>
      COUNTS.map((staying) => ({ loans, proposals, trades, staying }))
    )
  )
);

it.each(COMBINATIONS)(
  "words $loans Loans, $proposals Trade Proposals, $trades Trades and $staying staying, naming the game once",
  (ending) => {
    const parts = [
      LOANS[ending.loans],
      PROPOSALS[ending.proposals],
      TRADES[ending.trades],
    ].filter(Boolean);
    const list = [
      "",
      parts[0],
      `${parts[0]} and ${parts[1]}`,
      `${parts[0]}, ${parts[1]} and ${parts[2]}`,
    ][parts.length];
    const stays = STAYING[ending.staying];
    const after = stays && ` ${stays}`;
    expect(endingText(ending)).toBe(
      list ? `This cancels ${list}.${after}` : stays
    );
    expect(endingText(ending, "Pokémon")).toBe(
      list
        ? `In Pokémon, this cancels ${list}.${after}`
        : stays && `In Pokémon, ${stays}`
    );
  }
);

it("reads as the owner approved it", () => {
  expect(
    endingText({ loans: 1, proposals: 1, trades: 1, staying: 1 }, "Pokémon")
  ).toBe(
    "In Pokémon, this cancels 1 open Loan that hasn't been handed over, 1 Trade Proposal and 1 Trade that hasn't been swapped. 1 Trade that one of you has confirmed stays open so it can finish."
  );
  expect(
    endingText({ loans: 0, proposals: 0, trades: 0, staying: 1 }, "Pokémon")
  ).toBe(
    "In Pokémon, 1 Trade that one of you has confirmed stays open so it can finish."
  );
});
