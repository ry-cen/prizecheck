import { loanItems } from "./support/loans";
import { randomUUID } from "node:crypto";
import type { Page } from "@playwright/test";
import { expect, test } from "./support/collectors";
import {
  api,
  befriend,
  createDeck,
  nameCollector,
  ORIGIN,
  seedCatalog,
  setLine,
  unsorted,
} from "./support/loans";
import { expectPageChecks } from "./support/page-check";
import { layerEntryGone } from "./support/layers";
import { signInAsOwner } from "./support/sign-in";
import { expectTouchTarget } from "./support/touch-target";
import { completeDeckWay, openCompleteDeck } from "./support/deck-builder";

// The deck builder's Complete deck panel (#877) uses the Want List's Friend chips (#251) in Borrow from friends: a chip
// there asks the Friend through the same Borrow Request drafts (#252) as the Want List page, so asking needs no trip to
// that page, and a new draft is For the builder's Deck. Brock has a spare Iono PAL 254, another Printing of the PAL 185 the Deck needs (the
// Swap catalog, api/tests/want_list_swap_fixtures.py). The other collector signs in first, so the test's own page signs
// in afterwards as a new account.

const hold = (
  page: Page,
  location: string,
  edition: string,
  quantity: number
) =>
  api(page, "POST", "/api/holdings", {
    location_id: location,
    edition_id: edition,
    quantity: String(quantity),
    idempotency_key: randomUUID(),
  });

test.use({ viewport: { width: 1280, height: 800 } });

test("a Friend chip in the deck builder's panel asks the Friend through the Borrow Request drafts", async ({
  page,
  collectors,
}) => {
  const ids = seedCatalog();
  const brock = await collectors.signIn({ next: "/decks" });
  await nameCollector(brock.page, "Brock S");
  await hold(brock.page, await unsorted(brock.page), ids["PAL 254"], 1);

  await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
    route.abort()
  );
  await signInAsOwner(page, "/decks");
  await nameCollector(page, "Ash K");
  const deckName = `Charizard ex ${randomUUID().slice(0, 6)}`;
  const deck = await createDeck(page, deckName);
  await setLine(page, deck, ids["PAL 185"], 2);
  await befriend(page, brock.page);

  await page.goto(`${ORIGIN}/decks/${deck}`);
  const firstMatches = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return (
      url.pathname === "/api/social/want-list-matches" &&
      url.searchParams.get("deck") === deck
    );
  });
  const panel = await openCompleteDeck(page, "Buy the Rest");
  // Wait for the exact-Edition read so absence cannot pass just because chips are still loading.
  const firstAnswer = await (await firstMatches).json();
  expect(firstAnswer.cards).toEqual([]);
  const willAccept = panel.getByRole("combobox", {
    name: /^Will accept for Iono/,
  });
  await expect(willAccept).toHaveValue("edition");
  await expect(completeDeckWay(page, "Borrow from Friends")).toHaveCount(0);
  // Widening Will accept refetches Friends in the panel without a page reload: Brock's PAL 254 can be borrowed.
  await willAccept.selectOption("identity");
  await expect(completeDeckWay(page, "Borrow from Friends")).toHaveText(
    "Borrow from Friends · 1"
  );
  await openCompleteDeck(page, "Borrow from Friends");
  const chip = panel
    .getByRole("list", { name: "Friends who can lend Iono" })
    .getByRole("button", { name: "Borrow from Brock S · 1 spare · PAL 254" });
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await expect(chip).toHaveText("Borrow from Brock S · 1 spare · PAL 254");
  await expectPageChecks(page, "the Complete deck panel with Friend chips");

  await page.setViewportSize({ width: 390, height: 844 });
  await expectTouchTarget(chip);
  await expect(chip).toHaveText("Borrow from Brock S · 1 spare · PAL 254");
  await expectPageChecks(
    page,
    "the Complete deck panel's borrowing chip on a phone"
  );

  // The draft waits at the top of Borrow from friends, since the drafts tray is under the panel.
  const waiting = panel.getByRole("list", { name: "Borrow Requests to send" });
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(waiting).toContainText("Borrow Request to Brock S");
  await expect(waiting).toContainText("1 card");
  // A second activation deselects, and reselecting starts exactly one unsent line again.
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "false");
  await expect(waiting).toHaveCount(0);
  await chip.click();
  await expect(chip).toHaveAttribute("aria-pressed", "true");
  await expect(waiting).toContainText("1 card");
  const loans = await loanItems(page);
  expect(loans).toEqual([]);
  // The ask changes no count: the Deck still needs both copies.
  await expect(completeDeckWay(page, "Buy the Rest")).toHaveText(
    "Buy the Rest · 2"
  );

  // The new draft is For this Deck, and For Deck still changes it. Review closes the panel and opens the composer.
  await waiting
    .getByRole("button", { name: "Review Borrow Request to Brock S" })
    .click();
  await expect(panel).toBeHidden();
  const composer = page.getByRole("dialog", {
    name: "Borrow Request to Brock S",
  });
  await expect(composer.getByLabel("For Deck")).toHaveValue(deck);
  await composer
    .getByLabel("For Deck")
    .selectOption({ label: "No Deck (they go to Unsorted)" });
  await expect(composer.getByLabel("For Deck")).toHaveValue("");

  // Owner decision (2026-11-13): a manual No Deck is kept when a later card joins the draft.
  await composer.getByRole("button", { name: "Keep Draft" }).click();
  await layerEntryGone(page);
  await hold(brock.page, await unsorted(brock.page), ids["PAL 172"], 1);
  await setLine(page, deck, ids["PAL 172"], 1);
  await page.goto(`${ORIGIN}/decks/${deck}`);
  await (
    await openCompleteDeck(page, "Borrow from Friends")
  )
    .getByRole("list", { name: "Friends who can lend Boss's Orders" })
    .getByRole("button", { name: /^Borrow from Brock S/ })
    .click();
  await waiting
    .getByRole("button", { name: "Review Borrow Request to Brock S" })
    .click();
  await expect(composer.getByLabel("For Deck")).toHaveValue("");
  await expect(
    composer
      .getByRole("list", { name: "Cards to borrow" })
      .getByRole("listitem")
  ).toHaveCount(2);
});
