// The connected Riftbound Decks (#663, WP-E2 in #683) against a disposable migrated Riftbound database: page ->
// generated client -> /api/riftbound -> the real gateway -> the Riftbound backend -> database. The file starts its own
// stack (web/tests/support/riftbound-stack.ts), so it is not tagged @slow.
//
// Each test signs a new collector in, so it starts with no Decks and an empty Collection. What this proves: Deck create,
// rename and delete, its cover, Deck List changes, ownership read from Holdings, a stale Deck List revision, and the Want
// List, Pick List and Complete deck's Gather with its Undo, for collectors whose user ids the gateway signs; another
// collector sees none of them.
import { expect, test, type Locator, type Page } from "@playwright/test";
import { bandBelow } from "./support/dialog-band";
import { animationsFinished } from "./support/motion";
import { expectPageChecks } from "./support/page-check";
import { expectNothingCutOff, useWideFont } from "./support/wide-font";
import {
  filterChoice,
  filterRow,
  listAnyFormat,
  openFilters,
} from "./support/catalog-filters";
import { drag, handle } from "./support/range-slider";
import { scrollToEnd } from "./support/riftbound-gallery";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";
import {
  completeDeckButton,
  completeDeckWay,
  openCompleteDeck,
} from "./support/deck-builder";
import {
  chooseDeck,
  deckChoice,
  decksPicker,
  expectDeckScope,
} from "./support/deckPicker";

/** A Rows line's copy marks, each copy's state in order. */
const copyMarks = (line: Locator) =>
  line
    .locator("[data-copy-state]")
    .evaluateAll((marks) =>
      marks.map((mark) => mark.getAttribute("data-copy-state"))
    );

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

const SPRITE = "Alpha Sprite, OGN P-7, Normal";
const sprite = () => editions["Alpha Sprite|P-7"][0];
const knight = () => editions["Synthetic Knight|002/100"][0];
const dragon = (finish: "normal" | "foil" = "normal") =>
  editions["Synthetic Dragon|001/100"][finish === "normal" ? 0 : 1];
const battlefield = () => editions["Synthetic Unit 01|003/100"][0];
/** A card with no facts row, so its Card Type is unknown. */
const unrecorded = () => editions["Synthetic Unit 02|004/100"][0];

async function signIn(page: Page) {
  owner = await stack.signIn(page);
}
const open = async (page: Page, hash = "") => {
  await page.goto("about:blank");
  await page.goto(stack.entry + hash);
};
/** This test's Holdings in the database, all of them or one Edition's, as "<Location name>: <quantity>". */
const held = async (edition: string | null = null) =>
  (
    await stack.query(
      `SELECT l.name || ': ' || h.quantity::text AS line FROM holding h
       JOIN location l ON l.owner_id = h.owner_id AND l.id = h.location_id
       WHERE h.owner_id = $1 AND ($2::uuid IS NULL OR h.edition_id = $2)
       ORDER BY l.name`,
      [owner, edition]
    )
  ).map((row) => row.line);
/** This test's Deck List lines in the database, as Edition id to quantity. */
const listed = async () =>
  Object.fromEntries(
    (
      await stack.query(
        `SELECT edition_id::text AS edition, quantity::text AS quantity
         FROM deck_list_line WHERE owner_id = $1`,
        [owner]
      )
    ).map((row) => [row.edition, row.quantity])
  );
/** The one Deck's lines in the database, in the order its Deck List holds them. */
const storedOrder = async () =>
  (
    await stack.query(
      `SELECT edition_id::text AS edition FROM deck_list_line
       WHERE owner_id = $1 ORDER BY position`,
      [owner]
    )
  ).map((row) => row.edition);
/** The covers this test's collector picked, as Edition ids. */
const picked = async () =>
  (
    await stack.query(
      `SELECT edition_id::text AS edition FROM deck_cover WHERE owner_id = $1`,
      [owner]
    )
  ).map((row) => row.edition);
const phone = (page: Page) => page.viewportSize()!.width < 640;
const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const navigation = (page: Page) =>
  page.getByRole("navigation", {
    name: phone(page) ? "Mobile navigation" : "Main navigation",
  });
const toSection = (page: Page, name: "Collection" | "Decks") =>
  navigation(page).getByRole("button", { name, exact: true }).click();
const deckTile = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
/** My Decks shows the Edition's own picture on this Deck's tile. */
async function showsCover(page: Page, tile: string, edition: string) {
  const [{ printing }] = await stack.query(
    `SELECT printing_id::text AS printing FROM catalog_edition WHERE id = $1`,
    [edition]
  );
  const picture = deckTile(page, tile).locator("img");
  await expect(picture).toHaveAttribute(
    "src",
    `/api/riftbound/art/${printing}/small`
  );
  await expect(picture).toBeVisible();
}
/** Status lines with something to say, such as a copy sheet's "Saving changes…"; the stale banner's empty status line
 * stays mounted, and the Standard result's keeps what it said last. */
const saying = (page: Page) =>
  page
    .getByRole("status")
    .filter({ hasText: /\S/ })
    .filter({ hasNotText: /^Standard: / });
/** The save label beside the Deck name: "Saving…", "Saved" or "Not saved". */
const saveLabel = (page: Page) => page.locator("[data-save-status]");
/** Waits until every change to the open Deck is saved. */
async function settled(page: Page) {
  await expect(saveLabel(page)).toHaveText("Saved");
  await expect(saying(page)).toHaveCount(0);
}
const deckPanel = (page: Page) =>
  page.getByRole("tabpanel", { name: /^Deck / });
/** The Deck List as it is drawn: each card-type group's heading (#950) and its lines, in order. */
const deckGroups = (page: Page) =>
  deckPanel(page)
    .locator("section", { has: page.locator("[data-reorder-list]") })
    .evaluateAll((sections) =>
      sections.map((section) => [
        section.querySelector("h3")!.getAttribute("aria-label"),
        ...Array.from(
          section.querySelectorAll('button[aria-label^="Edit "]'),
          (button) => button.getAttribute("aria-label")!.slice(5)
        ),
      ])
    );
/** The open Deck's name: a field inside the page's h1. */
const deckName = (page: Page) =>
  page.locator("h1").getByRole("textbox", { name: "Deck name", exact: true });
/** Opens one of the ⋯ menu's actions. */
async function deckAction(page: Page, action: string) {
  await page
    .getByRole("button", { name: "More Deck actions", exact: true })
    .click();
  await page.getByRole("menuitem", { name: action, exact: true }).click();
}
/** Opens Import or Export: header buttons on a computer, the ⋯ menu's first items on a phone. Returns the control focus
 * goes back to when its dialog closes. */
async function decklistAction(page: Page, action: "Import" | "Export") {
  if (page.viewportSize()!.width <= 760) {
    await expect(
      page.getByRole("button", { name: action, exact: true })
    ).toBeHidden();
    await deckAction(page, action);
    return page.getByRole("button", { name: "More Deck actions", exact: true });
  }
  const button = page.getByRole("button", { name: action, exact: true });
  await button.click();
  return button;
}

/** Adds copies of a Catalog card to Unsorted from its details, and waits for the confirmation. */
async function add(page: Page, card: string, copies: number) {
  await page
    .getByRole("region", { name: "Catalog results" })
    .getByRole("button", { name: card, exact: true })
    .click();
  await page
    .getByRole("button", { name: "Add to Collection", exact: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Add to Collection",
    exact: true,
  });
  for (let n = 1; n < copies; n++)
    await dialog
      .getByRole("button", { name: "Increase Quantity", exact: true })
      .click();
  await dialog
    .getByRole("button", { name: `Add ${copies} Copies`, exact: true })
    .click();
  await expect(notifications(page)).toContainText(
    `Added ${copies} copies to Unsorted`
  );
}

/** Adds one copy of a card to the open Deck's Deck List from the Library, and waits until it is saved. */
async function addFromLibrary(page: Page, search: string, card: string) {
  await page.getByRole("tab", { name: "Library", exact: true }).click();
  const library = page.getByRole("tabpanel", { name: "Library" });
  // Whether these cards are legal in Standard is unknown.
  await listAnyFormat(library);
  await library
    .getByRole("searchbox", { name: "Search the library" })
    .fill(search);
  await library
    .getByRole("button", { name: `Add ${card}`, exact: true })
    .click();
  await settled(page);
}

/** The Deck List as another device changes it: at the revision it reads first, as the Deck screen would. */
async function changeElsewhere(
  page: Page,
  deckId: string,
  changes: { edition_id: string; quantity: string }[]
) {
  const status = await page.evaluate(
    async ({ deckId, changes }) => {
      const path = `/api/riftbound/decks/${deckId}`;
      const deck = await (await fetch(path)).json();
      const response = await fetch(`${path}/deck-list/changes`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          revision: deck.deck_list.revision,
          idempotency_key: crypto.randomUUID(),
          changes,
        }),
      });
      return response.status;
    },
    { deckId, changes }
  );
  expect(status).toBe(200);
}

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
  expect(answer.status).toBeLessThan(300);
  return answer.body;
}
const createDeck = async (page: Page, name: string) =>
  (await api(page, "POST", "/decks", { name })).location.id as string;
const createShelf = async (page: Page) =>
  (await api(page, "POST", "/location-tree", { name: "Shelf" })).location
    .id as string;
const addTo = (page: Page, location: string, edition: string, copies: number) =>
  api(page, "POST", "/holdings/batch", {
    location_id: location,
    items: [{ edition_id: edition, quantity: String(copies) }],
  });

for (const width of [1280, 390]) {
  test.describe(`at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`the Library filters by card type, domain and both cost sliders at ${width}`, async ({
      page,
    }) => {
      const finger = width === 390;
      await signIn(page);
      await open(page);
      const deck = await createDeck(page, "Filtered");
      await open(page, `#riftbound:section=decks&deck=${deck}&deckTab=library`);
      const library = page.getByRole("tabpanel", { name: "Library" });
      const cards = library.getByRole("button", { name: /^Add / });
      const search = library.getByRole("searchbox", {
        name: "Search the library",
      });
      // Whether these cards are legal in Standard is unknown.
      await listAnyFormat(library);
      await expect(library).toContainText("of 29 cards");
      await scrollToEnd(page, cards, 29);
      await openFilters(library);
      await expect(filterRow(library, "Domain").getByRole("radio")).toHaveText([
        "Any",
        "Body",
        "Calm",
        "Fury",
        "Mind",
        "Order",
      ]);
      // A filter chosen at the end of the cards starts at the first of its own.
      await filterChoice(library, "Domain", "Mind").click();
      await expect(cards).toHaveCount(2);
      await filterChoice(library, "Domain", "Any").click();
      await expect(library).toContainText("of 29 cards");
      await expect(
        filterRow(library, "Card Type").getByRole("radio")
      ).toHaveText(["Any", "Battlefield", "Champion Unit", "Spell", "Unit"]);
      const card = (name: string) =>
        library.getByRole("button", { name: `Add ${name}`, exact: true });
      const champion = card("Synthetic Knight Unspecified Variant");
      await filterChoice(library, "Card Type", "Spell").click();
      await expect(cards).toHaveCount(1);
      await filterChoice(library, "Card Type", "Battlefield").click();
      await expect(card("Synthetic Unit 01 Normal")).toBeVisible();
      await expect(cards).toHaveCount(1);
      await filterChoice(library, "Card Type", "Champion Unit").click();
      await expect(champion).toBeVisible();
      await expect(cards).toHaveCount(1);
      // Unit takes in the Champion Unit: 26 cards, in two steps.
      await filterChoice(library, "Card Type", "Unit").click();
      await expect(library).toContainText("of 26 cards");
      await expect(champion).toBeVisible();
      await scrollToEnd(page, cards, 26);
      await filterChoice(library, "Card Type", "Any").click();

      const low = handle(library, "Lowest", "Energy Cost");
      const high = handle(library, "Highest", "Energy Cost");
      await low.press("ArrowRight");
      await low.press("ArrowRight");
      await high.press("ArrowLeft");
      await high.press("ArrowLeft");
      await expect(library.getByText("2–5", { exact: true })).toBeVisible();
      await expect(cards).toHaveCount(14);
      await low.press("End");
      await expect(cards).toHaveCount(5);
      await drag(low, 2, finger);
      await expect(cards).toHaveCount(14);
      await drag(high, 7, finger);
      await expect(cards).toHaveCount(20);
      const power = handle(library, "Lowest", "Power Cost");
      await drag(power, 1, finger);
      await expect(cards).toHaveCount(2);

      // At full range the sliders hide nothing, a Battlefield with no cost among it.
      await drag(low, 0, finger);
      await drag(power, 0, finger);
      await search.fill("Synthetic Unit 01");
      await expect(cards).toHaveCount(1);
      await low.press("ArrowRight");
      await expect(library.getByText("No cards match.")).toBeVisible();
      await low.press("Home");
      await expect(cards).toHaveCount(1);
    });

    test(`the copy sheet's −1, +1 and Gather don't move when the card's Locations load at ${width}`, async ({
      page,
    }) => {
      // A centred desktop sheet moves what it holds as it grows. A phone sheet hangs from the bottom, where rows added
      // above the controls grew it upwards: there this guards the held height and the controls' place above the counts
      // together.
      await page.setViewportSize(
        width === 390 ? { width: 375, height: 812 } : { width, height: 800 }
      );
      await signIn(page);
      await open(page);
      const deck = await createDeck(page, "Steady sheet");
      await addTo(page, await createShelf(page), sprite(), 1);
      const unsorted = (
        await stack.query(
          "SELECT id::text AS id FROM location WHERE owner_id = $1 AND name = 'Unsorted'",
          [owner]
        )
      )[0].id as string;
      await addTo(page, unsorted, sprite(), 2);
      await changeElsewhere(page, deck, [
        { edition_id: sprite(), quantity: "4" },
      ]);

      let release!: () => void;
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(
        "**/api/riftbound/collection/editions/*",
        async (route) => {
          await held;
          await route.continue();
        }
      );
      await open(page);
      await toSection(page, "Decks");
      await page.getByRole("button", { name: /^Steady sheet / }).click();
      await page
        .getByRole("button", { name: "Edit Alpha Sprite Normal", exact: true })
        .click();
      const sheet = page.getByRole("dialog", {
        name: "Alpha Sprite",
        exact: true,
      });
      const buttons = ["Decrease quantity", "Increase quantity", "Gather"].map(
        (name) => sheet.getByRole("button", { name, exact: true })
      );
      await expect(sheet.getByText("Loading Locations…")).toBeVisible();
      const before = await Promise.all(
        buttons.map((button) => button.boundingBox())
      );
      const top = (await sheet.boundingBox())!.y;

      release();
      await expect(
        sheet.getByText("2 in Unsorted", { exact: true })
      ).toBeVisible();
      await expect(
        sheet.getByText("1 in Shelf", { exact: true })
      ).toBeVisible();
      const after = await Promise.all(
        buttons.map((button) => button.boundingBox())
      );
      expect(after).toEqual(before);
      expect((await sheet.boundingBox())!.y).toBe(top);
      if (width === 1280) {
        // Desktop: the sheet grows downward with its content, leaving no empty band beneath it.
        const band = await bandBelow(sheet);
        expect(band).toBeLessThan(48);
      }
    });

    test(`create, rename, change the Deck List, read ownership from Holdings and delete to Unsorted at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 3);

      await toSection(page, "Decks");
      await expect(
        page.getByText("No Decks yet. Create your first Deck.")
      ).toBeVisible();
      // New Deck opens on its name field; Enter creates the Deck with the name.
      const newDeck = page.getByRole("button", {
        name: "New Deck",
        exact: true,
      });
      const allDecks = page.getByRole("button", {
        name: "‹ All Decks",
        exact: true,
      });
      await newDeck.click();
      await expect(deckName(page)).toBeFocused();
      await deckName(page).fill("Morning deck");
      await deckName(page).press("Enter");
      await settled(page);
      await allDecks.click();
      await expect(
        deckTile(page, "Morning deck 0 cards in this Deck")
      ).toBeVisible();
      // The next New Deck starts empty.
      await newDeck.click();
      await expect(deckName(page)).toHaveValue("");
      await allDecks.click();
      await deckTile(page, "Morning deck 0 cards in this Deck").click();
      await expect(deckName(page)).toHaveValue("Morning deck");
      await expect(
        page.getByText("This Deck is empty. Add cards from the Library.")
      ).toBeVisible();

      await addFromLibrary(page, "Alpha Sprite", "Alpha Sprite Normal");
      await addFromLibrary(
        page,
        "Synthetic Knight",
        "Synthetic Knight Unspecified Variant"
      );
      await addFromLibrary(page, "Synthetic Dragon", "Synthetic Dragon Foil");
      await page.getByRole("tab", { name: "Deck 3", exact: true }).click();

      // One line's count goes up to 5: none of its copies is in the Deck, Unsorted holds 3 and 2 aren't owned.
      await page
        .getByRole("button", { name: "Edit Alpha Sprite Normal", exact: true })
        .click();
      const sheet = page.getByRole("dialog", {
        name: "Alpha Sprite",
        exact: true,
      });
      await expect(sheet.getByText("1 owned elsewhere")).toBeVisible();
      for (let n = 1; n < 5; n++)
        await sheet
          .getByRole("button", { name: "Increase quantity", exact: true })
          .click();
      await expect(
        sheet.getByText("5 on Deck List", { exact: true })
      ).toBeVisible();
      await settled(page);
      await expect(
        sheet.getByText("0 in this Deck", { exact: true })
      ).toBeVisible();
      await expect(
        sheet.getByText("3 owned elsewhere", { exact: true })
      ).toBeVisible();
      await expect(
        sheet.getByText("3 in Unsorted", { exact: true })
      ).toBeVisible();
      await expect(
        sheet.getByText("2 not owned", { exact: true })
      ).toBeVisible();
      await page.keyboard.press("Escape");

      // Removing a line takes it off the Deck List.
      await page
        .getByRole("button", {
          name: "Edit Synthetic Dragon Foil",
          exact: true,
        })
        .click();
      await page
        .getByRole("dialog", { name: "Synthetic Dragon", exact: true })
        .getByRole("button", { name: "Decrease quantity", exact: true })
        .click();
      await expect(
        page.getByRole("tab", { name: "Deck 6", exact: true })
      ).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Edit Synthetic Dragon Foil",
          exact: true,
        })
      ).toHaveCount(0);
      expect(await listed()).toEqual({ [sprite()]: "5", [knight()]: "1" });

      // A copy moved into the Deck counts as in it; each line reads its own Edition's copies.
      await toSection(page, "Collection");
      await page
        .getByRole("region", { name: "Collection results" })
        .getByRole("button")
        .first()
        .click();
      if (phone(page))
        await page
          .getByRole("dialog")
          .getByRole("button", { name: "Move…", exact: true })
          .click();
      else {
        await page
          .getByRole("button", { name: "Actions", exact: true })
          .click();
        await page
          .getByRole("menuitem", { name: "Move…", exact: true })
          .click();
      }
      const move = page.getByRole("dialog", { name: "Move 1 Copy" });
      await move
        .getByRole("combobox", { name: "Location" })
        .selectOption({ label: "Morning deck" });
      await move.getByRole("button", { name: "Move 1 Copy" }).click();
      await expect(notifications(page)).toContainText(
        "Moved 1 copy to Morning deck"
      );
      expect(await held()).toEqual(["Morning deck: 1", "Unsorted: 2"]);
      await toSection(page, "Decks");
      await deckTile(page, "Morning deck 6 cards in this Deck").click();
      await expect(deckPanel(page).getByText(/^In This Deck/)).toHaveText(
        "In This Deck 1 · Owned Elsewhere 2 · Not Owned 3"
      );
      const spriteLine = page.getByRole("button", {
        name: "Edit Alpha Sprite Normal",
        exact: true,
      });
      // Rows, the default (#878): the quantity, and one mark per copy in its state.
      await expect(spriteLine).toContainText("×5");
      await expect
        .poll(() => copyMarks(spriteLine))
        .toEqual(["here", "elsewhere", "elsewhere", "missing", "missing"]);
      const knightLine = page.getByRole("button", {
        name: "Edit Synthetic Knight Unspecified Variant",
        exact: true,
      });
      await expect(knightLine).toContainText("×1");
      await expect.poll(() => copyMarks(knightLine)).toEqual(["missing"]);

      // The Deck name is a field in the heading: Enter saves it.
      await deckName(page).fill("Evening deck");
      await deckName(page).press("Enter");
      await expect(saveLabel(page)).toHaveText("Saved");
      await expect(deckName(page)).toHaveValue("Evening deck");
      const [deck] = await stack.query(
        `SELECT id::text AS id, name FROM location WHERE owner_id = $1 AND kind = 'deck'`,
        [owner]
      );
      expect(deck.name).toBe("Evening deck");

      await deckAction(page, "Delete Deck…");
      const deletion = page.getByRole("dialog", {
        name: "Delete Deck",
        exact: true,
      });
      await expect(deletion).toContainText("Its cards return to Unsorted.");
      await deletion
        .getByRole("textbox", { name: "Deck Name" })
        .fill("Evening deck");
      await deletion
        .getByRole("button", { name: "Delete Deck", exact: true })
        .click();
      await expect(
        page.getByRole("heading", { name: "Decks", exact: true })
      ).toBeVisible();
      await expect(
        page.getByText("No Decks yet. Create your first Deck.")
      ).toBeVisible();
      expect(await held()).toEqual(["Unsorted: 3"]);
      await toSection(page, "Collection");
      await expect(page.getByText("3 copies · 1 edition")).toBeVisible();

      await open(page, `#riftbound:section=decks&deck=${deck.id}`);
      await expect(
        page.getByRole("heading", { name: "This Deck isn't available" })
      ).toBeVisible();
    });

    test(`a New Deck whose answer was lost keeps its name until Try again, which creates one Deck at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page, "#riftbound:section=decks");
      // The first create reaches the server, but its answer never comes back.
      const keys: string[] = [];
      await page.route("**/api/riftbound/decks", async (route) => {
        if (route.request().method() !== "POST") return route.fallback();
        keys.push(route.request().postDataJSON().idempotency_key);
        if (keys.length > 1) return route.fallback();
        await route.fetch();
        await route.abort();
      });
      await page.getByRole("button", { name: "New Deck", exact: true }).click();
      await deckName(page).fill("Lost answer deck");
      await deckName(page).press("Enter");
      await expect(
        page
          .getByRole("alert")
          .filter({ hasText: "The Deck couldn't be created." })
      ).toHaveText(
        "The Deck couldn't be created. Check your connection and try again."
      );
      await expect(saveLabel(page)).toContainText("Not saved");
      // The name can't change until the create settles, and the Deck isn't open under an id yet.
      await expect(deckName(page)).toHaveValue("Lost answer deck");
      await expect(deckName(page)).not.toBeEditable();
      await expect(page).toHaveURL(/[#&]deck=new&/);
      // Esc doesn't drop the attempt: the name and its Try again stay.
      await deckName(page).focus();
      await deckName(page).press("Escape");
      await expect(deckName(page)).toHaveValue("Lost answer deck");
      await expect(saveLabel(page)).toContainText("Not saved");

      // Try again sends the same attempt: the server answers with the Deck it made the first time.
      await saveLabel(page)
        .getByRole("button", { name: "Try Again", exact: true })
        .click();
      await settled(page);
      await expect(deckName(page)).toHaveValue("Lost answer deck");
      await expect(deckName(page)).toBeEditable();
      await expect(page).toHaveURL(/[#&]deck=(?!new(&|$))[^&]+/);
      await page
        .getByRole("button", { name: "‹ All Decks", exact: true })
        .click();
      await expect(
        deckTile(page, "Lost answer deck 0 cards in this Deck")
      ).toHaveCount(1);
      const decks = await stack.query(
        `SELECT name FROM location WHERE owner_id = $1 AND kind = 'deck'`,
        [owner]
      );
      expect(decks.map((deck) => deck.name)).toEqual(["Lost answer deck"]);
      expect(keys).toHaveLength(2);
      expect(keys[1]).toBe(keys[0]);
    });

    test(`a Deck List changed on another device refuses the stale change and shows the change at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      const deckId = await page.evaluate(async () => {
        const response = await fetch("/api/riftbound/decks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Shared deck",
            idempotency_key: crypto.randomUUID(),
          }),
        });
        return (await response.json()).location.id as string;
      });
      await changeElsewhere(page, deckId, [
        { edition_id: sprite(), quantity: "2" },
      ]);
      await open(page, `#riftbound:section=decks&deck=${deckId}`);
      await expect(deckName(page)).toHaveValue("Shared deck");
      const edit = page.getByRole("button", {
        name: "Edit Alpha Sprite Normal",
        exact: true,
      });
      await expect(edit).toContainText("×2");

      // Another line changes elsewhere: this change is refused, the Deck List refreshes, and Retry saves it.
      await changeElsewhere(page, deckId, [
        { edition_id: knight(), quantity: "1" },
      ]);
      await edit.click();
      const sheet = page.getByRole("dialog", {
        name: "Alpha Sprite",
        exact: true,
      });
      await sheet
        .getByRole("button", { name: "Increase quantity", exact: true })
        .click();
      await expect(sheet.getByRole("alert")).toContainText(
        "This Deck changed, so your last change wasn't saved. It's up to date now: try again."
      );
      await expect(
        sheet.getByText("3 on Deck List", { exact: true })
      ).toBeVisible();
      expect(await listed()).toEqual({ [sprite()]: "2", [knight()]: "1" });
      await sheet.getByRole("button", { name: "Retry", exact: true }).click();
      await expect(sheet.getByRole("alert")).toHaveCount(0);
      await settled(page);
      expect(await listed()).toEqual({ [sprite()]: "3", [knight()]: "1" });
      await page.keyboard.press("Escape");
      await expect(
        page.getByRole("tab", { name: "Deck 4", exact: true })
      ).toBeVisible();
      await expect(
        page.getByRole("button", {
          name: "Edit Synthetic Knight Unspecified Variant",
          exact: true,
        })
      ).toBeVisible();

      // The same line changes elsewhere: this change is dropped and the collector sees the other count.
      await changeElsewhere(page, deckId, [
        { edition_id: sprite(), quantity: "7" },
      ]);
      await edit.click();
      await sheet
        .getByRole("button", { name: "Decrease quantity", exact: true })
        .click();
      await expect(sheet.getByRole("alert")).toContainText(
        "This Deck changed, so your last change wasn't saved. Review the refreshed Deck List."
      );
      await expect(
        sheet.getByText("7 on Deck List", { exact: true })
      ).toBeVisible();
      await expect(sheet.getByRole("button", { name: "Retry" })).toHaveCount(0);
      expect(await listed()).toEqual({ [sprite()]: "7", [knight()]: "1" });
    });

    // #880: the copy sheet's Move earlier and Move later reorder a card-type group (#950), and the order is the Deck's
    // own: a Spell saved between two Units is where it was after Undo.
    test(`the copy sheet's Move later and Move earlier reorder the Deck List, with Undo, and a reload keeps the order at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      const deckId = await createDeck(page, "Ordered deck");
      await changeElsewhere(page, deckId, [
        { edition_id: dragon(), quantity: "2" },
        { edition_id: sprite(), quantity: "2" },
        { edition_id: dragon("foil"), quantity: "1" },
      ]);
      await open(page, `#riftbound:section=decks&deck=${deckId}`);
      const NORMAL_LINE = "Synthetic Dragon Normal";
      const FOIL_LINE = "Synthetic Dragon Foil";
      const SPRITE_LINE = "Alpha Sprite Normal";
      const first = [
        ["Units, 3 cards", NORMAL_LINE, FOIL_LINE],
        ["Spells, 2 cards", SPRITE_LINE],
      ];
      const moved = [
        ["Units, 3 cards", FOIL_LINE, NORMAL_LINE],
        ["Spells, 2 cards", SPRITE_LINE],
      ];
      await expect.poll(() => deckGroups(page)).toEqual(first);
      await page
        .getByRole("button", { name: `Edit ${NORMAL_LINE}`, exact: true })
        .click();
      const sheet = page.getByRole("dialog", {
        name: "Synthetic Dragon",
        exact: true,
      });
      const earlier = sheet.getByRole("button", {
        name: "Move earlier",
        exact: true,
      });
      const later = sheet.getByRole("button", {
        name: "Move later",
        exact: true,
      });
      await expect(earlier).toBeDisabled();
      // The key shows where there is a keyboard to press it on, not on a phone.
      await expect(later).toHaveAttribute("aria-keyshortcuts", "Alt+ArrowDown");
      if (phone(page)) await expect(later.locator("kbd")).toBeHidden();
      else await expect(later.locator("kbd")).toHaveText("Alt ↓");
      await later.click();
      await expect(
        sheet.getByRole("status").filter({ hasText: /Moved/ })
      ).toHaveText(`Moved ${NORMAL_LINE} after ${FOIL_LINE}.`);
      await expect(later).toBeDisabled();
      await expect(earlier).toBeFocused();
      await expect(saveLabel(page)).toHaveText("Saved");
      await expect
        .poll(storedOrder)
        .toEqual([sprite(), dragon("foil"), dragon()]);
      // Undo in the sheet puts it back; Move later again keeps it.
      await sheet.getByRole("button", { name: "Undo", exact: true }).click();
      await expect
        .poll(storedOrder)
        .toEqual([dragon(), sprite(), dragon("foil")]);
      await expect(earlier).toBeDisabled();
      await later.click();
      await expect
        .poll(storedOrder)
        .toEqual([sprite(), dragon("foil"), dragon()]);
      await page.keyboard.press("Escape");
      await expect.poll(() => deckGroups(page)).toEqual(moved);
      await page.reload();
      await expect.poll(() => deckGroups(page)).toEqual(moved);
    });

    test(`the Deck List groups cards by the Catalog's Card Types, and a cover set in a card's sheet leads the Deck's tile at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      const deckId = await createDeck(page, "Covered deck");
      await createDeck(page, "Empty deck");
      await changeElsewhere(page, deckId, [
        { edition_id: unrecorded(), quantity: "1" },
        { edition_id: battlefield(), quantity: "1" },
        { edition_id: sprite(), quantity: "3" },
        { edition_id: dragon(), quantity: "1" },
        { edition_id: knight(), quantity: "1" },
      ]);
      const covered = "Covered deck 7 cards in this Deck";
      const smallerName = "Covered deck 6 cards in this Deck";
      await open(page, "#riftbound:section=decks");
      // Nobody picked, and no Legend: the card with the most copies. An empty Deck's tile has no picture.
      await showsCover(page, covered, sprite());
      const empty = deckTile(page, "Empty deck 0 cards in this Deck");
      await expect(empty).toBeVisible();
      await expect(empty.locator("img")).toHaveCount(0);

      await deckTile(page, covered).click();
      await expect
        .poll(() => deckGroups(page))
        .toEqual([
          ["Champion Units, 1 card", "Synthetic Knight Unspecified Variant"],
          ["Units, 1 card", "Synthetic Dragon Normal"],
          ["Spells, 3 cards", "Alpha Sprite Normal"],
          ["Battlefields, 1 card", "Synthetic Unit 01 Normal"],
          ["Card Type Unknown, 1 card", "Synthetic Unit 02 Normal"],
        ]);
      const line = page.getByRole("button", {
        name: "Edit Synthetic Dragon Normal",
        exact: true,
      });
      await line.click();
      const sheet = page.getByRole("dialog", {
        name: "Synthetic Dragon",
        exact: true,
      });
      const set = sheet.getByRole("button", {
        name: "Set as Cover",
        exact: true,
      });
      // Another device picks a cover first: this pick is refused, and saved when tried again.
      await expect(set).toBeVisible();
      await api(page, "PUT", `/decks/${deckId}/cover`, {
        edition_id: knight(),
        expected_edition_id: null,
      });
      await set.click();
      await expect(
        sheet.getByText(
          "This Deck's cover changed somewhere else, so nothing changed. It's up to date now: try again."
        )
      ).toBeVisible();
      expect(await picked()).toEqual([knight()]);
      await set.click();
      await expect(
        sheet.getByText("This card is now the Deck's cover.")
      ).toBeVisible();
      expect(await picked()).toEqual([dragon()]);
      await page.keyboard.press("Escape");
      const allDecks = page.getByRole("button", {
        name: "‹ All Decks",
        exact: true,
      });
      await allDecks.click();
      await showsCover(page, covered, dragon());

      // The pick outlives a reload; its own sheet takes it back.
      await page.reload();
      await showsCover(page, covered, dragon());
      await deckTile(page, covered).click();
      await line.click();
      await sheet
        .getByRole("button", { name: "Remove as Cover", exact: true })
        .click();
      await expect(
        sheet.getByText("This card is no longer the Deck's cover.")
      ).toBeVisible();
      expect(await picked()).toEqual([]);
      await set.click();
      await expect(
        sheet.getByText("This card is now the Deck's cover.")
      ).toBeVisible();

      // The cover's line leaves the Deck List with its group, and the tile goes back to the automatic cover.
      await sheet
        .getByRole("button", { name: "Decrease quantity", exact: true })
        .click();
      await expect(sheet).toBeHidden();
      await settled(page);
      await expect
        .poll(() => deckGroups(page))
        .toEqual([
          ["Champion Units, 1 card", "Synthetic Knight Unspecified Variant"],
          ["Spells, 3 cards", "Alpha Sprite Normal"],
          ["Battlefields, 1 card", "Synthetic Unit 01 Normal"],
          ["Card Type Unknown, 1 card", "Synthetic Unit 02 Normal"],
        ]);
      expect(await picked()).toEqual([]);
      await allDecks.click();
      await showsCover(page, smallerName, sprite());

      // Back on My Decks before a slow save is answered: the tile still takes the new cover.
      const smaller = deckTile(page, smallerName);
      let release = () => {};
      const held = new Promise<void>((resolve) => (release = resolve));
      await page.route(`**/decks/${deckId}/cover`, async (route) => {
        await held;
        await route.continue();
      });
      await smaller.click();
      await page
        .getByRole("button", {
          name: "Edit Synthetic Knight Unspecified Variant",
          exact: true,
        })
        .click();
      await page
        .getByRole("dialog", { name: "Synthetic Knight", exact: true })
        .getByRole("button", { name: "Set as Cover", exact: true })
        .click();
      await page.keyboard.press("Escape");
      await allDecks.click();
      await showsCover(page, smallerName, sprite());
      release();
      await showsCover(page, smallerName, knight());
    });

    // #1042: the Deck's read is held after reopening, so everything pressed here is pressed on what the page kept.
    test(`Set as Cover right after reopening a Deck saves the cover, and refuses one changed on another device, before the Deck is read again at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      const deckId = await createDeck(page, "Reopened deck");
      await changeElsewhere(page, deckId, [
        { edition_id: sprite(), quantity: "3" },
        { edition_id: dragon(), quantity: "1" },
        { edition_id: knight(), quantity: "1" },
      ]);
      await open(page, "#riftbound:section=decks");
      const sheet = (name: string) =>
        page.getByRole("dialog", { name, exact: true });
      const openCard = async (name: string, finish: string) => {
        await page
          .getByRole("button", { name: `Edit ${name} ${finish}`, exact: true })
          .click();
        return sheet(name);
      };
      const press = (on: Locator) =>
        on.getByRole("button", { name: "Set as Cover", exact: true }).click();
      const saved = (on: Locator) =>
        expect(
          on.getByText("This card is now the Deck's cover.")
        ).toBeVisible();
      const backToDecks = async () => {
        await page.keyboard.press("Escape");
        await page
          .getByRole("button", { name: "‹ All Decks", exact: true })
          .click();
      };
      /** Holds the Deck's next read, and those after it, until released. */
      const holdRead = async () => {
        let release = () => {};
        const held = new Promise<void>((resolve) => (release = resolve));
        await page.route(`**/api/riftbound/decks/${deckId}`, async (route) => {
          await held;
          await route.continue();
        });
        return {
          release,
          asked: page.waitForRequest(`**/api/riftbound/decks/${deckId}`),
        };
      };
      /** Opens the Deck from My Decks with its read held; gives what lets it through. */
      const reopenHeld = async (copies: number) => {
        const { release, asked } = await holdRead();
        await deckTile(
          page,
          `Reopened deck ${copies} cards in this Deck`
        ).click();
        await asked;
        return release;
      };

      await deckTile(page, "Reopened deck 5 cards in this Deck").click();
      const dragonSheet = await openCard("Synthetic Dragon", "Normal");
      await press(dragonSheet);
      await saved(dragonSheet);
      await backToDecks();

      // The cover saved before leaving is the one the reopened Deck shows and checks the next pick against.
      let release = await reopenHeld(5);
      await openCard("Synthetic Dragon", "Normal");
      await expect(
        dragonSheet.getByRole("button", {
          name: "Remove as Cover",
          exact: true,
        })
      ).toBeVisible();
      await page.keyboard.press("Escape");
      const knightSheet = await openCard(
        "Synthetic Knight",
        "Unspecified Variant"
      );
      await press(knightSheet);
      await saved(knightSheet);
      expect(await picked()).toEqual([knight()]);
      release();

      // Taking the cover's card off the Deck List clears the cover, and the reopened Deck knows that too.
      await knightSheet
        .getByRole("button", { name: "Decrease quantity", exact: true })
        .click();
      await expect(knightSheet).toBeHidden();
      await settled(page);
      expect(await picked()).toEqual([]);
      await backToDecks();
      release = await reopenHeld(4);
      await openCard("Synthetic Dragon", "Normal");
      await press(dragonSheet);
      await saved(dragonSheet);
      expect(await picked()).toEqual([dragon()]);
      release();
      await backToDecks();

      // Another device picks a cover while this page is on My Decks: the pick is refused and the collector is told.
      await api(page, "PUT", `/decks/${deckId}/cover`, {
        edition_id: sprite(),
        expected_edition_id: dragon(),
      });
      release = await reopenHeld(4);
      await openCard("Synthetic Dragon", "Normal");
      const refused = page.waitForResponse(
        (response) =>
          response.url().endsWith(`/decks/${deckId}/cover`) &&
          response.status() === 409
      );
      await dragonSheet
        .getByRole("button", { name: "Remove as Cover", exact: true })
        .click();
      await refused;
      expect(await picked()).toEqual([sprite()]);
      release();
      await expect(
        dragonSheet.getByText(
          "This Deck's cover changed somewhere else, so nothing changed. It's up to date now: try again."
        )
      ).toBeVisible();
      await press(dragonSheet);
      await saved(dragonSheet);
      expect(await picked()).toEqual([dragon()]);

      // A cover answered only after leaving is the reopened Deck's cover, which nothing older stands in for.
      let answer = () => {};
      const unanswered = new Promise<void>((resolve) => (answer = resolve));
      let save = () => {};
      const saving = new Promise<void>((resolve) => (save = resolve));
      await page.route(
        `**/decks/${deckId}/cover`,
        async (route) => {
          const response = await route.fetch();
          save();
          await unanswered;
          await route.fulfill({ response });
        },
        { times: 1 }
      );
      await page.keyboard.press("Escape");
      const spriteSheet = await openCard("Alpha Sprite", "Normal");
      await press(spriteSheet);
      await saving;
      await backToDecks();
      release = await reopenHeld(4);
      await expect(
        page.getByText("Loading Deck…", { exact: true })
      ).toBeVisible();
      release();
      await openCard("Alpha Sprite", "Normal");
      const removes = (on: Locator) =>
        on.getByRole("button", { name: "Remove as Cover", exact: true });
      await expect(removes(spriteSheet)).toBeVisible();

      // Its late answer doesn't replace a cover picked since: the Deck is read again, and shows the newer one meanwhile.
      await page.keyboard.press("Escape");
      await openCard("Synthetic Dragon", "Normal");
      await press(dragonSheet);
      await saved(dragonSheet);
      const again = await holdRead();
      answer();
      await again.asked;
      await expect(removes(dragonSheet)).toBeVisible();
      await page.keyboard.press("Escape");
      await openCard("Alpha Sprite", "Normal");
      await press(spriteSheet);
      await saved(spriteSheet);
      expect(await picked()).toEqual([sprite()]);
      again.release();
    });

    test(`hover −/+ and Deck List Undo restore counts, refuse a stale Undo, and leave Holdings to inventory Undo at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      const deckId = await page.evaluate(async () => {
        const response = await fetch("/api/riftbound/decks", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            name: "Undo deck",
            idempotency_key: crypto.randomUUID(),
          }),
        });
        return (await response.json()).location.id as string;
      });
      await changeElsewhere(page, deckId, [
        { edition_id: sprite(), quantity: "1" },
        { edition_id: knight(), quantity: "1" },
      ]);
      await add(page, SPRITE, 3);
      await toSection(page, "Decks");
      await deckTile(page, "Undo deck 2 cards in this Deck").click();
      // As in Pokémon, the Deck List's words and Undo are on the toast, which replaces the inventory's.
      const toast = notifications(page);
      const undo = toast.getByRole("button", { name: "Undo", exact: true });
      const spriteLine = page.getByRole("button", {
        name: "Edit Alpha Sprite Normal",
        exact: true,
      });
      const knightLine = page.getByRole("button", {
        name: "Edit Synthetic Knight Unspecified Variant",
        exact: true,
      });
      const addOne = (card: string) =>
        page.getByRole("button", { name: `Add one ${card}`, exact: true });
      const sheetFor = (name: string) =>
        page.getByRole("dialog", { name, exact: true });

      if (phone(page)) {
        // No hover on a phone: the pair is hidden and the copy sheet's −1/+1 change the count, with Undo below them.
        await expect(addOne("Alpha Sprite Normal")).toBeHidden();
        await spriteLine.click();
        const sheet = sheetFor("Alpha Sprite");
        await sheet
          .getByRole("button", { name: "Increase quantity", exact: true })
          .click();
        await expect(sheet.getByText("Added 1 Alpha Sprite.")).toBeVisible();
        expect(await listed()).toEqual({ [sprite()]: "2", [knight()]: "1" });
        await sheet.getByRole("button", { name: "Undo", exact: true }).click();
        await expect(
          sheet.getByText("Undone: Added 1 Alpha Sprite.")
        ).toBeVisible();
        await expect(
          sheet.getByText("1 on Deck List", { exact: true })
        ).toBeVisible();
        await page.keyboard.press("Escape");
      } else {
        // The pair shows over the line on hover; − below one takes the line off, and Undo brings it back.
        // The pointer is still where the Deck's tile was: move it off the lines first.
        await page.mouse.move(0, 0);
        const pair = addOne("Alpha Sprite Normal").locator("..");
        await expect(pair).toHaveCSS("opacity", "0");
        await spriteLine.hover();
        await expect(pair).toHaveCSS("opacity", "1");
        await addOne("Alpha Sprite Normal").click();
        await expect(toast).toContainText("Added 1 Alpha Sprite.");
        await expect(spriteLine).toContainText("×2");
        expect(await listed()).toEqual({ [sprite()]: "2", [knight()]: "1" });
        await expect(
          page.getByRole("main").getByRole("button", { name: "Undo" })
        ).toHaveCount(0);
        await knightLine.hover();
        await page
          .getByRole("button", {
            name: "Remove one Synthetic Knight Unspecified Variant",
            exact: true,
          })
          .click();
        await expect(knightLine).toHaveCount(0);
        await expect(undo).toBeFocused();
        expect(await listed()).toEqual({ [sprite()]: "2" });
        await page.keyboard.press("Enter");
        await expect(toast).toContainText(
          "Undone: Removed 1 Synthetic Knight."
        );
        await expect(knightLine).toContainText("×1");
        await expect(spriteLine).toContainText("×2");
        expect(await listed()).toEqual({ [sprite()]: "2", [knight()]: "1" });
        // Only the latest change's Undo is offered: the Alpha Sprite change before it has none.
        await expect(undo).toHaveCount(0);
        await spriteLine.hover();
        await page
          .getByRole("button", {
            name: "Remove one Alpha Sprite Normal",
            exact: true,
          })
          .click();
        await expect(toast).toContainText("Removed 1 Alpha Sprite.");
        await undo.click();
        await expect(toast).toContainText("Undone: Removed 1 Alpha Sprite.");
        await expect(spriteLine).toContainText("×2");
      }

      // A change elsewhere after the collector's change: its Undo is refused and the Deck List shows the other count.
      await knightLine.click();
      const knightSheet = sheetFor("Synthetic Knight");
      await knightSheet
        .getByRole("button", { name: "Increase quantity", exact: true })
        .click();
      await expect(
        knightSheet.getByText("Added 1 Synthetic Knight.")
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await changeElsewhere(page, deckId, [
        { edition_id: knight(), quantity: "4" },
      ]);
      await undo.click();
      await expect(toast).toContainText("Can't undo: this deck changed.");
      await expect(undo).toHaveCount(0);
      await expect(knightLine).toContainText("×4");
      const list = await listed();
      expect(list[knight()]).toBe("4");

      // Deck List Undo never touched Holdings, and a later inventory Undo takes back only its own copies.
      expect(await held()).toEqual(["Unsorted: 3"]);
      await navigation(page)
        .getByRole("button", { name: "Catalog", exact: true })
        .click();
      await add(page, SPRITE, 2);
      expect(await held()).toEqual(["Unsorted: 5"]);
      await toast.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(toast).toContainText("Undone");
      expect(await held()).toEqual(["Unsorted: 3"]);
      expect(await listed()).toEqual(list);
    });

    test(`the Want List shows two Decks' needs, Gather moves owned copies with one Undo and refuses a stale Pick List at ${width}`, async ({
      page,
      browser,
    }) => {
      await signIn(page);
      await open(page);
      await add(page, SPRITE, 3);
      const shelf = await createShelf(page);
      await addTo(page, shelf, sprite(), 1);
      // Morning deck is older, so it counts the spare copies first.
      const morning = await createDeck(page, "Morning deck");
      const evening = await createDeck(page, "Evening deck");
      await changeElsewhere(page, morning, [
        { edition_id: sprite(), quantity: "5" },
        { edition_id: knight(), quantity: "1" },
      ]);
      await changeElsewhere(page, evening, [
        { edition_id: sprite(), quantity: "2" },
      ]);

      // All Decks: each Deck's needs, oldest first, and the combined total. No card here has a price, and every row says so
      // once the cost has arrived.
      await toSection(page, "Decks");
      await page.getByRole("tab", { name: "Want List", exact: true }).click();
      await expect(
        page.getByRole("heading", { name: "Want List", exact: true })
      ).toBeVisible();
      await expect(page.getByText("4 cards", { exact: true })).toBeVisible();
      const needs = (deck: string) =>
        page.getByRole("list", { name: `What ${deck} needs`, exact: true });
      await expect(needs("Morning deck").getByRole("listitem")).toHaveText([
        /^Alpha Sprite.*Need 1 of 5No priceHave 4 spare$/,
        /^Synthetic Knight.*Need 1 of 1No priceNone owned$/,
      ]);
      await expect(needs("Evening deck").getByRole("listitem")).toHaveText([
        /^Alpha Sprite.*Need 2 of 2No priceYour 4 are counted for other Decks$/,
      ]);
      const total = page.getByText("Combined Total (Decks Only) · 4 cards", {
        exact: true,
      });
      if (phone(page)) await total.click();
      await expect(
        page
          .getByRole("list", { name: "Cards to get", exact: true })
          .getByRole("listitem")
      ).toHaveText([
        /^3Alpha Sprite.*Morning deck 1 · Evening deck 2No price$/,
        /^1Synthetic Knight.*Morning deck 1No price$/,
      ]);

      // The Decks picker is closed at rest; the keyboard opens it, chooses a Deck and returns focus.
      const picker = decksPicker(page);
      await expectDeckScope(page, "All Decks");
      await expect(picker).toHaveAttribute("aria-expanded", "false");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await picker.focus();
      await page.keyboard.press("Enter");
      await expect(picker).toHaveAttribute("aria-expanded", "true");
      await expect(deckChoice(page, "All Decks")).toBeFocused();
      await expect(deckChoice(page, "All Decks")).toHaveAttribute(
        "aria-checked",
        "true"
      );
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(picker).toBeFocused();
      await page.keyboard.press("ArrowDown");
      await page.keyboard.press("End");
      await expect(deckChoice(page, "Evening deck")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await expect(picker).toBeFocused();
      await expectDeckScope(page, "Evening deck");
      expect(page.url()).toContain(`want=${evening}`);
      await chooseDeck(page, "All Decks");

      // One Deck: the address keeps it, and Open Deck goes to that Deck.
      await chooseDeck(page, "Evening deck");
      await expectDeckScope(page, "Evening deck");
      await expect(
        page.getByRole("heading", {
          name: "Want List · Evening deck",
          exact: true,
        })
      ).toBeVisible();
      await expect(page.getByText("2 cards", { exact: true })).toBeVisible();
      await expect(needs("Morning deck")).toHaveCount(0);
      expect(page.url()).toContain(`want=${evening}`);
      await chooseDeck(page, "Morning deck");
      await page
        .getByRole("link", { name: "Open Deck Morning deck", exact: true })
        .click();
      await expect(deckName(page)).toHaveValue("Morning deck");

      // Complete deck (#877) counts the 4 copies owned elsewhere and the 2 not owned; Gather all opens the Pick List:
      // where each card's owned copies sit, with the suggestion taking them from both Locations.
      await expect(completeDeckButton(page)).toHaveText("Complete Deck 6");
      const panel = await openCompleteDeck(page, "Gather from Your Collection");
      await expect(
        completeDeckWay(page, "Gather from Your Collection")
      ).toHaveText("Gather from Your Collection · 4");
      const gatherRow = panel
        .getByRole("list", { name: "Cards to gather" })
        .getByRole("listitem")
        .filter({ hasText: "Alpha Sprite" });
      await expect(gatherRow).toContainText("4× Alpha Sprite");
      // Each card says which Locations hold it, as Pokémon's does.
      await expect(gatherRow).toContainText("Unsorted");
      await expect(gatherRow).toContainText("Shelf");
      await panel.getByRole("button", { name: "Gather All" }).click();
      await expect(panel).toBeHidden();
      const dialog = page.getByRole("dialog", {
        name: "Gather Cards You Own",
        exact: true,
      });
      const source = dialog.getByRole("combobox", {
        name: "Source for Alpha Sprite",
        exact: true,
      });
      await expect(source.getByRole("option")).toHaveText([
        "Suggested: 2 Locations",
        "Unsorted: 3 here",
        "Shelf: 1 here",
      ]);
      await expect(
        dialog.getByText("4 copies: 3 from Unsorted · 1 from Shelf")
      ).toBeVisible();

      // Another device adds a copy to the Shelf: the Gather is refused, nothing moves, and the list reads again.
      await addTo(page, shelf, sprite(), 1);
      await dialog
        .getByRole("button", { name: "Confirm All", exact: true })
        .click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "Your cards or this Deck List changed since this list was read, so nothing was moved. The list is up to date again: check it and confirm once more."
      );
      expect(await held()).toEqual(["Shelf: 2", "Unsorted: 3"]);
      await expect(
        dialog.getByText("5 copies: 3 from Unsorted · 2 from Shelf")
      ).toBeVisible();

      // Confirmed: one Move, and the toast's one Undo puts every copy back where it was.
      await dialog
        .getByRole("button", { name: "Confirm All", exact: true })
        .click();
      await expect(dialog).toBeHidden();
      const toast = notifications(page);
      await expect(toast).toContainText(
        "Moved 5 copies from 2 Locations into Morning deck."
      );
      expect(await held()).toEqual(["Morning deck: 5"]);
      await expect(completeDeckButton(page)).toHaveText("Complete Deck 1");
      await toast.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(toast).toContainText("Undone");
      expect(await held()).toEqual(["Shelf: 2", "Unsorted: 3"]);
      await openCompleteDeck(page);
      await expect(
        completeDeckWay(page, "Gather from Your Collection")
      ).toHaveText("Gather from Your Collection · 5");
      await page.keyboard.press("Escape");

      // Another collector sees none of these Decks, even at a Want List address that names one.
      const context = await browser.newContext({
        viewport: { width, height: 844 },
      });
      try {
        const other = await context.newPage();
        await stack.signIn(other);
        await open(other, `#riftbound:section=decks&deck=&want=${morning}`);
        await expect(
          other.getByText("That Deck wasn't found. Showing All Decks.")
        ).toBeVisible();
        await expect(
          other.getByText(
            "No Decks yet. Create one on My Decks, and the Want List shows what it still needs."
          )
        ).toBeVisible();
      } finally {
        await context.close();
      }
      await open(page, `#riftbound:section=decks&deck=&want=${morning}`);
      await expect(
        page.getByRole("heading", {
          name: "Want List · Morning deck",
          exact: true,
        })
      ).toBeVisible();
    });
  });
}

/** Moves copies to another Location, or removes them with `to` null, as another device would. */
async function takeElsewhere(
  page: Page,
  edition: string,
  copies: number,
  from: string,
  to: string | null
) {
  const [source] = await stack.query(
    `SELECT h.location_id::text AS id, h.version::int AS version FROM holding h
     JOIN location l ON l.owner_id = h.owner_id AND l.id = h.location_id
     WHERE h.owner_id = $1 AND h.edition_id = $2 AND l.name = $3`,
    [owner, edition, from]
  );
  const { id } = await api(page, "POST", "/moves/manifests", {
    source_id: source.id,
  });
  await api(page, "PUT", `/moves/manifests/${id}/items`, {
    items: [
      {
        edition_id: edition,
        quantity: String(copies),
        expected_version: source.version,
      },
    ],
  });
  await api(
    page,
    "POST",
    `/moves/manifests/${id}/${to ? "commit" : "remove"}`,
    to ? { destination_id: to } : {}
  );
}

for (const width of [1280, 390, 320]) {
  test.describe(`gathering one card at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    /**
     * Opens a Deck that lists 5 Alpha Sprite (2 in Unsorted, 1 in Shelf, 2 not owned), 1 Synthetic Knight (in Unsorted),
     * 1 foil Synthetic Dragon (in the Deck) and 1 normal one (not owned).
     */
    async function openGatherDeck(page: Page) {
      await signIn(page);
      await open(page);
      const deck = await createDeck(page, "Gather deck");
      const shelf = await createShelf(page);
      const [unsorted] = await stack.query(
        "SELECT id::text AS id FROM location WHERE owner_id = $1 AND name = 'Unsorted'",
        [owner]
      );
      await addTo(page, unsorted.id as string, sprite(), 2);
      await addTo(page, unsorted.id as string, knight(), 1);
      await addTo(page, shelf, sprite(), 1);
      await addTo(page, deck, dragon("foil"), 1);
      await changeElsewhere(page, deck, [
        { edition_id: sprite(), quantity: "5" },
        { edition_id: knight(), quantity: "1" },
        { edition_id: dragon("normal"), quantity: "1" },
      ]);
      await open(page);
      await useWideFont(page);
      await toSection(page, "Decks");
      await page.getByRole("button", { name: /^Gather deck / }).click();
      return { shelf };
    }
    const row = (page: Page, card: string) =>
      page.getByRole("button", { name: `Edit ${card}`, exact: true });
    const sheetOf = (page: Page, name: string) =>
      page.getByRole("dialog", { name, exact: true });
    const gatherIn = (sheet: Locator) =>
      sheet.getByRole("button", { name: "Gather", exact: true });
    const pickList = (page: Page) =>
      page.getByRole("dialog", { name: "Gather Cards You Own", exact: true });
    const pick = (page: Page, name: string) =>
      pickList(page).getByRole("checkbox", { name: `Pick ${name}, ` });
    const confirmPicked = (page: Page) =>
      pickList(page).getByRole("button", { name: /^Confirm (\d+ )?Picked$/ });
    const undo = (page: Page) =>
      notifications(page).getByRole("button", { name: "Undo", exact: true });
    /** Opens the Pick List from Alpha Sprite's copy sheet. */
    async function gatherSprite(page: Page) {
      await row(page, "Alpha Sprite Normal").click();
      await gatherIn(sheetOf(page, "Alpha Sprite")).click();
      await expect(pick(page, "Alpha Sprite")).toBeChecked();
    }

    test(`the copy sheet's Gather opens the Pick List on its card and moves only that card, with one Undo at ${width}`, async ({
      page,
    }) => {
      await openGatherDeck(page);

      // Nothing to gather: every copy is in this Deck, or none is owned.
      for (const [card, name, counts] of [
        ["Synthetic Dragon Foil", "Synthetic Dragon", "1 in this Deck"],
        ["Synthetic Dragon Normal", "Synthetic Dragon", "1 not owned"],
      ]) {
        await row(page, card).click();
        const sheet = sheetOf(page, name);
        await expect(sheet.getByText(counts, { exact: true })).toBeVisible();
        await expect(gatherIn(sheet)).toHaveCount(0);
        await page.keyboard.press("Escape");
        await expect(sheet).toBeHidden();
      }

      // By keyboard: the sheet, its Gather, and the Pick List with only this card ticked. Escape goes back to the row.
      const sheet = sheetOf(page, "Alpha Sprite");
      await row(page, "Alpha Sprite Normal").focus();
      await page.keyboard.press("Enter");
      await expect(
        sheet.getByText("2 in Unsorted", { exact: true })
      ).toBeVisible();
      await expect(
        sheet.getByText("2 not owned", { exact: true })
      ).toBeVisible();
      await gatherIn(sheet).scrollIntoViewIfNeeded();
      await expectPageChecks(page, `the copy sheet at ${width}`);
      await expectNothingCutOff(sheet);
      await gatherIn(sheet).focus();
      await page.keyboard.press("Enter");
      await expect(sheet).toBeHidden();
      await expect(pick(page, "Alpha Sprite")).toBeChecked();
      await expect(pick(page, "Alpha Sprite")).toBeFocused();
      await expect(pick(page, "Alpha Sprite")).toBeInViewport();
      await expect(pick(page, "Synthetic Knight")).not.toBeChecked();
      await expect(confirmPicked(page)).toHaveText("Confirm 1 Picked");
      await expectPageChecks(page, `the Pick List at ${width}`);
      await expectNothingCutOff(pickList(page));
      await page.keyboard.press("Escape");
      await expect(pickList(page)).toBeHidden();
      await expect(row(page, "Alpha Sprite Normal")).toBeFocused();
      expect(await held(sprite())).toEqual(["Shelf: 1", "Unsorted: 2"]);

      // Gather All still starts with nothing ticked, and closing it goes back to Complete Deck.
      const panel = await openCompleteDeck(page, "Gather from Your Collection");
      await panel.getByRole("button", { name: "Gather All" }).click();
      await expect(pick(page, "Alpha Sprite")).not.toBeChecked();
      await expect(confirmPicked(page)).toBeDisabled();
      await page.keyboard.press("Escape");
      await expect(pickList(page)).toBeHidden();
      await expect(completeDeckButton(page)).toBeFocused();

      // The suggestion takes the copies from both Locations, as one Move that one Undo puts back.
      await gatherSprite(page);
      await expect(
        pickList(page).getByText("3 copies: 2 from Unsorted · 1 from Shelf")
      ).toBeVisible();
      await confirmPicked(page).click();
      await expect(pickList(page)).toBeHidden();
      await expect(notifications(page)).toContainText(
        "Moved 3 copies from 2 Locations into Gather deck."
      );
      await expect(undo(page)).toBeFocused();
      await expectPageChecks(page, `the toast after a Gather at ${width}`);
      expect(await held(sprite())).toEqual(["Gather deck: 3"]);
      expect(await held(knight())).toEqual(["Unsorted: 1"]);
      await page.keyboard.press("Enter");
      await expect(notifications(page)).toContainText("Undone");
      expect(await held(sprite())).toEqual(["Shelf: 1", "Unsorted: 2"]);

      // One Location chosen: only its copy moves, and the rest can still be gathered.
      await gatherSprite(page);
      await pickList(page)
        .getByRole("combobox", { name: "Source for Alpha Sprite", exact: true })
        .selectOption({ label: "Shelf: 1 here" });
      await expect(
        pickList(page).getByText("1 copy: 1 from Shelf")
      ).toBeVisible();
      await confirmPicked(page).click();
      await expect(notifications(page)).toContainText(
        "Moved 1 copy from 1 Location into Gather deck."
      );
      expect(await held(sprite())).toEqual(["Gather deck: 1", "Unsorted: 2"]);
      expect(await held(knight())).toEqual(["Unsorted: 1"]);
      await row(page, "Alpha Sprite Normal").click();
      await expect(
        sheet.getByText("2 owned elsewhere", { exact: true })
      ).toBeVisible();
      await expect(gatherIn(sheet)).toBeVisible();
    });

    test(`the copy sheet's Gather and cover button stay put as Locations load, follow each other by keyboard, and leave each other's work alone at ${width}`, async ({
      page,
    }) => {
      await openGatherDeck(page);
      const sheet = sheetOf(page, "Synthetic Knight");
      const cover = (name: "Set as Cover" | "Remove as Cover") =>
        sheet.getByRole("button", { name, exact: true });
      const tile = "Gather deck 8 cards in this Deck";
      const grouped = [
        ["Champion Units, 1 card", "Synthetic Knight Unspecified Variant"],
        ["Units, 2 cards", "Synthetic Dragon Foil", "Synthetic Dragon Normal"],
        ["Spells, 5 cards", "Alpha Sprite Normal"],
      ];
      await expect.poll(() => deckGroups(page)).toEqual(grouped);
      const order = await storedOrder();

      // The sheet's Location rows arrive late: neither button moves.
      let release = () => {};
      const answered = new Promise<void>((resolve) => (release = resolve));
      await page.route(
        `**/api/riftbound/collection/editions/${knight()}*`,
        async (route) => {
          await answered;
          await route.continue();
        }
      );
      await row(page, "Synthetic Knight Unspecified Variant").click();
      await expect(sheet.getByText("Loading Locations…")).toBeVisible();
      await animationsFinished(page);
      const boxes = async () => [
        await gatherIn(sheet).boundingBox(),
        await cover("Set as Cover").boundingBox(),
      ];
      const [gather, set] = await boxes();
      expect(set!.y).toBeGreaterThanOrEqual(gather!.y + gather!.height + 8);
      release();
      await expect(
        sheet.getByText("1 in Unsorted", { exact: true })
      ).toBeVisible();
      expect(await boxes()).toEqual([gather, set]);

      // By keyboard: +1, the move buttons this one-card group has no use for, Gather, then the cover.
      await sheet
        .getByRole("button", { name: "Increase quantity", exact: true })
        .focus();
      await page.keyboard.press("Tab");
      await expect(gatherIn(sheet)).toBeFocused();
      await page.keyboard.press("Tab");
      await expect(cover("Set as Cover")).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(
        sheet.getByText("This card is now the Deck's cover.")
      ).toBeVisible();
      await expect(cover("Remove as Cover")).toBeFocused();
      await expectPageChecks(page, `the sheet with both buttons at ${width}`);
      await expectNothingCutOff(sheet);
      expect(await picked()).toEqual([knight()]);
      await page.keyboard.press("Shift+Tab");
      await expect(gatherIn(sheet)).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(pick(page, "Synthetic Knight")).toBeFocused();
      await expect(pick(page, "Synthetic Knight")).toBeChecked();
      await expect(pick(page, "Alpha Sprite")).not.toBeChecked();
      await confirmPicked(page).click();
      await expect(undo(page)).toBeFocused();
      expect(await held(knight())).toEqual(["Gather deck: 1"]);
      expect(await held(sprite())).toEqual(["Shelf: 1", "Unsorted: 2"]);

      // The Gather changed no cover, group or saved order, and the page scrolls its last row clear of the toast.
      expect(await picked()).toEqual([knight()]);
      expect(await deckGroups(page)).toEqual(grouped);
      expect(await storedOrder()).toEqual(order);
      await page.setViewportSize({ width, height: 500 });
      await page.evaluate(() =>
        window.scrollTo(0, document.documentElement.scrollHeight)
      );
      await expect(undo(page)).toBeFocused();
      const last = (await row(page, "Alpha Sprite Normal").boundingBox())!;
      const toast = (await notifications(page).boundingBox())!;
      expect(last.y + last.height).toBeLessThanOrEqual(toast.y);
      await page.setViewportSize({ width, height: 844 });
      await page.keyboard.press("Enter");
      await expect(notifications(page)).toContainText("Undone");
      expect(await held(knight())).toEqual(["Unsorted: 1"]);
      expect(await picked()).toEqual([knight()]);
      await expect.poll(() => deckGroups(page)).toEqual(grouped);

      // Gather pressed while the cover is still saving: both changes land, though the Gather's own read of the Deck saw the
      // old cover and arrives last.
      let save = () => {};
      const saving = new Promise<void>((resolve) => (save = resolve));
      await page.route("**/api/riftbound/decks/*/cover", async (route) => {
        await saving;
        await route.continue();
      });
      await row(page, "Synthetic Knight Unspecified Variant").click();
      await cover("Remove as Cover").click();
      await gatherIn(sheet).click();
      await expect(pick(page, "Synthetic Knight")).toBeChecked();
      let early = true;
      let earlyReads = 0;
      let deliver = () => {};
      const delivered = new Promise<void>((resolve) => (deliver = resolve));
      await page.route(
        /\/api\/riftbound\/decks\/[0-9a-f-]+$/,
        async (route) => {
          const old = early;
          const response = await route.fetch();
          if (old) {
            earlyReads += 1;
            await delivered;
          }
          // A read the page gave up on has nobody left to answer.
          await route.fulfill({ response }).catch(() => {});
        }
      );
      await confirmPicked(page).click();
      await expect(undo(page)).toBeFocused();
      await expect.poll(() => earlyReads).toBeGreaterThan(0);
      early = false;
      const saved = page.waitForResponse("**/api/riftbound/decks/*/cover");
      save();
      await (await saved).finished();
      deliver();
      await expect.poll(picked).toEqual([]);
      expect(await held(knight())).toEqual(["Gather deck: 1"]);
      await row(page, "Synthetic Knight Unspecified Variant").click();
      await expect(
        sheet.getByText("1 in this Deck", { exact: true })
      ).toBeVisible();
      await expect(cover("Set as Cover")).toBeVisible();
      await expect(gatherIn(sheet)).toHaveCount(0);
      await cover("Set as Cover").click();
      await expect.poll(picked).toEqual([knight()]);
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: "‹ All Decks", exact: true })
        .click();
      await showsCover(page, tile, knight());
    });

    test(`gathering one card after its copies moved on another device moves nothing and reads the list again at ${width}`, async ({
      page,
    }) => {
      const { shelf } = await openGatherDeck(page);

      // One copy goes to the Shelf while the Pick List is open.
      await gatherSprite(page);
      await takeElsewhere(page, sprite(), 1, "Unsorted", shelf);
      await confirmPicked(page).click();
      const refusal = pickList(page).getByRole("alert");
      await expect(refusal).toHaveText(
        "Your cards or this Deck List changed since this list was read, so nothing was moved. The list is up to date again: check it and confirm once more."
      );
      await expect(
        pickList(page).getByText("3 copies: 2 from Shelf · 1 from Unsorted")
      ).toBeVisible();
      await expect(pick(page, "Alpha Sprite")).toBeChecked();
      expect(await held(sprite())).toEqual(["Shelf: 2", "Unsorted: 1"]);
      await page.keyboard.press("Escape");

      // Every copy goes while the copy sheet is open: the Pick List has no row for the card, so nothing is ticked.
      await row(page, "Alpha Sprite Normal").click();
      const sheet = sheetOf(page, "Alpha Sprite");
      await expect(gatherIn(sheet)).toBeVisible();
      await takeElsewhere(page, sprite(), 2, "Shelf", null);
      await takeElsewhere(page, sprite(), 1, "Unsorted", null);
      await gatherIn(sheet).click();
      await expect(pick(page, "Synthetic Knight")).not.toBeChecked();
      await expect(pick(page, "Alpha Sprite")).toHaveCount(0);
      await expect(confirmPicked(page)).toBeDisabled();

      // The last card goes too: the refusal reads an empty list.
      await pick(page, "Synthetic Knight").check();
      await takeElsewhere(page, knight(), 1, "Unsorted", null);
      await confirmPicked(page).click();
      await expect(
        pickList(page).getByText(
          "Every copy you own for this Deck List is already in this Deck."
        )
      ).toBeVisible();
      await expect(refusal).toContainText("nothing was moved");
      expect(await held()).toEqual(["Gather deck: 1"]);
    });

    test(`a long Pick List scrolls to the gathered card, clear of its Confirm buttons, at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height: 640 });
      await signIn(page);
      await open(page);
      const units = Object.entries(editions).filter(([card]) =>
        /^Synthetic Unit 0[3-9]\|/.test(card)
      );
      const deck = await createDeck(page, "Long deck");
      const shelf = await createShelf(page);
      for (const [, [unit]] of units) await addTo(page, shelf, unit, 1);
      await changeElsewhere(
        page,
        deck,
        units.map(([, [unit]]) => ({ edition_id: unit, quantity: "1" }))
      );
      await open(page);
      await useWideFont(page);
      await toSection(page, "Decks");
      await page.getByRole("button", { name: /^Long deck / }).click();
      expect(units).toHaveLength(7);
      for (const [card] of units) {
        const name = card.split("|")[0];
        await row(page, `${name} Normal`).click();
        await gatherIn(sheetOf(page, name)).click();
        await expect(pick(page, name)).toBeFocused();
        // Its checkbox and its last line, where a "Leaves … short" warning would be.
        expect(
          await pickList(page)
            .getByRole("listitem")
            .filter({
              has: page.getByRole("checkbox", { name: `Pick ${name}, ` }),
            })
            .evaluate((item) =>
              [
                item.querySelector("input")!,
                item.lastElementChild!.lastElementChild!,
              ].map((part) => {
                const { x, y, height } = part.getBoundingClientRect();
                return [y + 1, y + height - 1].every(
                  (at) => document.elementFromPoint(x + 4, at) === part
                );
              })
            ),
          `${name}'s row is uncovered`
        ).toEqual([true, true]);
        await page.keyboard.press("Escape");
        await expect(pickList(page)).toBeHidden();
      }
    });

    test(`a double press and a retry after a failed request each gather one card once at ${width}`, async ({
      page,
    }) => {
      await openGatherDeck(page);

      // A double press on the sheet's Gather opens the Pick List and leaves it open, with only that card ticked.
      await row(page, "Alpha Sprite Normal").click();
      await gatherIn(sheetOf(page, "Alpha Sprite")).dblclick();
      await expect(pick(page, "Alpha Sprite")).toBeChecked();
      await expect(confirmPicked(page)).toHaveText("Confirm 1 Picked");
      await page.keyboard.press("Escape");
      await expect(pickList(page)).toBeHidden();
      const confirmation = "**/api/riftbound/decks/*/pick-list/confirm";

      // A request that never arrives moves nothing.
      await page.route(confirmation, (route) => route.abort(), { times: 1 });
      await gatherSprite(page);
      await confirmPicked(page).click();
      const unsure = pickList(page).getByRole("alert");
      await expect(unsure).toHaveText(
        "Gathering may not have finished. Press the same button again to check safely."
      );
      expect(await held(sprite())).toEqual(["Shelf: 1", "Unsorted: 2"]);

      // One whose answer is lost has moved the copies; the retry finds that out and moves none again.
      await page.route(
        confirmation,
        async (route) => {
          await route.fetch();
          await route.abort();
        },
        { times: 1 }
      );
      await confirmPicked(page).click();
      await expect.poll(() => held(sprite())).toEqual(["Gather deck: 3"]);
      await expect(unsure).toBeVisible();
      await confirmPicked(page).click();
      await expect(pickList(page)).toBeHidden();
      await expect(notifications(page)).toContainText(
        "Moved 3 copies from 2 Locations into Gather deck."
      );
      expect(await held(sprite())).toEqual(["Gather deck: 3"]);
      expect(await held(knight())).toEqual(["Unsorted: 1"]);
      await undo(page).click();
      await expect(notifications(page)).toContainText("Undone");
      expect(await held(sprite())).toEqual(["Shelf: 1", "Unsorted: 2"]);

      // The answer waits until both presses are in.
      let sent = 0;
      let release!: () => void;
      const pressed = new Promise<void>((resolve) => (release = resolve));
      await page.route(confirmation, async (route) => {
        sent += 1;
        await pressed;
        await route.continue();
      });
      await gatherSprite(page);
      await confirmPicked(page).dblclick();
      release();
      await expect(notifications(page)).toContainText(
        "Moved 3 copies from 2 Locations into Gather deck."
      );
      expect(sent).toBe(1);
      expect(await held(sprite())).toEqual(["Gather deck: 3"]);
      expect(await held(knight())).toEqual(["Unsorted: 1"]);
    });
  });
}

// Counts past 2^53 (#957). A JavaScript number would round each of these to an even neighbour.
const HUGE = "9007199254740993";
/** The most copies one Deck List line holds, 2^63 - 1. */
const MOST = "9223372036854775807";
for (const width of [1280, 390]) {
  test(`a Deck past 2^53 copies shows every count exactly beside the other Decks, and keeps them exact through edits, Undo, Replace and Put Away at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await signIn(page);
    await open(page);
    const small = await createDeck(page, "Morning deck");
    await changeElsewhere(page, small, [
      { edition_id: battlefield(), quantity: "3" },
    ]);
    const huge = await createDeck(page, "Huge deck");
    await changeElsewhere(page, huge, [
      { edition_id: dragon(), quantity: HUGE },
      { edition_id: knight(), quantity: "2" },
    ]);
    const shelf = await createShelf(page);
    await addTo(page, shelf, dragon(), 1);
    await stack.query(
      `UPDATE holding SET quantity = 9007199254740991 WHERE owner_id = $1 AND location_id = $2`,
      [owner, shelf]
    );

    // One huge Deck fails nothing: every Deck is listed with its own count.
    await toSection(page, "Decks");
    await expect(
      deckTile(page, "Huge deck 9007199254740995 cards in this Deck")
    ).toBeVisible();
    await expect(
      deckTile(page, "Morning deck 3 cards in this Deck")
    ).toBeVisible();

    // Its own page: the total, the ownership and the line, in each view.
    await deckTile(
      page,
      "Huge deck 9007199254740995 cards in this Deck"
    ).click();
    await page
      .getByRole("tab", { name: "Deck 9007199254740995", exact: true })
      .click();
    const panel = deckPanel(page);
    await expect(
      panel.getByText("9007199254740995 cards", { exact: true })
    ).toBeVisible();
    await expect(
      panel.getByText(
        "In This Deck 0 · Owned Elsewhere 9007199254740991 · Not Owned 4"
      )
    ).toBeVisible();
    const line = panel.getByRole("button", {
      name: "Edit Synthetic Dragon Normal",
      exact: true,
    });
    await expect(line).toContainText(`×${HUGE}`);
    await expect(line).toHaveAccessibleDescription(
      /^9007199254740993 copies, 9007199254740991 owned elsewhere, 2 not owned\b/
    );
    const box = async (locator: Locator) => (await locator.boundingBox())!;
    const count = await box(line.getByText(`×${HUGE}`));
    const name = await box(line.getByText("Synthetic Dragon", { exact: true }));
    expect(count.x + count.width).toBeLessThanOrEqual(name.x);
    expect(name.width).toBeGreaterThan(40);
    const contained = () =>
      expect
        .poll(() =>
          line.evaluate((button) => button.scrollWidth - button.clientWidth)
        )
        .toBeLessThanOrEqual(1);
    await contained();
    await panel.getByRole("radio", { name: "Spread", exact: true }).click();
    await expect(line).toContainText(`${HUGE} on Deck List`);
    await contained();
    await panel.getByRole("radio", { name: "Piles", exact: true }).click();
    await expect(line).toContainText("9007199254740991↻");
    await contained();
    await panel.getByRole("radio", { name: "Rows", exact: true }).click();

    // A step in the copy sheet, and its Undo.
    await line.click();
    const sheet = page.getByRole("dialog", {
      name: "Synthetic Dragon",
      exact: true,
    });
    await sheet
      .getByRole("button", { name: "Increase quantity", exact: true })
      .click();
    await expect(
      sheet.getByText("9007199254740994 on Deck List", { exact: true })
    ).toBeVisible();
    await settled(page);
    expect((await listed())[dragon()]).toBe("9007199254740994");
    await sheet.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(
      sheet.getByText(`${HUGE} on Deck List`, { exact: true })
    ).toBeVisible();
    await settled(page);
    expect((await listed())[dragon()]).toBe(HUGE);
    await page.keyboard.press("Escape");
    await expect(sheet).toBeHidden();

    // Replacing the list, and the Undo that restores the count it replaced.
    await decklistAction(page, "Import");
    const replace = page.getByRole("dialog", {
      name: "Replace List",
      exact: true,
    });
    await replace
      .getByRole("textbox", { name: "Decklist", exact: true })
      .fill("4 Synthetic Knight");
    await replace
      .getByRole("button", { name: "Check List", exact: true })
      .click();
    await expect(
      replace.getByText("1 line changes, 1 line is removed")
    ).toBeVisible();
    await replace
      .getByRole("button", { name: "Replace Deck List", exact: true })
      .click();
    await expect(replace).toBeHidden();
    await expect(
      page.getByRole("tab", { name: "Deck 4", exact: true })
    ).toBeVisible();
    await notifications(page)
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(
      page.getByRole("tab", { name: "Deck 9007199254740995", exact: true })
    ).toBeVisible();
    await expect
      .poll(listed)
      .toEqual({ [dragon()]: HUGE, [knight()]: "2", [battlefield()]: "3" });

    // Copies the Deck holds past its Deck List are put away by the exact count.
    await addTo(page, huge, sprite(), 1);
    await stack.query(
      `UPDATE holding SET quantity = 9007199254740993 WHERE owner_id = $1 AND edition_id = $2`,
      [owner, sprite()]
    );
    await changeElsewhere(page, huge, [
      { edition_id: sprite(), quantity: "0" },
    ]);
    await page.reload();
    await page
      .getByRole("button", { name: "Put Away All", exact: true })
      .click();
    const away = page.getByRole("dialog", {
      name: "Put Away 9,007,199,254,740,993 Copies",
      exact: true,
    });
    await away.getByRole("button", { name: "Shelf", exact: true }).click();
    await expect(away).toContainText("9,007,199,254,740,993 copies will move.");
    await away
      .getByRole("button", {
        name: "Put Away 9,007,199,254,740,993 Copies",
        exact: true,
      })
      .click();
    await expect(notifications(page)).toContainText(
      "Put away 9,007,199,254,740,993 copies to Shelf."
    );
    expect(await held(sprite())).toEqual([`Shelf: ${HUGE}`]);
  });

  test(`a Deck List line stops at 2^63 - 1 copies, says so, and takes the next change at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: 844 });
    await signIn(page);
    await open(page);
    const deck = await createDeck(page, "Full deck");
    await changeElsewhere(page, deck, [
      { edition_id: dragon(), quantity: MOST },
    ]);
    await toSection(page, "Decks");
    await deckTile(page, `Full deck ${MOST} cards in this Deck`).click();
    await page.getByRole("tab", { name: `Deck ${MOST}`, exact: true }).click();
    await deckPanel(page)
      .getByRole("button", {
        name: "Edit Synthetic Dragon Normal",
        exact: true,
      })
      .click();
    const sheet = page.getByRole("dialog", {
      name: "Synthetic Dragon",
      exact: true,
    });
    await sheet
      .getByRole("button", { name: "Increase quantity", exact: true })
      .click();
    await expect(sheet.getByRole("alert")).toContainText(
      "The Deck List couldn't be changed."
    );
    await expect(
      sheet.getByText(`${MOST} on Deck List`, { exact: true })
    ).toBeVisible();
    await sheet
      .getByRole("button", { name: "Decrease quantity", exact: true })
      .click();
    await expect(
      sheet.getByText("9223372036854775806 on Deck List", { exact: true })
    ).toBeVisible();
    await settled(page);
    expect(await listed()).toEqual({ [dragon()]: "9223372036854775806" });
  });
}

for (const width of [1280, 390]) {
  test.describe(`decklists at ${width}`, () => {
    test.beforeEach(async ({ page }) => {
      await page.setViewportSize({ width, height: 844 });
    });

    test(`paste a list, check it and create a Deck, replace its list with Undo, and export it as text at ${width}`, async ({
      page,
    }) => {
      await signIn(page);
      await open(page);
      await toSection(page, "Decks");

      // Import a list: every line is checked before anything is saved, and a line that needs the collector blocks Save.
      const dialog = page.getByRole("dialog", {
        name: "Import a List",
        exact: true,
      });
      // The empty list offers it directly; closing the dialog returns there.
      const inline = page.getByRole("button", {
        name: "Import a List",
        exact: true,
      });
      await inline.click();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(inline).toBeFocused();
      // And it is in the ⋯ menu beside New Deck (#899), closed at rest, which takes the focus back.
      const moreWays = page.getByRole("button", {
        name: "More Ways to Add a Deck",
        exact: true,
      });
      const item = page.getByRole("menuitem", {
        name: "Import a List",
        exact: true,
      });
      await expect(moreWays).toHaveAttribute("aria-expanded", "false");
      await expect(item).toHaveCount(0);
      await moreWays.focus();
      await page.keyboard.press("Enter");
      await expect(item).toBeFocused();
      await page.keyboard.press("Enter");
      await expect(dialog).toBeVisible();
      await page.keyboard.press("Escape");
      await expect(dialog).toBeHidden();
      await expect(moreWays).toBeFocused();
      await moreWays.click();
      await item.click();
      await dialog
        .getByRole("textbox", { name: "Deck Name", exact: true })
        .fill("Imported deck");
      await dialog
        .getByRole("textbox", { name: "Decklist", exact: true })
        .fill(
          [
            "Main Deck: 10",
            "2 Synthetic Dragon",
            "1 Synthetic Knight",
            "3 Alpha Sprite",
            "4 Nobody Here",
            "Total cards: 10",
          ].join("\n")
        );
      await dialog
        .getByRole("button", { name: "Check List", exact: true })
        .click();
      await expect(
        dialog.getByRole("heading", { name: "10 cards · 4 card lines" })
      ).toBeFocused();
      await expect(dialog.getByRole("status")).toHaveText(
        "1 line needs you before you can save."
      );
      const create = dialog.getByRole("button", {
        name: "Create Deck",
        exact: true,
      });
      await expect(create).toBeDisabled();
      const needs = dialog.getByRole("region", { name: "Needs You" });
      await expect(needs).toContainText(
        "Nobody Here isn't in the Catalog. Drop the line to save the rest."
      );
      await needs
        .getByRole("button", { name: "Drop 4 Nobody Here", exact: true })
        .click();
      await expect(dialog.getByRole("status")).toHaveText(
        "Every line is ready."
      );
      await expect(
        dialog.getByRole("heading", { name: "6 cards · 4 card lines" })
      ).toBeVisible();
      // The dropped line, now under its section with Restore, keeps the focus.
      await expect(dialog.locator('[data-line="5"]')).toBeFocused();
      await expect(
        dialog.getByRole("button", { name: "Restore 4 Nobody Here" })
      ).toBeVisible();
      await dialog
        .getByRole("combobox", { name: "Finish for 2 Synthetic Dragon" })
        .selectOption({ label: "Foil" });
      await expect(dialog.getByRole("status")).toHaveText(
        "Every line is ready."
      );
      await expect(
        dialog.getByRole("combobox", { name: "Finish for 2 Synthetic Dragon" })
      ).toHaveValue(dragon("foil"));
      await expect(dialog.getByText("1 other line ignored")).toBeVisible();
      await create.click();
      await expect(dialog).toBeHidden();
      await expect(deckName(page)).toHaveValue("Imported deck");
      await expect(
        page.getByRole("tab", { name: "Deck 6", exact: true })
      ).toBeVisible();
      const imported = {
        [dragon("foil")]: "2",
        [knight()]: "1",
        [sprite()]: "3",
      };
      expect(await listed()).toEqual(imported);

      // Import: the review's batch at the reviewed revision, with the Deck List's own Undo on the toast.
      const importFocus = await decklistAction(page, "Import");
      const replace = page.getByRole("dialog", {
        name: "Replace List",
        exact: true,
      });
      await replace
        .getByRole("textbox", { name: "Decklist", exact: true })
        .fill("4 Synthetic Knight\n1 Alpha Sprite");
      await replace
        .getByRole("button", { name: "Check List", exact: true })
        .click();
      await expect(
        replace.getByText("2 lines change, 1 line is removed")
      ).toBeVisible();
      await replace
        .getByRole("button", { name: "Replace Deck List", exact: true })
        .click();
      await expect(replace).toBeHidden();
      await expect(importFocus).toBeFocused();
      const toast = notifications(page);
      await expect(toast).toContainText("Replaced Imported deck's Deck List.");
      await expect(
        page.getByRole("tab", { name: "Deck 5", exact: true })
      ).toBeVisible();
      expect(await listed()).toEqual({ [knight()]: "4", [sprite()]: "1" });
      await toast.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(toast).toContainText("Deck List restored.");
      await expect(
        page.getByRole("tab", { name: "Deck 6", exact: true })
      ).toBeVisible();
      expect(await listed()).toEqual(imported);

      // A list changed after the review is never overwritten: the review is read again.
      await decklistAction(page, "Import");
      await replace
        .getByRole("textbox", { name: "Decklist", exact: true })
        .fill("2 Synthetic Knight");
      await replace
        .getByRole("button", { name: "Check List", exact: true })
        .click();
      const deckId = (await listedDeck()) as string;
      await changeElsewhere(page, deckId, [
        { edition_id: knight(), quantity: "3" },
      ]);
      await replace
        .getByRole("button", { name: "Replace Deck List", exact: true })
        .click();
      await expect(replace.getByRole("alert")).toHaveText(
        "This Deck's list changed after you checked it. The review is up to date now: check it and save again."
      );
      expect(await listed()).toEqual({ ...imported, [knight()]: "3" });
      await page.keyboard.press("Escape");
      await expect(replace).toBeHidden();
      // The Deck screen behind it read the changed list too.
      await expect(
        page.getByRole("tab", { name: "Deck 8", exact: true })
      ).toBeVisible();

      // Export: the Deck List as text, one line per card, in its order (#880): the pasted order, with Synthetic Dragon
      // back in its place after the Replace's Undo.
      await decklistAction(page, "Export");
      const exported = page.getByRole("dialog", {
        name: "Export",
        exact: true,
      });
      await expect(
        exported.getByRole("textbox", { name: "Deck List Text" })
      ).toHaveValue("2 Synthetic Dragon\n3 Synthetic Knight\n3 Alpha Sprite");
      await expect(exported).toContainText("8 cards, one line per card.");
    });
  });
}

/** This test's one Deck's id. */
const listedDeck = async () =>
  (
    await stack.query(
      `SELECT id::text AS id FROM location WHERE owner_id = $1 AND kind = 'deck'`,
      [owner]
    )
  )[0]?.id;
