// A Riftbound Deck's surplus copies and Put Away (#951) against a disposable migrated Riftbound database, through the
// real gateway and backend (web/tests/support/riftbound-stack.ts). What this proves: a Deck shows the copies it holds
// beyond its Deck List in every view, Put Away moves them once with one Undo and leaves the Deck List alone, and copies,
// a Deck List or a Location changed on another device meanwhile never move the wrong copies.
import { expect, test, type Page } from "@playwright/test";
import { expectPageChecks } from "./support/page-check";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import { expectNothingCutOff, useWideFont } from "./support/wide-font";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({ trace: "off", screenshot: "off", video: "off" });
let stack: RiftboundStack;
let editions: Record<string, string[]>;
let noSnapshot: string | undefined;
test.beforeAll(async () => {
  test.setTimeout(180_000);
  // Playwright's automatic page snapshot keeps the fake consent page's callback URL; off for this file's tests.
  noSnapshot = process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  process.env.PLAYWRIGHT_NO_COPY_PROMPT = "1";
  stack = await startRiftboundStack();
  editions = stack.seed("populated");
});
test.afterAll(async () => {
  if (noSnapshot === undefined) delete process.env.PLAYWRIGHT_NO_COPY_PROMPT;
  else process.env.PLAYWRIGHT_NO_COPY_PROMPT = noSnapshot;
  await stack?.stop();
});
/** The collector the test's page signed in as. */
let owner: string;

const sprite = () => editions["Alpha Sprite|P-7"][0];
const knight = () => editions["Synthetic Knight|002/100"][0];
/** A Battlefield, whose picture is drawn on its side. */
const battlefield = () => editions["Synthetic Unit 01|003/100"][0];

/** Calls the Riftbound API from the page, as another device would, and returns the answer's body. */
async function api(page: Page, method: string, path: string, body: object) {
  const answer = await page.evaluate(
    async ({ method, path, body }) => {
      const response = await fetch(`/api/riftbound${path}`, {
        method,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ ...body, idempotency_key: crypto.randomUUID() }),
      });
      return { status: response.status, body: await response.json() };
    },
    { method, path, body }
  );
  expect(answer.status, JSON.stringify(answer.body)).toBeLessThan(300);
  return answer.body;
}
const location = async (name: string) =>
  (
    await stack.query(
      "SELECT id::text AS id, version::int AS version FROM location WHERE owner_id = $1 AND name = $2",
      [owner, name]
    )
  )[0] as { id: string; version: number };
const createLocation = async (page: Page, name: string, parent?: string) => {
  const under = parent ? await location(parent) : null;
  return (
    await api(page, "POST", "/location-tree", {
      name,
      parent_id: under?.id ?? null,
      parent_version: under?.version ?? null,
    })
  ).location.id as string;
};
const addTo = (page: Page, to: string, edition: string, copies: number) =>
  api(page, "POST", "/holdings/batch", {
    location_id: to,
    items: [{ edition_id: edition, quantity: String(copies) }],
  });
/** Sets lines of the Deck's Deck List, as another device would. */
async function list(page: Page, deck: string, lines: [string, number][]) {
  const [{ revision }] = await stack.query(
    "SELECT revision::int AS revision FROM deck_list WHERE deck_id = $1",
    [deck]
  );
  await api(page, "POST", `/decks/${deck}/deck-list/changes`, {
    revision,
    changes: lines.map(([edition_id, quantity]) => ({
      edition_id,
      quantity: String(quantity),
    })),
  });
}
/** Moves copies to another Location, as another device would. */
async function moveElsewhere(
  page: Page,
  edition: string,
  copies: number,
  from: string,
  to: string
) {
  const source = await location(from);
  const [{ version }] = await stack.query(
    "SELECT version::int AS version FROM holding WHERE location_id = $1 AND edition_id = $2",
    [source.id, edition]
  );
  const { id } = await api(page, "POST", "/moves/manifests", {});
  await api(page, "PUT", `/moves/manifests/${id}/items`, {
    items: [
      {
        source_id: source.id,
        edition_id: edition,
        quantity: String(copies),
        expected_version: version,
      },
    ],
  });
  await api(page, "POST", `/moves/manifests/${id}/commit`, {
    destination_id: (await location(to)).id,
  });
}
/** This test's Holdings in the database, as "<Location name>: <quantity> <card name>". */
const held = async () =>
  (
    await stack.query(
      `SELECT l.name AS place, h.quantity::text AS quantity, h.edition_id::text AS edition FROM holding h
       JOIN location l ON l.owner_id = h.owner_id AND l.id = h.location_id WHERE h.owner_id = $1`,
      [owner]
    )
  )
    .map(({ place, quantity, edition }) => {
      const [name] = Object.entries(editions).find(([, ids]) =>
        ids.includes(edition as string)
      )!;
      return `${place}: ${quantity} ${name.split("|")[0]}`;
    })
    .sort();
/** The Deck List's lines in the database, as Edition id to quantity. */
const listed = async () =>
  Object.fromEntries(
    (
      await stack.query(
        `SELECT edition_id::text AS edition, quantity::int AS quantity
         FROM deck_list_line WHERE owner_id = $1`,
        [owner]
      )
    ).map((row) => [row.edition, row.quantity])
  );

const SPRITE =
  "Alpha Sprite, OGN P-7 · Normal: 3 copies surplus, in this Deck, not on the Deck List";
const IN_DECK = [
  "Surplus deck: 1 Synthetic Knight",
  "Surplus deck: 2 Synthetic Unit 01",
  "Surplus deck: 4 Alpha Sprite",
];
/** What stays in the Deck once its surplus is put away. */
const KEPT = [
  "Surplus deck: 1 Alpha Sprite",
  "Surplus deck: 1 Synthetic Knight",
];

const panel = (page: Page) => page.getByRole("tabpanel", { name: /^Deck / });
const surplus = (page: Page, cards = 5) =>
  page.getByRole("region", {
    name: `Surplus, ${cards} ${cards === 1 ? "card" : "cards"}`,
    exact: true,
  });
const anySurplus = (page: Page) =>
  page.getByRole("heading", { name: /^Surplus, / });
const card = (page: Page, name: string) =>
  surplus(page).getByRole("button", { name: new RegExp(`^${name}, `) });
const putAwayAll = (page: Page) =>
  page.getByRole("button", { name: "Put Away All", exact: true });
const dialog = (page: Page) => page.getByRole("dialog", { name: /^Put Away / });
const place = (page: Page, name: string) =>
  dialog(page).getByRole("button", { name, exact: true });
const confirm = (page: Page, copies = 5) =>
  place(page, `Put Away ${copies} ${copies === 1 ? "Copy" : "Copies"}`);
const toast = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const undo = (page: Page) =>
  toast(page).getByRole("button", { name: "Undo", exact: true });
const view = (page: Page, name: "Rows" | "Spread" | "Piles") =>
  page.getByRole("radio", { name, exact: true });

/**
 * Opens a Deck that lists 1 Alpha Sprite and 1 Synthetic Knight and holds both, 3 more Alpha Sprite, and 2 of a
 * Battlefield cut from its list: 5 surplus copies. There are three places for them: Unsorted, Shelf, and Blue binder in
 * Binders.
 */
async function openSurplusDeck(page: Page) {
  owner = await stack.signIn(page);
  await page.goto("about:blank");
  await page.goto(stack.entry);
  const deck = (await api(page, "POST", "/decks", { name: "Surplus deck" }))
    .location.id as string;
  await createLocation(page, "Shelf");
  await createLocation(page, "Binders");
  await createLocation(page, "Blue binder", "Binders");
  // Copies that arrive in a Deck join its Deck List; cutting lines leaves the copies in the Deck.
  await addTo(page, deck, sprite(), 4);
  await addTo(page, deck, knight(), 1);
  await addTo(page, deck, battlefield(), 2);
  await list(page, deck, [
    [sprite(), 1],
    [battlefield(), 0],
  ]);
  await openDeck(page, deck);
  await expect(surplus(page)).toBeVisible();
  return deck;
}
async function openDeck(page: Page, deck: string) {
  await page.goto("about:blank");
  await page.goto(`${stack.entry}#riftbound:section=decks&deck=${deck}`);
  await expect(panel(page)).toBeVisible();
}

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`surplus shows under the Deck List in every view, and Put Away All moves it with one Undo at ${width}`, async ({
      page,
    }) => {
      await openSurplusDeck(page);
      const before = await listed();
      expect(before).toEqual({ [sprite()]: 1, [knight()]: 1 });

      // Under every card-type group, and out of the Deck List's count.
      await expect(
        panel(page).getByText("2 cards", { exact: true })
      ).toBeVisible();
      await expect(panel(page).getByRole("heading", { level: 3 })).toHaveText([
        /^Champion Units/,
        /^Spells/,
        "Surplus, 5 cards",
      ]);
      for (const name of ["Rows", "Spread", "Piles"] as const) {
        await view(page, name).click();
        await expect(
          surplus(page).getByRole("button", { name: SPRITE, exact: true })
        ).toBeVisible();
        await expect(card(page, "Synthetic Unit 01")).toBeVisible();
        await expect(card(page, "Synthetic Unit 01")).toContainText(
          name === "Spread" ? "2 surplus" : "×2"
        );
        await expect(surplus(page).getByRole("listitem")).toHaveCount(2);
        await expectPageChecks(page, `surplus in ${name} at ${width}`);
      }

      // By keyboard: open, choose, confirm; Escape gives focus back.
      await putAwayAll(page).focus();
      await page.keyboard.press("Enter");
      await expect(
        dialog(page).getByRole("searchbox", { name: "Search locations" })
      ).toBeFocused();
      await expect(dialog(page)).toHaveAccessibleName("Put Away 5 Copies");
      await page.keyboard.press("Escape");
      await expect(dialog(page)).toBeHidden();
      await expect(putAwayAll(page)).toBeFocused();
      await page.keyboard.press("Enter");
      await place(page, "Binders").focus();
      await page.keyboard.press("Enter");
      await place(page, "Blue binder").focus();
      await page.keyboard.press("Space");
      await expect(place(page, "Blue binder")).toHaveAttribute(
        "aria-pressed",
        "true"
      );
      await expect(dialog(page)).toContainText("Binders / Blue binder");
      await expect(dialog(page)).toContainText("5 copies will move.");
      await expectPageChecks(page, `Put Away dialog at ${width}`);
      await confirm(page).focus();
      await page.keyboard.press("Enter");
      await expect(dialog(page)).toBeHidden();
      await expect(toast(page)).toContainText(
        "Put away 5 copies to Binders / Blue binder."
      );
      await expect(undo(page)).toBeFocused();
      await expect(anySurplus(page)).toHaveCount(0);
      await expect(putAwayAll(page)).toHaveCount(0);
      expect(await held()).toEqual([
        "Blue binder: 2 Synthetic Unit 01",
        "Blue binder: 3 Alpha Sprite",
        ...KEPT,
      ]);
      expect(await listed()).toEqual(before);
      await expectPageChecks(page, `after Put Away at ${width}`);

      await page.keyboard.press("Enter");
      await expect(toast(page)).toContainText(
        "Undo returned 5 copies to Surplus deck. They're surplus again, not on its Deck List."
      );
      await expect(surplus(page)).toBeVisible();
      await expect(
        panel(page).getByText("2 cards", { exact: true })
      ).toBeVisible();
      expect(await held()).toEqual(IN_DECK);
      expect(await listed()).toEqual(before);
    });

    test(`one card goes to Unsorted alone, and a Deck shows surplus only while it has some at ${width}`, async ({
      page,
    }) => {
      const deck = await openSurplusDeck(page);
      await card(page, "Alpha Sprite").click();
      await expect(dialog(page)).toHaveAccessibleName("Put Away 3 Copies");
      // A Location that holds others opens instead of being chosen.
      await expect(place(page, "Binders")).toHaveAttribute(
        "aria-expanded",
        "false"
      );
      await place(page, "Binders").click();
      await expect(place(page, "Binders")).not.toHaveAttribute("aria-pressed");
      await expect(place(page, "Put Away")).toBeDisabled();
      // The Deck itself has them already.
      await place(page, "Surplus deck Deck").click();
      await expect(dialog(page)).toContainText(
        "Every selected copy is already here."
      );
      await expect(place(page, "Put Away")).toBeDisabled();
      await place(page, "Unsorted").click();
      await confirm(page, 3).click();
      await expect(toast(page)).toContainText("Put away 3 copies to Unsorted.");
      await expect(surplus(page, 2)).toBeVisible();
      expect(await held()).toEqual([
        "Surplus deck: 1 Alpha Sprite",
        "Surplus deck: 1 Synthetic Knight",
        "Surplus deck: 2 Synthetic Unit 01",
        "Unsorted: 3 Alpha Sprite",
      ]);

      // Listing the rest leaves no surplus; cutting a card makes some, and its Undo takes that away.
      await list(page, deck, [[battlefield(), 2]]);
      await openDeck(page, deck);
      const line = page.getByRole("button", {
        name: "Edit Synthetic Knight Unspecified Variant",
        exact: true,
      });
      await expect(line).toBeVisible();
      await expect(anySurplus(page)).toHaveCount(0);
      await expect(putAwayAll(page)).toHaveCount(0);
      await line.press("Delete");
      await expect(surplus(page, 1)).toBeVisible();
      await expect(line).toHaveCount(0);
      await undo(page).click();
      await expect(line).toBeVisible();
      await expect(anySurplus(page)).toHaveCount(0);
      expect((await held()).slice(0, 3)).toEqual([
        "Surplus deck: 1 Alpha Sprite",
        "Surplus deck: 1 Synthetic Knight",
        "Surplus deck: 2 Synthetic Unit 01",
      ]);
    });

    test(`nothing moves when the Deck List or the copies change on another device at ${width}`, async ({
      page,
    }) => {
      const deck = await openSurplusDeck(page);
      const refused = dialog(page).getByRole("alert");
      const CHANGED =
        "These copies changed since the Deck was read, so nothing moved. The Deck has been refreshed: check the surplus and try again.";

      // The Deck List needs one more Alpha Sprite, which leaves the copies as they were.
      await putAwayAll(page).click();
      await place(page, "Shelf").click();
      await list(page, deck, [[sprite(), 2]]);
      await confirm(page).click();
      await expect(refused).toHaveText(CHANGED);
      expect(await held()).toEqual(IN_DECK);
      await expect(dialog(page)).toHaveAccessibleName("Put Away 4 Copies");

      // Copies leave the Deck.
      await moveElsewhere(page, sprite(), 1, "Surplus deck", "Unsorted");
      await confirm(page, 4).click();
      await expect(dialog(page)).toHaveAccessibleName("Put Away 3 Copies");
      await expect(refused).toHaveText(CHANGED);
      await confirm(page, 3).click();
      await expect(toast(page)).toContainText("Put away 3 copies to Shelf.");
      expect(await held()).toEqual([
        "Shelf: 1 Alpha Sprite",
        "Shelf: 2 Synthetic Unit 01",
        "Surplus deck: 1 Synthetic Knight",
        "Surplus deck: 2 Alpha Sprite",
        "Unsorted: 1 Alpha Sprite",
      ]);

      // Another change came after, so its Undo is no longer this one's.
      await moveElsewhere(page, sprite(), 1, "Shelf", "Unsorted");
      const now = await held();
      await undo(page).click();
      await expect(toast(page)).toContainText(
        "This Undo is no longer available."
      );
      await expect(toast(page)).not.toContainText("returned");
      expect(await held()).toEqual(now);

      // A refusal that leaves no surplus closes the dialog and still says so.
      await list(page, deck, [[knight(), 0]]);
      await openDeck(page, deck);
      await surplus(page, 1).getByRole("listitem").getByRole("button").click();
      await place(page, "Shelf").click();
      await list(page, deck, [[knight(), 1]]);
      await confirm(page, 1).click();
      await expect(dialog(page)).toBeHidden();
      await expect(anySurplus(page)).toHaveCount(0);
      await expect(toast(page)).toContainText(CHANGED);
      expect(await held()).toEqual(now);
    });

    test(`a destination that goes away moves nothing and another can be chosen at ${width}`, async ({
      page,
    }) => {
      await openSurplusDeck(page);
      const refused = dialog(page).getByRole("alert");

      await putAwayAll(page).click();
      await place(page, "Shelf").click();
      const shelf = await location("Shelf");
      await api(page, "DELETE", `/location-tree/${shelf.id}`, {
        name: "Shelf",
        version: shelf.version,
      });
      await confirm(page).click();
      await expect(refused).toHaveText(
        "Shelf can no longer hold cards, so nothing moved. Choose another Location."
      );
      await expect(place(page, "Shelf")).toHaveCount(0);
      await expect(place(page, "Put Away")).toBeDisabled();

      await place(page, "Binders").click();
      await place(page, "Blue binder").click();
      await createLocation(page, "Sleeve", "Blue binder");
      await confirm(page).click();
      await expect(refused).toHaveText(
        "Binders / Blue binder can no longer hold cards, so nothing moved. Choose another Location."
      );
      await expect(place(page, "Put Away")).toBeDisabled();
      expect(await held()).toEqual(IN_DECK);

      await place(page, "Blue binder").click();
      await place(page, "Sleeve").click();
      await confirm(page).click();
      await expect(toast(page)).toContainText(
        "Put away 5 copies to Binders / Blue binder / Sleeve."
      );
      expect(await held()).toEqual([
        "Sleeve: 2 Synthetic Unit 01",
        "Sleeve: 3 Alpha Sprite",
        ...KEPT,
      ]);
    });

    test(`a failed request, a lost answer and a double press each put the copies away once at ${width}`, async ({
      page,
    }) => {
      await openSurplusDeck(page);
      const commit = "**/api/riftbound/moves/manifests/*/commit";
      const unsure = dialog(page).getByRole("alert");
      const UNSURE =
        "Put away may not have finished. Try again to check safely: nothing moves twice.";

      // A request that never arrives moves nothing.
      await page.route(commit, (route) => route.abort(), { times: 1 });
      await putAwayAll(page).click();
      await place(page, "Shelf").click();
      await confirm(page).click();
      await expect(unsure).toHaveText(UNSURE);
      expect(await held()).toEqual(IN_DECK);

      // One whose answer is lost has moved the copies. Trying again, from the dialog opened again, finds that out.
      await page.route(
        commit,
        async (route) => {
          await route.fetch();
          await route.abort();
        },
        { times: 1 }
      );
      await confirm(page).click();
      const away = [
        "Shelf: 2 Synthetic Unit 01",
        "Shelf: 3 Alpha Sprite",
        ...KEPT,
      ];
      await expect.poll(held).toEqual(away);
      await expect(unsure).toHaveText(UNSURE);
      await page.keyboard.press("Escape");
      await putAwayAll(page).click();
      await place(page, "Shelf").click();
      await confirm(page).click();
      await expect(toast(page)).toContainText("Put away 5 copies to Shelf.");
      expect(await held()).toEqual(away);
      await undo(page).click();
      await expect(toast(page)).toContainText("Undo returned 5 copies");
      await expect.poll(held).toEqual(IN_DECK);
      await expect(surplus(page)).toBeVisible();

      // The answer waits until both presses are in.
      let sent = 0;
      let release!: () => void;
      const pressed = new Promise<void>((resolve) => (release = resolve));
      await page.route(commit, async (route) => {
        sent += 1;
        await pressed;
        await route.continue();
      });
      await putAwayAll(page).click();
      await place(page, "Shelf").click();
      await confirm(page).dblclick();
      release();
      await expect(toast(page)).toContainText("Put away 5 copies to Shelf.");
      expect(sent).toBe(1);
      expect(await held()).toEqual(away);
    });

    test(`copies whose answer was lost are found when another Location is chosen, and unsaved Deck List changes move nothing at ${width}`, async ({
      page,
    }) => {
      await openSurplusDeck(page);
      // The Deck List change that would need one more copy never arrives, so what is surplus isn't settled.
      const changes = "**/api/riftbound/decks/*/deck-list/changes";
      await page.route(changes, (route) => route.abort());
      await view(page, "Rows").click();
      // The row's −/+ take a mouse only while the row is hovered.
      await page.getByRole("button", { name: /^Edit Alpha Sprite/ }).hover();
      await page.getByRole("button", { name: /^Add one Alpha Sprite/ }).click();
      const retry = page.getByRole("button", { name: "Retry", exact: true });
      await expect(retry).toBeVisible();
      await putAwayAll(page).click();
      await place(page, "Shelf").click();
      await confirm(page).click();
      await expect(dialog(page).getByRole("alert")).toHaveText(
        "Your Deck List changes aren't saved yet, so nothing moved. Try again once they are."
      );
      expect(await held()).toEqual(IN_DECK);
      await page.keyboard.press("Escape");
      await page.unroute(changes);
      await retry.click();
      await expect(surplus(page, 4)).toBeVisible();

      await page.route(
        "**/api/riftbound/moves/manifests/*/commit",
        async (route) => {
          await route.fetch();
          await route.abort();
        },
        { times: 1 }
      );
      await putAwayAll(page).click();
      await place(page, "Shelf").click();
      await confirm(page, 4).click();
      await expect(dialog(page).getByRole("alert")).toContainText(
        "Put away may not have finished."
      );
      await place(page, "Unsorted").click();
      await confirm(page, 4).click();
      await expect(toast(page)).toContainText("Put away 4 copies to Shelf.");
      expect(await held()).toEqual([
        "Shelf: 2 Alpha Sprite",
        "Shelf: 2 Synthetic Unit 01",
        "Surplus deck: 1 Synthetic Knight",
        "Surplus deck: 2 Alpha Sprite",
      ]);
      await undo(page).click();
      await expect(toast(page)).toContainText("Undo returned 4 copies");
      await expect.poll(held).toEqual(IN_DECK);
    });
  });
}

for (const width of [390, 320])
  test(`surplus and its dialog fit a wide font at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await openSurplusDeck(page);
    await useWideFont(page);
    for (const name of ["Rows", "Spread", "Piles"] as const) {
      await view(page, name).click();
      await expectNothingCutOff(surplus(page));
      await expectPageChecks(page, `${name} in a wide font at ${width}`);
    }
    await putAwayAll(page).click();
    await place(page, "Binders").click();
    await place(page, "Blue binder").click();
    await expect(confirm(page)).toBeInViewport({ ratio: 1 });
    await expectNothingCutOff(dialog(page));
    await expectPageChecks(page, `dialog in a wide font at ${width}`);
  });
