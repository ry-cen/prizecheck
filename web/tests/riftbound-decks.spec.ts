import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./support/art-upstream";
import { expectTouchTarget } from "./support/touch-target";
import { expectTouchRow } from "./support/deck-rows";
import { expectFlushPinned } from "./support/pinned";
import { filterChoice, listAnyFormat } from "./support/catalog-filters";
import { drag, handle } from "./support/range-slider";
import { scrollToEnd } from "./support/riftbound-gallery";

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:5173";
const entry = `${origin}/src/games/riftbound/local/index.html`;
const storePath = "/src/games/riftbound/local/collectionFixtures.ts";
async function state(page: Page) {
  return page.evaluate(
    async (path) =>
      structuredClone((await import(path)).collectionFixtureStore("a")),
    storePath
  );
}
/** The open Deck's name: a field inside the page's h1. */
const deckName = (page: Page) =>
  page.locator("h1").getByRole("textbox", { name: "Deck name", exact: true });
/** The save label beside the Deck name: "Saving…", "Saved" or "Not saved". */
const saveLabel = (page: Page) => page.locator("[data-save-status]");
/** Renames the open Deck from its name field, and waits until the rename is saved. */
async function renameDeck(page: Page, name: string) {
  await deckName(page).fill(name);
  await deckName(page).press("Enter");
  await expect(saveLabel(page)).toHaveText("Saved", { timeout: 10000 });
  await expect(deckName(page)).toHaveValue(name);
}
/** Opens Delete Deck… from the More Deck actions menu. */
async function openDelete(page: Page) {
  await page
    .getByRole("button", { name: "More Deck actions", exact: true })
    .click();
  await page
    .getByRole("menuitem", { name: "Delete Deck…", exact: true })
    .click();
  return page.getByRole("dialog", { name: "Delete Deck", exact: true });
}
const deckPanel = (page: Page) =>
  page.getByRole("tabpanel", { name: /^Deck / });
const editLine = (page: Page, card: string) =>
  deckPanel(page).getByRole("button", { name: `Edit ${card}`, exact: true });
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
/** First Light's lines as the Deck List holds them, whatever group each is drawn in. */
const savedOrder = (page: Page) =>
  page.evaluate(async (path) => {
    const { collectionFixtureStore } = await import(path);
    const { deckListHeaders } =
      await import("/src/games/riftbound/local/deckListFixtures.ts");
    return deckListHeaders(collectionFixtureStore("a"))
      .get("deck-1")!
      .lines.map((line) => `${line.edition.name} ${line.edition.finish}`);
  }, storePath);
/** Adds one copy of a card to the open Deck's Deck List from the Library, and goes back to the Deck List. */
async function addFromLibrary(page: Page, card: string) {
  await page.getByRole("tab", { name: "Library", exact: true }).click();
  const library = page.getByRole("tabpanel", { name: "Library" });
  await library
    .getByRole("button", { name: `Add ${card}`, exact: true })
    .click();
  await expect(saveLabel(page)).toHaveText("Saved");
  await page.getByRole("tab", { name: /^Deck / }).click();
}
/** Drags the line `from` with the mouse onto the first quarter of `to`: its top in Rows, its left in Spread. */
async function dragOnto(
  page: Page,
  from: Locator,
  to: Locator,
  axis: "x" | "y" = "y"
) {
  for (const each of [from, to])
    await each.evaluate((element) =>
      element.scrollIntoView({ block: "center" })
    );
  const start = (await from.boundingBox())!;
  const end = (await to.boundingBox())!;
  const x = start.x + start.width / 2;
  const y = start.y + start.height / 2;
  await page.mouse.move(x, y);
  await page.mouse.down();
  await page.mouse.move(x + 8, y - 8, { steps: 2 });
  await page.mouse.move(
    end.x + end.width * (axis === "x" ? 0.2 : 0.5),
    end.y + end.height * (axis === "x" ? 0.5 : 0.25),
    { steps: 8 }
  );
  await page.mouse.up();
}
for (const width of [1280, 375]) {
  const height = width === 375 ? 812 : 800;
  test(`Deck fixture journeys, history, copy edits and isolation at ${width}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    const shot = async (name: string) => {
      const path = info.outputPath(name);
      await page.screenshot({ path, fullPage: true });
      await info.attach(name, { path, contentType: "image/png" });
    };
    const calls: string[] = [];
    page.on("request", (r) => {
      if (/^\/(api|auth)(\/|$)/.test(new URL(r.url()).pathname))
        calls.push(r.url());
    });
    await page.addInitScript(() =>
      localStorage.setItem(
        "prizecheck:workspace:preferences:v1:1",
        "decks-sentinel"
      )
    );
    await page.goto(entry);
    // Let the Catalog render its tiles first, so they sit hidden behind the Decks view every run.
    await expect(
      page
        .getByRole("region", { name: "Catalog results" })
        .getByText("Artwork unavailable")
        .first()
    ).toBeVisible();
    const nav = page.getByRole("navigation", {
      name: width === 375 ? "Mobile navigation" : "Main navigation",
      exact: true,
    });
    const decksNav = nav.getByRole("button", { name: "Decks", exact: true });
    await decksNav.focus();
    await page.keyboard.press("Enter");
    await expect(decksNav).toHaveAttribute("aria-current", "page");
    await expect(
      page.getByRole("heading", { name: "Decks", exact: true })
    ).toBeFocused();
    await expect(
      page.getByRole("button", { name: "First Light 9 cards in this Deck" })
    ).toBeVisible();
    await shot(`decks-index-${width}.png`);
    await page
      .getByRole("button", { name: "First Light 9 cards in this Deck" })
      .click();
    await expect(deckName(page)).toHaveValue("First Light");
    // The Catalog stays mounted, hidden, ahead of the Decks view; a page-wide match can land on its tiles once they load.
    await expect(
      page
        .getByRole("tabpanel", { name: /^Deck / })
        .getByRole("button", { name: /^Edit / })
        .first()
    ).toBeVisible();
    await shot(`deck-editor-${width}.png`);
    await page.getByRole("tab", { name: "Library", exact: true }).click();
    await expect(page.getByRole("tabpanel", { name: "Library" })).toBeVisible();
    await expect(
      page.getByRole("button", {
        name: "Add Ember Scout Standard",
        exact: true,
      })
    ).toBeVisible();
    await shot(`deck-library-${width}.png`);
    await page.goBack();
    await expect(page.getByRole("tabpanel", { name: /^Deck / })).toBeVisible();
    await page.goForward();
    await expect(page.getByRole("tabpanel", { name: "Library" })).toBeVisible();
    await page
      .getByRole("button", { name: "Add Ember Scout Standard", exact: true })
      .click();
    await expect(saveLabel(page)).toHaveText("Saved");
    await page.getByRole("tab", { name: "Deck 10", exact: true }).click();
    const edit = page.getByRole("button", {
      name: "Edit Ember Scout Standard",
      exact: true,
    });
    await edit.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", {
      name: "Ember Scout",
      exact: true,
    });
    await expect(
      sheet.getByText("2 in this Deck", { exact: true })
    ).toBeVisible();
    await expect(
      sheet.getByText("3 in Unsorted", { exact: true })
    ).toBeVisible();
    await shot(`deck-copy-sheet-${width}.png`);
    if (width === 375) {
      await expectTouchTarget(
        sheet.getByRole("button", { name: "Increase quantity" })
      );
    }
    await sheet
      .getByRole("button", { name: "Increase quantity" })
      .evaluate((button) => {
        button.click();
        button.click();
        button.click();
      });
    await expect(
      sheet.getByText("6 on Deck List", { exact: true })
    ).toBeVisible();
    await expect(saveLabel(page)).toHaveText("Saved");
    await sheet.getByRole("button", { name: "Decrease quantity" }).click();
    await expect(
      sheet.getByText("5 on Deck List", { exact: true })
    ).toBeVisible();
    await expect(saveLabel(page)).toHaveText("Saved");
    await page.goBack();
    await expect(
      page.getByRole("tabpanel", { name: "Library", exact: true })
    ).toBeVisible();
    await expect(sheet).not.toBeVisible();
    await expect(
      page.getByRole("heading", { name: "First Light", exact: true })
    ).toBeFocused();
    await page.goForward();
    await expect(page.getByRole("tabpanel", { name: /^Deck / })).toBeVisible();
    await expect(sheet).not.toBeVisible();
    await edit.focus();
    await page.keyboard.press("Enter");
    await expect(sheet).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(edit).toBeFocused();
    if (width === 375) {
      await expect
        .poll(async () => {
          const box = await edit.boundingBox();
          return box ? box.y + box.height : Infinity;
        })
        .toBeLessThanOrEqual(height - 56);
    }
    await page
      .getByRole("button", { name: "‹ All Decks", exact: true })
      .click();
    await expect(
      page.getByRole("button", {
        name: "First Light 12 cards in this Deck",
        exact: true,
      })
    ).toBeVisible();
    await page
      .getByRole("button", {
        name: "First Light 12 cards in this Deck",
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("tab", { name: "Deck 12", exact: true })
    ).toBeVisible();
    await renameDeck(page, "Dawn patrol");
    const deletion = await openDelete(page);
    await expect(
      deletion.getByText(/Its cards return to Unsorted/)
    ).toBeVisible();
    await deletion.getByLabel("Deck Name").fill("Dawn patrol");
    await deletion
      .getByRole("button", { name: "Delete Deck", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Decks", exact: true })
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (await state(page)).rows.find(
            (r: { locationId: string; edition: { id: string } }) =>
              r.locationId === "1" && r.edition.id === "1"
          )?.quantity
      )
      .toBe(5);
    await nav.getByRole("button", { name: "Collection", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "All Owned", exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("button", { name: "Dawn patrol", exact: true })
    ).toHaveCount(0);
    await expect(
      page
        .getByRole("region", { name: "Collection results" })
        .getByRole("button", {
          name: "Ember Scout, FL 001, Standard, Unsorted",
          exact: true,
        })
    ).toHaveCount(5);
    await decksNav.click();
    await page.getByRole("button", { name: "New Deck", exact: true }).click();
    await expect(deckName(page)).toBeFocused();
    await deckName(page).fill("Fresh deck");
    await deckName(page).press("Enter");
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(page).toHaveURL(/[#&]deck=(?!new(&|$))[^&]+/);
    await page
      .getByRole("button", { name: "‹ All Decks", exact: true })
      .click();
    await expect(
      page.getByRole("button", { name: "Fresh deck 0 cards in this Deck" })
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Fresh deck 0 cards in this Deck" })
      .click();
    await expect(
      page.getByText("This Deck is empty. Add cards from the Library.")
    ).toBeVisible();
    await nav.getByRole("button", { name: "Collection", exact: true }).click();
    await page
      .getByRole("region", { name: "Collection results" })
      .getByRole("button", {
        name: "Ember Scout, FL 001, Standard, Unsorted",
        exact: true,
      })
      .first()
      .click();
    if (width === 375) {
      await page
        .getByRole("dialog")
        .getByRole("button", { name: "Move…", exact: true })
        .click();
    } else {
      await page.getByRole("button", { name: "Actions", exact: true }).focus();
      await page.keyboard.press("Enter");
      await page.keyboard.press("Enter");
    }
    const move = page.getByRole("dialog", { name: "Move 1 Copy", exact: true });
    await move
      .getByRole("combobox", { name: "Location" })
      .selectOption("deck-2");
    await move
      .getByRole("button", { name: "Move 1 Copy", exact: true })
      .click();
    const notifications = page.getByRole("region", { name: "Notifications" });
    await expect(notifications).toContainText("Moved 1 copy to New ideas");
    await decksNav.click();
    await page
      .getByRole("button", {
        name: "New ideas 1 cards in this Deck",
        exact: true,
      })
      .click();
    await expect(
      page.getByRole("tabpanel", { name: /^Deck / }).getByText(/In This Deck 1/)
    ).toBeVisible();
    await notifications
      .getByRole("button", { name: "Undo", exact: true })
      .click();
    await expect(
      page.getByRole("tabpanel", { name: /^Deck / }).getByText(/In This Deck 0/)
    ).toBeVisible();
    await expect(
      page.getByRole("tab", { name: "Deck 1", exact: true })
    ).toBeVisible();
    await page.goto(`${entry}?owner=b#riftbound:section=decks&deck=deck-1`);
    await expect(
      page.getByRole("heading", { name: "Beacon Brigade", exact: true })
    ).toBeVisible();
    await expect(
      page.getByText("Forgotten Sentinel", { exact: true })
    ).toHaveCount(0);
    expect(
      await page.evaluate(() =>
        localStorage.getItem("prizecheck:workspace:preferences:v1:1")
      )
    ).toBe("decks-sentinel");
    expect(calls).toEqual([]);
  });
  test(`the Library folds its filters behind Filters, and keeps its search and Filters pinned while its cards scroll at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}#riftbound:section=decks&deck=deck-1&deckTab=library`
    );
    const library = page.getByRole("tabpanel", { name: "Library" });
    // The cards listed, by their Add buttons, in order.
    const listed = () =>
      library
        .getByRole("button", { name: /^Add / })
        .evaluateAll((buttons) =>
          buttons.map((b) => b.getAttribute("aria-label")!.slice(4))
        );
    /** Every card listed: the Library loads the later ones as it is scrolled. */
    const allListed = async (labels: string[]) => {
      await scrollToEnd(
        page,
        library.getByRole("button", { name: /^Add / }),
        labels.length
      );
      expect(await listed()).toEqual(labels);
      await page.evaluate(() => window.scrollTo(0, 0));
    };
    const guardians = (from: number, to: number) =>
      Array.from(
        { length: to - from + 1 },
        (_, i) => `Shore Guardian ${from + i} Standard`
      );
    // Only legal cards at first: Quiet Resolve is Unknown and Moonlit Crossing is banned.
    const legal = [
      "Ember Scout Standard",
      "Ember Scout Foil",
      "Ember Scout Showcase",
      ...guardians(1, 9),
    ];
    await allListed(legal);
    const filters = library.getByRole("button", { name: /^Filters\b/ });
    const on = library.getByRole("list", { name: "Filters on" });
    const show = library.getByRole("radiogroup", { name: "Show", exact: true });
    const set = library.getByRole("group", { name: "Set", exact: true });
    // Only the search, Filters and the filter that is on show at first (#876).
    await expect(filters).toHaveAccessibleName("Filters, 1 active");
    await expect(on.getByRole("button")).toHaveText(["Legal in Standard"]);
    await expect(show).toBeHidden();

    // A search for a card that isn't legal finds nothing, with the filter that hides it still in view.
    const search = library.getByRole("searchbox", {
      name: "Search the library",
    });
    await search.fill("Moonlit");
    await expect(library.getByText("No cards match.")).toBeVisible();
    await on
      .getByRole("button", {
        name: "Remove filter: Legal in Standard",
        exact: true,
      })
      .click();
    await expect.poll(listed).toEqual(["Moonlit Crossing Standard"]);
    await expect(filters).toHaveAccessibleName("Filters");
    await expect(filters).toBeFocused();
    await expect(on).toHaveCount(0);
    await search.fill("");
    await allListed([
      "Ember Scout Standard",
      "Ember Scout Foil",
      "Quiet Resolve Standard",
      "Moonlit Crossing Standard",
      "Ember Scout Showcase",
      ...guardians(1, 9),
    ]);

    await filters.click();
    await expect(filterChoice(library, "Format", "Any")).toBeChecked();
    // The Catalog's own filters (#883): what a card is, and its costs.
    const type = library.getByRole("radiogroup", {
      name: "Card Type",
      exact: true,
    });
    await type.getByRole("radio", { name: "Battlefield", exact: true }).click();
    await expect.poll(listed).toEqual(["Moonlit Crossing Standard"]);
    await type.getByRole("radio", { name: "Any", exact: true }).click();
    const lowest = handle(library, "Lowest", "Energy Cost");
    await drag(lowest, 8, width === 375);
    await expect.poll(listed).toEqual(guardians(8, 9));
    await lowest.press("Home");
    await expect(filters).toHaveAccessibleName("Filters");
    await expect(
      show.getByRole("radio", { name: "All", exact: true })
    ).toBeChecked();
    await show.getByRole("radio", { name: "Owned", exact: true }).click();
    await expect(filters).toHaveAccessibleName("Filters, 1 active");
    await allListed([
      "Ember Scout Standard",
      "Ember Scout Foil",
      "Moonlit Crossing Standard",
      ...guardians(1, 9),
    ]);
    // Set is one chip naming the choice, which opens the Catalog's set picker, so a long set list never grows the
    // pinned panel.
    const picker = set.getByRole("button", { name: "Any Set", exact: true });
    if (width === 375) await expectTouchTarget(picker);
    await picker.click();
    const choose = page.getByRole("dialog", { name: "Choose a Set" });
    await choose
      .getByRole("button", { name: "Distant Shores", exact: true })
      .click();
    await expect(choose).toBeHidden();
    await expect(
      set.getByRole("button", { name: "Distant Shores", exact: true })
    ).toBeFocused();
    await expect(filters).toHaveAccessibleName("Filters, 2 active");
    await expect.poll(listed).toEqual(guardians(1, 9));

    // Closed, each filter on is a chip under the search, and its × turns it off.
    await filters.click();
    await expect(show).toBeHidden();
    await expect(on.getByRole("button")).toHaveText([
      "Owned",
      "Distant Shores",
    ]);
    await on
      .getByRole("button", { name: "Remove filter: Owned", exact: true })
      .click();
    await expect(filters).toHaveAccessibleName("Filters, 1 active");
    await expect
      .poll(listed)
      .toEqual(["Ember Scout Showcase", ...guardians(1, 9)]);
    await expect(
      on.getByRole("button", { name: "Remove filter: Distant Shores" })
    ).toBeFocused();

    // Scrolled further than the heading is from the top, the cards go and the heading, search and Filters stay,
    // under the app's header rather than behind it.
    await library.evaluate((section) => {
      const filler = document.createElement("div");
      filler.style.height = "4000px";
      section.append(filler);
    });
    await page.evaluate(() => window.scrollBy(0, 900));
    await expect(
      library.getByRole("button", { name: "Add Ember Scout Showcase" })
    ).not.toBeInViewport();
    const heading = library.getByRole("heading", { name: "Library" });
    for (const pinned of [
      heading,
      library.getByRole("searchbox", { name: "Search the library" }),
      filters,
    ])
      await expect(pinned).toBeInViewport({ ratio: 1 });
    await expect
      .poll(() =>
        heading.evaluate((element) => {
          const box = element.getBoundingClientRect();
          const hit = document.elementFromPoint(
            box.left + 2,
            box.top + box.height / 2
          );
          return !!hit && element.contains(hit);
        })
      )
      .toBe(true);
    // Flush under the app header, so no scrolled card shows between them (#890).
    await expectFlushPinned(heading, page.getByRole("banner"));
  });
  test(`the Library keeps its Format between tabs, and starts on Legal in Standard in another Deck at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}#riftbound:section=decks&deck=deck-1&deckTab=library`
    );
    const library = page.getByRole("tabpanel", { name: "Library" });
    const banned = library.getByRole("button", {
      name: "Add Moonlit Crossing Standard",
      exact: true,
    });
    const legalOnly = library.getByRole("button", {
      name: "Remove filter: Legal in Standard",
      exact: true,
    });
    await expect(legalOnly).toBeVisible();
    await listAnyFormat(library);
    await expect(banned).toBeVisible();
    await page.getByRole("tab", { name: /^Deck/ }).click();
    await expect(library).toHaveCount(0);
    await page.getByRole("tab", { name: "Library", exact: true }).click();
    await expect(banned).toBeVisible();
    await expect(legalOnly).toHaveCount(0);

    await page.getByRole("button", { name: "‹ All Decks" }).click();
    await page.getByRole("button", { name: "New Deck", exact: true }).click();
    await expect(legalOnly).toBeVisible();
    await expect(
      library.getByRole("button", { name: "Add Ember Scout Standard" })
    ).toBeVisible();
    await expect(banned).toHaveCount(0);
  });
  test(`removing a retained line preserves its copies and returns focus at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry}#riftbound:section=decks&deck=deck-1`);
    await page
      .getByRole("button", {
        name: "Edit Forgotten Sentinel Standard",
        exact: true,
      })
      .click();
    const sheet = page.getByRole("dialog", {
      name: "Forgotten Sentinel",
      exact: true,
    });
    await sheet
      .getByRole("button", { name: "Decrease quantity", exact: true })
      .click();
    await expect(sheet).not.toBeVisible();
    await expect(
      page.getByRole("heading", { name: "First Light", exact: true })
    ).toBeFocused();
    await expect(
      page.getByRole("tab", { name: "Deck 8", exact: true })
    ).toBeVisible();
    await expect
      .poll(
        async () =>
          (await state(page)).rows.find(
            (row: { edition: { id: string } }) => row.edition.id === "retained"
          )?.quantity
      )
      .toBe(1);
    await page.getByRole("tab", { name: "Library", exact: true }).click();
    await page.goBack();
    await expect(
      page.getByRole("tab", { name: "Deck 8", exact: true })
    ).toHaveAttribute("aria-selected", "true");
    await expect(page.getByRole("dialog")).toHaveCount(0);
  });
  test(`corrects refused create and rename names at ${width}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry}#riftbound:section=decks`);
    await page.getByRole("button", { name: "New Deck", exact: true }).click();
    // A name another Deck has, in another case: the new Deck stays unmade, its field focused with the typed text and
    // the reason under it, and no Try again.
    await deckName(page).fill("first light");
    await deckName(page).press("Enter");
    await expect(page.getByRole("alert")).toHaveText(
      "Choose a different Deck name."
    );
    await expect(deckName(page)).toBeFocused();
    await expect(deckName(page)).toHaveValue("first light");
    await expect(deckName(page)).toBeEditable();
    await expect(page).toHaveURL(/[#&]deck=new&/);
    await expect(
      page.getByRole("button", { name: "Try Again", exact: true })
    ).toHaveCount(0);
    await deckName(page).fill("Corrected create");
    await deckName(page).press("Enter");
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(page).toHaveURL(/[#&]deck=(?!new(&|$))[^&]+/);
    await page
      .getByRole("button", { name: "‹ All Decks", exact: true })
      .click();
    await expect(
      page.getByRole("button", {
        name: "Corrected create 0 cards in this Deck",
      })
    ).toBeVisible();
    await page
      .getByRole("button", { name: "First Light 9 cards in this Deck" })
      .click();
    // A name another Deck has: the field stays focused with the typed text, marked invalid, with the reason under it.
    await deckName(page).fill("New ideas");
    await deckName(page).press("Enter");
    await expect(page.getByRole("alert")).toHaveText(
      "Choose a different Deck name."
    );
    await expect(deckName(page)).toBeFocused();
    await expect(deckName(page)).toHaveValue("New ideas");
    await expect(deckName(page)).toHaveAttribute("aria-invalid", "true");
    await expect(saveLabel(page)).toHaveText("Not saved");
    await page.screenshot({
      path: info.outputPath(`rename-refusal-${width}.png`),
      fullPage: true,
    });
    // Leaving it with the same text puts the saved name back without asking again.
    await deckName(page).press("Tab");
    await expect(deckName(page)).toHaveValue("First Light");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(saveLabel(page)).toHaveText("Saved");
    await renameDeck(page, "Corrected rename");
  });
  test(`slow rename preserves queued edits and retained refusal recovers at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1&deckTab=library`
    );
    const add = page.getByRole("button", {
      name: "Add Ember Scout Standard",
      exact: true,
    });
    await add.evaluate((button) => {
      button.click();
      button.click();
    });
    await expect(saveLabel(page)).toHaveText("Saving…");
    await renameDeck(page, "Slow renamed");
    await page.getByRole("tab", { name: "Deck 11", exact: true }).click();
    await page
      .getByRole("button", { name: "Edit Ember Scout Standard", exact: true })
      .click();
    await expect(
      page.getByRole("dialog").getByText("4 on Deck List", { exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", {
        name: "Edit Forgotten Sentinel Standard",
        exact: true,
      })
      .click();
    await page.getByRole("dialog").evaluate((dialog) => {
      (
        dialog.querySelector(
          '[aria-label="Decrease quantity"]'
        ) as HTMLButtonElement
      ).click();
      (
        dialog.querySelector(
          '[aria-label="Increase quantity"]'
        ) as HTMLButtonElement
      ).click();
    });
    await expect(page.getByRole("alert")).toContainText("can't be added");
    await expect(
      page.getByRole("button", { name: "Retry", exact: true })
    ).toHaveCount(0);
    await expect(saveLabel(page)).toHaveText("Saved");
    await page
      .getByRole("button", { name: "Edit Ember Scout Standard", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Increase quantity", exact: true })
      .click();
    await expect(
      page.getByRole("dialog").getByText("5 on Deck List", { exact: true })
    ).toBeVisible();
    await expect(saveLabel(page)).toHaveText("Saved");
  });
  test(`says a card was refused before the Deck is read again at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry}#riftbound:section=decks&deck=deck-1`);
    await page.evaluate(async () => {
      const path = "/src/games/riftbound/local/deckFixtures.ts";
      const api = (await import(path)).deckFixture("a");
      const write = api.changeDeckList,
        read = api.deck;
      let refused = false;
      const gate = new Promise<void>((resolve) =>
        Object.assign(window, { __answerRead: resolve })
      );
      api.changeDeckList = async (input: unknown, options: unknown) => {
        try {
          return await write(input, options);
        } catch (e) {
          refused = true;
          throw e;
        }
      };
      api.deck = async (id: string, signal: AbortSignal) => {
        const held = refused;
        const detail = await read(id, signal);
        if (held) {
          document.body.dataset.readHeld = "true";
          await gate;
          document.body.dataset.readHeld = "false";
        }
        return detail;
      };
    });
    await page
      .getByRole("button", {
        name: "Edit Forgotten Sentinel Standard",
        exact: true,
      })
      .click();
    await page.getByRole("dialog").evaluate((dialog) => {
      (
        dialog.querySelector(
          '[aria-label="Decrease quantity"]'
        ) as HTMLButtonElement
      ).click();
      (
        dialog.querySelector(
          '[aria-label="Increase quantity"]'
        ) as HTMLButtonElement
      ).click();
    });
    const body = page.locator("body");
    await expect(body).toHaveAttribute("data-read-held", "true");
    await expect(page.getByRole("alert")).toHaveText(
      "That card can't be added any more. Review the Deck List."
    );
    await page.evaluate(() =>
      (window as unknown as { __answerRead: () => void }).__answerRead()
    );
    await expect(body).toHaveAttribute("data-read-held", "false");
    await expect(deckName(page)).toBeEditable();
    await expect(page.getByRole("alert")).toHaveText(
      "That card can't be added any more. Review the Deck List."
    );
  });
  for (const mixed of [false, true]) {
    test(`retained refusal preserves ${mixed ? "mixed batch" : "later queued"} changes at ${width}`, async ({
      page,
    }) => {
      await page.setViewportSize({ width, height });
      await page.goto(
        `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
      );
      await expect(deckName(page)).toHaveValue("First Light");
      const calls: {
        listRevision: number;
        changes: { editionId: string; quantity: string }[];
      }[] = [];
      page.on("console", (message) => {
        if (message.text().startsWith("deck-write "))
          calls.push(JSON.parse(message.text().slice(11)));
      });
      await page.evaluate(async () => {
        const path = "/src/games/riftbound/local/deckFixtures.ts";
        const api = (await import(path)).deckFixture("a", "decks-slow");
        const original = api.changeDeckList;
        api.changeDeckList = async (input: unknown, options: unknown) => {
          console.debug("deck-write " + JSON.stringify(input));
          return original(input, options);
        };
      });
      await page
        .getByRole("button", {
          name: "Edit Forgotten Sentinel Standard",
          exact: true,
        })
        .click();
      await page.getByRole("dialog").evaluate((dialog) => {
        (
          dialog.querySelector(
            '[aria-label="Decrease quantity"]'
          ) as HTMLButtonElement
        ).click();
        (
          dialog.querySelector(
            '[aria-label="Increase quantity"]'
          ) as HTMLButtonElement
        ).click();
      });
      if (!mixed) await expect.poll(() => calls.length).toBe(2);
      await page.keyboard.press("Escape");
      await page
        .getByRole("button", { name: "Edit Ember Scout Standard", exact: true })
        .click();
      await page
        .getByRole("button", { name: "Increase quantity", exact: true })
        .click();
      await expect(page.getByRole("alert")).toContainText(
        "Your other changes are still being saved"
      );
      await expect(
        page.getByRole("button", { name: "Retry", exact: true })
      ).toHaveCount(0);
      await expect(page.getByRole("alert")).toContainText(
        "Your other changes were saved",
        { timeout: 10000 }
      );
      expect(calls).toHaveLength(3);
      expect(calls[1].changes).toHaveLength(mixed ? 2 : 1);
      expect(calls[2]).toMatchObject({
        listRevision: 2,
        changes: [{ editionId: "1", quantity: "3" }],
      });
      const final = await page.evaluate(async () => {
        const decksPath = "/src/games/riftbound/local/deckFixtures.ts";
        return (await import(decksPath))
          .deckFixture("a", "decks-slow")
          .deck("deck-1", new AbortController().signal);
      });
      expect(final.listRevision).toBe(3);
      expect(
        final.lines.find(
          (line: { edition: { id: string } }) => line.edition.id === "1"
        ).quantity
      ).toBe("3");
      expect(
        final.lines.some(
          (line: { edition: { id: string } }) => line.edition.id === "retained"
        )
      ).toBe(false);
    });
  }
  test(`isolates available new additions from a retained refusal at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
    );
    await page
      .getByRole("button", {
        name: "Edit Forgotten Sentinel Standard",
        exact: true,
      })
      .click();
    await page.getByRole("dialog").evaluate((dialog) => {
      (
        dialog.querySelector(
          '[aria-label="Decrease quantity"]'
        ) as HTMLButtonElement
      ).click();
      (
        dialog.querySelector(
          '[aria-label="Increase quantity"]'
        ) as HTMLButtonElement
      ).click();
    });
    await page.keyboard.press("Escape");
    await page.getByRole("tab", { name: "Library", exact: true }).click();
    await listAnyFormat(page.getByRole("tabpanel", { name: "Library" }));
    await page
      .getByRole("button", {
        name: "Add Moonlit Crossing Standard",
        exact: true,
      })
      .click();
    await expect(page.getByRole("alert")).toContainText(
      "Your other changes were saved",
      { timeout: 15000 }
    );
    const final = await page.evaluate(async () => {
      const path = "/src/games/riftbound/local/deckFixtures.ts";
      return (await import(path))
        .deckFixture("a", "decks-slow")
        .deck("deck-1", new AbortController().signal);
    });
    expect(
      final.lines.find((l: { edition: { id: string } }) => l.edition.id === "4")
        .quantity
    ).toBe("1");
    expect(
      final.lines.some(
        (l: { edition: { id: string } }) => l.edition.id === "retained"
      )
    ).toBe(false);
  });
  test(`immediate second rename and delete use the returned Location at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
    );
    for (const name of ["First rename", "Second rename"])
      await renameDeck(page, name);
    const dialog = await openDelete(page);
    await expect(dialog).toContainText("Type Second rename exactly");
    await dialog.getByLabel("Deck Name").fill("Second rename");
    await dialog
      .getByRole("button", { name: "Delete Deck", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Decks", exact: true })
    ).toBeVisible();
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
  test(`background Location refresh preserves a locked Delete confirmation at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
    );
    await expect(deckName(page)).toHaveValue("First Light");
    await page.evaluate(async () => {
      const path = "/src/games/riftbound/local/deckFixtures.ts";
      const api = (await import(path)).deckFixture("a", "decks-slow");
      const read = api.deck,
        remove = api.deleteDeck;
      let refreshed = false,
        failed = false;
      api.deck = async (id: string, signal: AbortSignal) => {
        if (!refreshed) {
          refreshed = true;
          await api.renameDeck(
            { id, name: "Background rename", version: 2 },
            { signal, idempotencyKey: crypto.randomUUID() }
          );
        }
        return read(id, signal);
      };
      api.deleteDeck = async (input: unknown, options: unknown) => {
        if (!failed) {
          failed = true;
          throw new Error("Uncertain response");
        }
        return remove(input, options);
      };
    });
    await renameDeck(page, "Foreground rename");
    const dialog = await openDelete(page);
    await dialog.getByLabel("Deck Name").fill("Foreground rename");
    await dialog
      .getByRole("button", { name: "Delete Deck", exact: true })
      .click();
    await expect(dialog.getByLabel("Deck Name")).toBeDisabled();
    // The response was uncertain: the attempt, its key and its version stay,
    // even once a background read shows the Deck was renamed.
    await expect(dialog).toContainText("may not have been saved", {
      timeout: 10000,
    });
    await expect(dialog.getByLabel("Deck Name")).toBeDisabled();
    await expect(dialog.getByLabel("Deck Name")).toHaveValue(
      "Foreground rename"
    );
    // Retry replays the original attempt; the server refuses it definitively
    // because it never applied and the Deck has moved on.
    await dialog.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(dialog).toContainText("Type Background rename exactly", {
      timeout: 10000,
    });
    await expect(dialog.getByLabel("Deck Name")).toBeEnabled();
    await expect(dialog.getByLabel("Deck Name")).toHaveValue(
      "Foreground rename"
    );
    await expect(
      dialog.getByRole("button", { name: "Delete Deck", exact: true })
    ).toBeDisabled();
    await dialog.getByLabel("Deck Name").fill("Background rename");
    await dialog
      .getByRole("button", { name: "Delete Deck", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Decks", exact: true })
    ).toBeVisible();
  });
  test(`a background Location refresh keeps the Deck name being typed, and Enter saves it at the new version at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
    );
    await expect(deckName(page)).toHaveValue("First Light");
    // The first read of the Deck after this, the one the collector's own rename starts, finds it renamed elsewhere.
    await page.evaluate(async () => {
      const path = "/src/games/riftbound/local/deckFixtures.ts";
      const api = (await import(path)).deckFixture("a", "decks-slow");
      const read = api.deck;
      let refreshed = false;
      api.deck = async (id: string, signal: AbortSignal) => {
        const first = !refreshed;
        if (first) {
          refreshed = true;
          await api.renameDeck(
            { id, name: "Background rename", version: 2 },
            { signal, idempotencyKey: crypto.randomUUID() }
          );
        }
        const detail = await read(id, signal);
        // Two frames after the answer, so the page has taken it in.
        if (first)
          requestAnimationFrame(() =>
            requestAnimationFrame(() => {
              document.body.dataset.refreshed = "true";
            })
          );
        return detail;
      };
    });
    await renameDeck(page, "Foreground rename");
    await deckName(page).fill("My retained draft");
    await expect(page.locator("body")).toHaveAttribute(
      "data-refreshed",
      "true",
      { timeout: 10000 }
    );
    await expect(deckName(page)).toHaveValue("My retained draft");
    await expect(deckName(page)).toBeFocused();
    // Sent at the version the refresh brought, so it isn't refused as stale.
    await deckName(page).press("Enter");
    await expect(saveLabel(page)).toHaveText("Saved", { timeout: 10000 });
    await expect(deckName(page)).toHaveValue("My retained draft");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect
      .poll(
        async () =>
          (await state(page)).locations.find(
            (location: { id: string }) => location.id === "deck-1"
          )?.name
      )
      .toBe("My retained draft");
  });
  // The Deck's sheet closes as soon as a removed line leaves the list, so a
  // collector cannot click the refused line again from the page. This spec
  // builds its own DeckEdits instance in the page and drives it against the
  // same slow fixture and a real browser clock: it covers the queue, not the
  // page's mounted queue.
  for (const reclick of ["again", "to zero"])
    test(`keeps an available new Edition when a refused line is changed ${reclick} while its batch is in flight at ${width}`, async ({
      page,
    }) => {
      test.setTimeout(90000);
      await page.setViewportSize({ width, height });
      await page.goto(
        `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
      );
      const result = await page.evaluate(async (again) => {
        const { DeckEdits } = await import(
          "/src/games/riftbound/deckEdits.ts" as string
        );
        const api = (
          await import("/src/games/riftbound/local/deckFixtures.ts" as string)
        ).deckFixture("a", "decks-slow");
        const signal = new AbortController().signal;
        const sent: string[][] = [];
        let started!: () => void;
        const second = new Promise<void>((r) => {
          started = r;
        });
        const writer = {
          owner: "a",
          changeDeckList: (
            input: { changes: { editionId: string }[] },
            o: unknown
          ) => {
            sent.push(input.changes.map((c) => c.editionId));
            if (sent.length === 2) started();
            return api.changeDeckList(input, o);
          },
        };
        const edits = new DeckEdits(
          await api.deck("deck-1", signal),
          writer,
          () => {}
        );
        edits.reload = (s: AbortSignal) => api.deck("deck-1", s);
        edits.adjust("retained", -1n);
        edits.adjust("retained", 1n);
        edits.adjust("4", 1n);
        await second;
        edits.adjust("retained", again ? 1n : -1n);
        for (let i = 0; i < 200 && edits.busy; i++)
          await new Promise((r) => setTimeout(r, 100));
        const final = await api.deck("deck-1", signal);
        const quantity = (id: string) =>
          final.lines.find(
            (l: { edition: { id: string } }) => l.edition.id === id
          )?.quantity ?? "0";
        const out = {
          sent,
          busy: edits.busy,
          four: quantity("4"),
          retained: quantity("retained"),
          pending: edits.quantity("retained"),
        };
        edits.dispose();
        return out;
      }, reclick === "again");
      expect(result).toMatchObject({
        busy: false,
        four: "1",
        retained: "0",
        pending: 0n,
      });
      expect(result.sent.slice(1)).toEqual(
        reclick === "again"
          ? [["retained", "4"], ["retained"], ["4"]]
          : [["retained", "4"], ["4"]]
      );
    });
  test(`tells a refusal and a change elsewhere apart at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
    );
    await page.evaluate(async () => {
      const path = "/src/games/riftbound/local/deckFixtures.ts";
      const hooks = "/src/games/riftbound/local/deckTestHooks.ts";
      const api = (await import(path)).deckFixture("a", "decks-slow");
      const { changeFixtureDeckLine } = await import(hooks);
      const write = api.changeDeckList,
        read = api.deck;
      let armed = false;
      api.changeDeckList = async (input: unknown, options: unknown) => {
        try {
          return await write(input, options);
        } catch (e) {
          armed = true;
          throw e;
        }
      };
      api.deck = async (id: string, signal: AbortSignal) => {
        if (armed) {
          armed = false;
          changeFixtureDeckLine("a", "deck-1", "1", 7);
        }
        return read(id, signal);
      };
    });
    await page
      .getByRole("button", {
        name: "Edit Forgotten Sentinel Standard",
        exact: true,
      })
      .click();
    await page.getByRole("dialog").evaluate((dialog) => {
      (
        dialog.querySelector(
          '[aria-label="Decrease quantity"]'
        ) as HTMLButtonElement
      ).click();
      (
        dialog.querySelector(
          '[aria-label="Increase quantity"]'
        ) as HTMLButtonElement
      ).click();
    });
    await page.keyboard.press("Escape");
    await page
      .getByRole("button", { name: "Edit Ember Scout Standard", exact: true })
      .click();
    await page
      .getByRole("button", { name: "Increase quantity", exact: true })
      .click();
    await expect(page.getByRole("alert")).toHaveText(
      "That card can't be added any more, and this Deck changed, so some changes weren’t saved. Review the Deck List.",
      { timeout: 15000 }
    );
  });
  test(`the Deck name field through version changes at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
    );
    type Hooks = {
      __arm: () => void;
      __listRelease: () => void;
      __renameRelease: () => void;
      __listDone: boolean;
      __renameApplied: boolean;
      __holdRename: boolean;
      __renameRaw: (...args: unknown[]) => Promise<unknown>;
    };
    await page.evaluate(async () => {
      const path = "/src/games/riftbound/local/deckFixtures.ts";
      const api = (await import(path)).deckFixture("a", "decks-slow");
      const w = window as unknown as Hooks & Record<string, Promise<void>>;
      // Each arm() makes the next list write and rename wait for a release.
      w.__arm = () => {
        w.__listDone = false;
        w.__renameApplied = false;
        w.__holdRename = true;
        w.__listGate = new Promise<void>((r) => {
          w.__listRelease = r;
        });
        w.__renameGate = new Promise<void>((r) => {
          w.__renameRelease = r;
        });
      };
      w.__holdRename = false;
      w.__renameRaw = api.renameDeck.bind(api);
      const write = api.changeDeckList,
        rename = api.renameDeck;
      api.changeDeckList = async (input: unknown, options: unknown) => {
        if (w.__holdRename) await w.__listGate;
        const result = await write(input, options);
        w.__listDone = true;
        return result;
      };
      api.renameDeck = async (input: unknown, options: unknown) => {
        const result = await rename(input, options);
        w.__renameApplied = true;
        if (w.__holdRename) await w.__renameGate;
        return result;
      };
    });
    const call = (name: "__arm" | "__listRelease" | "__renameRelease") =>
      page.evaluate((n) => (window as unknown as Hooks)[n](), name);
    // On its way, the field can't be changed until the answer comes.
    const start = async (name: string) => {
      await deckName(page).fill(name);
      await deckName(page).press("Enter");
      await expect(deckName(page)).not.toBeEditable();
      await expect(saveLabel(page)).toHaveText("Saving…");
    };
    const addInLibrary = async () => {
      await page.getByRole("tab", { name: "Library", exact: true }).click();
      await page
        .getByRole("button", { name: "Add Ember Scout Standard", exact: true })
        .click();
      await page.getByRole("tab", { name: /^Deck/ }).click();
    };
    const elsewhere = (version: number) =>
      page.evaluate(async (version) => {
        await (window as unknown as Hooks).__renameRaw(
          { id: "deck-1", name: `Elsewhere ${version}`, version },
          {
            signal: new AbortController().signal,
            idempotencyKey: crypto.randomUUID(),
          }
        );
      }, version);
    // 1. The collector's own rename: a list write delivers the version it
    //    produced while the rename is still returning, and is not mistaken
    //    for a change elsewhere.
    await call("__arm");
    await addInLibrary();
    await start("Own rename");
    await page.waitForFunction(
      () => (window as unknown as Hooks).__renameApplied
    );
    await call("__listRelease");
    await page.waitForFunction(() => (window as unknown as Hooks).__listDone);
    await expect(deckName(page)).not.toBeEditable();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await call("__renameRelease");
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(deckName(page)).toHaveValue("Own rename");
    await expect(deckName(page)).toBeEditable();
    await expect(page.getByRole("alert")).toHaveCount(0);
    // 2. Another rename lands while the collector's is still returning: the
    //    field shows the newest name, the one from elsewhere, and nothing is
    //    refused.
    await call("__arm");
    await addInLibrary();
    await start("Mid-flight draft");
    await page.waitForFunction(
      () => (window as unknown as Hooks).__renameApplied
    );
    await elsewhere(3);
    await call("__listRelease");
    await page.waitForFunction(() => (window as unknown as Hooks).__listDone);
    await call("__renameRelease");
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(deckName(page)).toHaveValue("Elsewhere 3");
    await expect(page.getByRole("alert")).toHaveCount(0);
    // 3. A stale rename: someone else renamed first. The Deck is read again,
    //    the typed name stays in the focused field with the reason, and Enter
    //    sends it again at the new version.
    await page.evaluate(() => {
      (window as unknown as Hooks).__holdRename = false;
    });
    void elsewhere(4);
    await start("Stale draft");
    await expect(page.getByRole("alert")).toHaveText(
      "This Deck changed somewhere else, so it wasn't renamed. It's up to date now: try again.",
      { timeout: 15000 }
    );
    await expect(deckName(page)).toHaveValue("Stale draft");
    await expect(deckName(page)).toBeFocused();
    await expect(deckName(page)).not.toHaveAttribute("aria-invalid", "true");
    await deckName(page).press("Enter");
    await expect(saveLabel(page)).toHaveText("Saved", { timeout: 10000 });
    await expect(deckName(page)).toHaveValue("Stale draft");
    await expect(page.getByRole("alert")).toHaveCount(0);
  });
  test(`retries a rename whose response was lost with the same key and applies it once at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
    );
    type Lost = { __listRelease: () => void; __lostRelease: () => void };
    await page.evaluate(async () => {
      const path = "/src/games/riftbound/local/deckFixtures.ts";
      const hooks = "/src/games/riftbound/local/deckTestHooks.ts";
      const api = (await import(path)).deckFixture("a", "decks-slow");
      const { loseNextRenameResponse } = await import(hooks);
      const w = window as unknown as Lost & Record<string, unknown>;
      const listGate = new Promise<void>((r) => {
        w.__listRelease = r;
      });
      const lostGate = new Promise<void>((r) => {
        w.__lostRelease = r;
      });
      w.__lostApplied = false;
      const rename = api.renameDeck.bind(api);
      api.renameDeck = async (...args: unknown[]) => {
        const result = await rename(...args);
        w.__lostApplied = true;
        return result;
      };
      loseNextRenameResponse(api, lostGate);
      const write = api.changeDeckList;
      api.changeDeckList = async (input: unknown, options: unknown) => {
        await listGate;
        const result = await write(input, options);
        w.__listDone = true;
        return result;
      };
    });
    // A list write is in flight when the rename applies; its response is the
    // background read that observes the version the rename produced.
    await page.getByRole("tab", { name: "Library", exact: true }).click();
    await page
      .getByRole("button", { name: "Add Ember Scout Standard", exact: true })
      .click();
    await page.getByRole("tab", { name: /^Deck/ }).click();
    await deckName(page).fill("Lost response rename");
    await deckName(page).press("Enter");
    await page.waitForFunction(
      () => (window as unknown as Record<string, unknown>).__lostApplied
    );
    await page.evaluate(() => (window as unknown as Lost).__listRelease());
    await page.waitForFunction(
      () => (window as unknown as Record<string, unknown>).__listDone
    );
    await page.evaluate(() => (window as unknown as Lost).__lostRelease());
    // No answer: the reason shows under the field, and the save label offers Try again.
    await expect(page.getByRole("alert")).toHaveText(
      "The Deck couldn't be renamed. Check your connection and try again."
    );
    await expect(saveLabel(page)).toContainText("Not saved");
    // The version moved because of the collector's own rename, so nothing says it changed elsewhere.
    await expect(
      page.getByText(/renamed elsewhere|changed elsewhere|somewhere else/)
    ).toHaveCount(0);
    await saveLabel(page)
      .getByRole("button", { name: "Try Again", exact: true })
      .click();
    await expect(saveLabel(page)).toHaveText("Saved", { timeout: 10000 });
    await expect(deckName(page)).toHaveValue("Lost response rename");
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(
      page.getByText(/renamed elsewhere|changed elsewhere|somewhere else/)
    ).toHaveCount(0);
    const location = await page.evaluate(async () => {
      const path = "/src/games/riftbound/local/deckFixtures.ts";
      return (await import(path))
        .deckFixture("a", "decks-slow")
        .deck("deck-1", new AbortController().signal)
        .then((d: { location: unknown }) => d.location);
    });
    // One mutation: version 1 to 2, not 3.
    expect(location).toMatchObject({
      name: "Lost response rename",
      version: 2,
    });
  });
  test(`shows a refused Delete as final and moves focus to Retry after an uncertain one at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry}#riftbound:section=decks&deck=deck-1`);
    await page.evaluate(async () => {
      const path = "/src/games/riftbound/local/deckFixtures.ts";
      const hooks = "/src/games/riftbound/local/deckTestHooks.ts";
      const api = (await import(path)).deckFixture("a");
      (await import(hooks)).occupyUnsortedName("a");
      const remove = api.deleteDeck.bind(api);
      let lost = true;
      api.deleteDeck = async (input: unknown, options: unknown) => {
        if (lost) {
          lost = false;
          throw new Error("Uncertain response");
        }
        return remove(input, options);
      };
    });
    const dialog = await openDelete(page);
    await dialog.getByLabel("Deck Name").fill("First Light");
    const submit = dialog.getByRole("button", {
      name: "Delete Deck",
      exact: true,
    });
    await submit.click();
    // Uncertain: the attempt stays and focus goes to Retry.
    await expect(dialog).toContainText("may not have been saved");
    const retry = dialog.getByRole("button", { name: "Retry", exact: true });
    await expect(retry).toBeFocused();
    await retry.click();
    // The fixture refuses the replay before it mutates: final, field editable.
    await expect(dialog.getByRole("alert")).toContainText(
      "your top-level Unsorted can't hold cards"
    );
    await expect(dialog).not.toContainText("may not have been saved");
    await expect(dialog.getByLabel("Deck Name")).toBeEnabled();
    await expect(dialog.getByLabel("Deck Name")).toBeFocused();
    await page.keyboard.press("Escape");
    await expect(dialog).toHaveCount(0);
    await expect(deckName(page)).toHaveValue("First Light");
  });
  test(`keyboard Deck creation and tab navigation at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry}#riftbound:section=decks`);
    await page.getByRole("button", { name: "New Deck", exact: true }).focus();
    await page.keyboard.press("Enter");
    await expect(deckName(page)).toBeFocused();
    await page.keyboard.type("Keyboard deck");
    await page.keyboard.press("Enter");
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(deckName(page)).toHaveValue("Keyboard deck");
    await page.getByRole("tab", { name: "Library", exact: true }).focus();
    await page.keyboard.press("ArrowRight");
    await expect(
      page.getByRole("tab", { name: "Deck 0", exact: true })
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByText("This Deck is empty. Add cards from the Library.")
    ).toBeVisible();
    await page.getByRole("tab", { name: "Deck 0", exact: true }).focus();
    await page.keyboard.press("ArrowLeft");
    await expect(
      page.getByRole("tab", { name: "Library", exact: true })
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("tabpanel", { name: "Library", exact: true })
    ).toBeVisible();
    await page
      .getByRole("button", { name: "Add Ember Scout Standard", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await expect(
      page.getByRole("tab", { name: "Deck 1", exact: true })
    ).toBeVisible();
  });
  test(`Deck failure, stale, missing and empty states at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry}?decks=decks-empty#riftbound:section=decks`);
    await expect(
      page.getByText("No Decks yet. Create your first Deck.")
    ).toBeVisible();
    await page.goto(`${entry}#riftbound:section=decks&deck=deleted`);
    await expect(
      page.getByRole("heading", { name: "This Deck isn't available" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "This Deck isn't available" })
    ).toBeFocused();
    await page.getByRole("link", { name: "All Decks", exact: true }).click();
    await page.goto(`${entry}?decks=decks-failure#riftbound:section=decks`);
    await expect(page.getByRole("alert")).toContainText("couldn't be loaded");
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await page
      .getByRole("button", { name: "First Light 9 cards in this Deck" })
      .click();
    await page
      .getByRole("button", { name: "Edit Ember Scout Standard", exact: true })
      .click();
    let sheet = page.getByRole("dialog", { name: "Ember Scout", exact: true });
    await sheet.getByRole("button", { name: "Increase quantity" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "Your last Deck List change may not have been saved"
    );
    // The banner's Retry sends it again, so the save label offers no Try again of its own.
    await expect(saveLabel(page)).toHaveText("Not saved");
    await expect(saveLabel(page).getByRole("button")).toHaveCount(0);
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(page.getByRole("alert")).toHaveCount(0);
    await expect(saveLabel(page)).toHaveText("Saved");
    await page.goto(
      `${entry}?decks=deck-stale#riftbound:section=decks&deck=deck-1`
    );
    await page
      .getByRole("button", { name: "Edit Ember Scout Standard", exact: true })
      .click();
    sheet = page.getByRole("dialog", { name: "Ember Scout", exact: true });
    await sheet.getByRole("button", { name: "Increase quantity" }).click();
    await expect(page.getByRole("alert")).toContainText(
      "This Deck changed, so"
    );
    await expect(
      sheet.getByText("3 on Deck List", { exact: true })
    ).toBeVisible();
    await sheet.getByRole("button", { name: "Retry", exact: true }).click();
    await expect(sheet.getByRole("alert")).toHaveCount(0);
    // Nothing is said: the live region of Move earlier and Move later (#880) stays mounted, empty.
    await expect(
      sheet.getByRole("status").filter({ hasText: /\S/ })
    ).toHaveCount(0);
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1&deckTab=library`
    );
    await page
      .getByRole("button", { name: "Add Ember Scout Standard", exact: true })
      .click();
    await expect(saveLabel(page)).toHaveText("Saving…");
    await page
      .getByRole("navigation", {
        name: width === 375 ? "Mobile navigation" : "Main navigation",
        exact: true,
      })
      .getByRole("button", { name: "Catalog", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Catalog", exact: true })
    ).toBeVisible();
    await expect(page.getByText("Saving changes…")).toHaveCount(0);
    await expect(page.getByText(/Deck List changed:|Saved/)).toHaveCount(0);
  });
  test(`the Deck List opens in Rows and switches to Spread and Piles, kept in the address, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry}#riftbound:section=decks&deck=deck-1`);
    const views = page.getByRole("radiogroup", { name: "Deck List view" });
    const line = page.getByRole("button", {
      name: "Edit Ember Scout Standard",
      exact: true,
    });
    // Rows, the default at every width (#878): the quantity, the Edition and one mark per copy.
    await expect(views.getByRole("radio", { name: "Rows" })).toBeChecked();
    await expect(line).toContainText("×2");
    await expect(line.locator("[data-copy-state]")).toHaveCount(2);
    expect(page.url()).not.toContain("layout=");
    // Spread is the tile with the line's quantity and counts; Piles sum each line up.
    await views.getByRole("radio", { name: "Spread" }).click();
    await expect(page).toHaveURL(/[#&]layout=spread(&|$)/);
    await expect(line).toContainText("2 on Deck List");
    await views.getByRole("radio", { name: "Piles" }).click();
    await expect(page).toHaveURL(/[#&]layout=piles(&|$)/);
    await expect(line).toContainText("×2");
    await expect(line).not.toContainText("on Deck List");
    // A reload keeps the view the collector picked.
    await page.reload();
    await expect(views.getByRole("radio", { name: "Piles" })).toBeChecked();
    for (const view of ["Rows", "Spread", "Piles"]) {
      await views.getByRole("radio", { name: view, exact: true }).click();
      await expect(line).toBeVisible();
      expect(
        await page.evaluate(
          () =>
            document.documentElement.scrollWidth <=
            document.documentElement.clientWidth
        )
      ).toBe(true);
      if (width === 375) await expectTouchTarget(line);
    }
  });
  test(`hover −/+ on a Deck List line and Deck List Undo at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    // Slow saves, so the second press lands while the first is still being saved.
    await page.goto(
      `${entry}?decks=decks-slow#riftbound:section=decks&deck=deck-1`
    );
    const line = page.getByRole("button", {
      name: "Edit Ember Scout Standard",
      exact: true,
    });
    await expect(line).toContainText("×2");
    const addOne = page.getByRole("button", {
      name: "Add one Ember Scout Standard",
      exact: true,
    });
    const toast = page.getByRole("region", {
      name: "Notifications",
      exact: true,
    });
    /** Three presses at one point: one, one while it saves, one after its outcome is said. Each counts only if
     * nothing above the control moved it from under the pointer. */
    async function pressThriceAt(control: Locator) {
      const box = (await control.boundingBox())!;
      const x = box.x + box.width / 2;
      const y = box.y + box.height / 2;
      await page.mouse.click(x, y);
      await expect(saveLabel(page)).toHaveText("Saving…");
      await page.mouse.click(x, y);
      await expect(toast).toContainText("Added 1 Ember Scout.");
      await page.mouse.click(x, y);
      await expect(saveLabel(page)).toHaveText("Saved");
      expect((await control.boundingBox())!.y).toBe(box.y);
    }
    if (width === 375) {
      // A phone has no hover, so a row keeps its −1 and +1 shown, at tap size (#878).
      await expect(addOne).toBeVisible();
      await expectTouchTarget(addOne);
      await expectTouchTarget(
        page.getByRole("button", {
          name: "Remove one Ember Scout Standard",
          exact: true,
        })
      );
      await line.click();
      const sheet = page.getByRole("dialog", {
        name: "Ember Scout",
        exact: true,
      });
      await expect(sheet.getByText("Loading Locations…")).toHaveCount(0);
      await pressThriceAt(
        sheet.getByRole("button", { name: "Increase quantity", exact: true })
      );
      await expect(
        sheet.getByText("5 on Deck List", { exact: true })
      ).toBeVisible();
      // The toast host is inert behind the sheet, so the sheet repeats its words and Undo.
      await expect(sheet.getByText("Added 1 Ember Scout.")).toBeVisible();
      const undo = sheet.getByRole("button", { name: "Undo", exact: true });
      await expectTouchTarget(undo);
      await undo.click();
      await expect(page.locator(":focus")).toHaveText(
        "Undone: Added 1 Ember Scout."
      );
      await expect(
        sheet.getByText("4 on Deck List", { exact: true })
      ).toBeVisible();
      await expect(undo).toHaveCount(0);
      await page.keyboard.press("Escape");
      await expect(toast).toContainText("Undone: Added 1 Ember Scout.");
    } else {
      await line.hover();
      await pressThriceAt(addOne);
      await expect(line).toContainText("×5");
      await expect(toast).toContainText("Added 1 Ember Scout.");
      // The Deck List's words and Undo are on the toast only, not beside the Deck List.
      await expect(
        page.getByRole("main").getByRole("button", { name: "Undo" })
      ).toHaveCount(0);
      // Each saved batch has its own Undo, which takes back only that batch.
      await toast.getByRole("button", { name: "Undo", exact: true }).click();
      await expect(toast).toContainText("Undone: Added 1 Ember Scout.");
      await expect(line).toContainText("×4");
      await expect(
        toast.getByRole("button", { name: "Dismiss", exact: true })
      ).toBeFocused();
      await expect(
        toast.getByRole("button", { name: "Undo", exact: true })
      ).toHaveCount(0);
    }
  });
  // #880, #950: a line moves within its card-type group by drag (a row by its grip, with a finger on a phone) and by
  // Alt+↑ and Alt+↓, with the Undo toast.
  test(`a line moves by drag and by Alt+↑ and Alt+↓, says where it went, and Undo puts it back at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry}#riftbound:section=decks&deck=deck-1`);
    const panel = deckPanel(page);
    const row = (name: string) => editLine(page, name);
    /** The Units as drawn. */
    const shown = async () =>
      (await deckGroups(page))
        .find(([heading]) => heading?.startsWith("Units, "))
        ?.slice(1);
    const toast = page.getByRole("region", {
      name: "Notifications",
      exact: true,
    });
    const STANDARD = "Ember Scout Standard";
    const FOIL = "Ember Scout Foil";
    const SHORE = "Shore Guardian 1 Standard";
    const QUIET = "Quiet Resolve Standard";
    const SENTINEL = "Forgotten Sentinel Standard";
    // A third Unit, saved after the Spell and the card of no known type.
    await addFromLibrary(page, SHORE);
    await expect.poll(shown).toEqual([STANDARD, FOIL, SHORE]);
    const saved = [STANDARD, FOIL, QUIET, SENTINEL, SHORE];
    expect(await savedOrder(page)).toEqual(saved);
    if (width === 375) {
      const grip = row(SHORE).locator("xpath=..").getByText("⋮⋮");
      for (const name of [SHORE, STANDARD])
        await row(name).evaluate((element) =>
          element.scrollIntoView({ block: "center" })
        );
      // A finger, on the grip: the grip is always shown without hover.
      await expect(grip).toHaveCSS("opacity", "1");
      await expectTouchTarget(grip);
      const from = (await grip.boundingBox())!;
      const to = (await row(STANDARD).boundingBox())!;
      const x0 = from.x + from.width / 2;
      const y0 = from.y + from.height / 2;
      const y1 = to.y + to.height / 4;
      const cdp = await page.context().newCDPSession(page);
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchStart",
        touchPoints: [{ x: x0, y: y0 }],
      });
      for (let step = 1; step <= 10; step++)
        await cdp.send("Input.dispatchTouchEvent", {
          type: "touchMove",
          touchPoints: [{ x: x0, y: y0 + ((y1 - y0) * step) / 10 }],
        });
      await cdp.send("Input.dispatchTouchEvent", {
        type: "touchEnd",
        touchPoints: [],
      });
    } else await dragOnto(page, row(SHORE), row(STANDARD));
    await expect.poll(shown).toEqual([SHORE, STANDARD, FOIL]);
    await expect(toast).toContainText("Moved Shore Guardian 1.");
    await expect(saveLabel(page)).toHaveText("Saved");
    expect(await savedOrder(page)).toEqual([
      SHORE,
      STANDARD,
      FOIL,
      QUIET,
      SENTINEL,
    ]);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await toast.getByRole("button", { name: "Undo", exact: true }).click();
    await expect(toast).toContainText("Undone: Moved Shore Guardian 1.");
    await expect.poll(shown).toEqual([STANDARD, FOIL, SHORE]);
    // The exact saved order, with the other groups' lines between the Units again.
    expect(await savedOrder(page)).toEqual(saved);

    // The keyboard: the focused row moves one place, keeps focus, and the move is said.
    const said = panel.getByRole("status").filter({ hasText: /Moved|already/ });
    await row(FOIL).focus();
    await page.keyboard.press("Alt+ArrowUp");
    await expect(said).toHaveText(
      /^Moved Ember Scout Foil before Ember Scout Standard\.\s?$/
    );
    await expect(row(FOIL)).toBeFocused();
    await expect.poll(shown).toEqual([FOIL, STANDARD, SHORE]);
    await page.keyboard.press("Alt+ArrowUp");
    await expect(said).toHaveText(/^Ember Scout Foil is already first\.\s?$/);
    await page.keyboard.press("Alt+ArrowDown");
    await expect(said).toHaveText(
      /^Moved Ember Scout Foil after Ember Scout Standard\.\s?$/
    );
    await expect(row(FOIL)).toBeFocused();
    await expect.poll(shown).toEqual([STANDARD, FOIL, SHORE]);
    await expect(saveLabel(page)).toHaveText("Saved");

    if (width === 1280) {
      // Spread: dragging a line's card moves it.
      await page
        .getByRole("radiogroup", { name: "Deck List view" })
        .getByRole("radio", { name: "Spread" })
        .click();
      await dragOnto(page, row(SHORE), row(STANDARD), "x");
      await expect.poll(shown).toEqual([SHORE, STANDARD, FOIL]);
      await expect(toast).toContainText("Moved Shore Guardian 1.");
    }
  });
  test(`New Deck opens an unnamed Deck: leaving creates nothing, a name or a first card creates it, and a taken name says so at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height });
    await page.goto(`${entry}#riftbound:section=decks`);
    type Held = {
      __hold: () => void;
      __gate: Promise<void>;
      __release: () => void;
      __changes: unknown[];
    };
    // Creates wait while held, until released; every Deck List change is recorded.
    await page.evaluate(async () => {
      const api = (
        await import("/src/games/riftbound/local/deckFixtures.ts")
      ).deckFixture("a");
      const w = window as unknown as Held;
      w.__hold = () => {
        w.__gate = new Promise<void>((resolve) => {
          w.__release = resolve;
        });
      };
      w.__gate = Promise.resolve();
      w.__changes = [];
      const create = api.createDeck.bind(api);
      api.createDeck = async (...args: Parameters<typeof create>) => {
        await w.__gate;
        return create(...args);
      };
      const change = api.changeDeckList.bind(api);
      api.changeDeckList = async (...args: Parameters<typeof change>) => {
        w.__changes.push(args[0]);
        return change(...args);
      };
    });
    const tiles = page.getByRole("button", { name: / cards in this Deck$/ });
    // The fixture's two Decks, First Light and New ideas, once the list has rendered.
    await expect(tiles).toHaveCount(2);
    const before = await tiles.count();
    const newDeck = async () => {
      await page.getByRole("button", { name: "New Deck", exact: true }).click();
      await expect(page).toHaveURL(/deck=new&/);
      await expect(deckName(page)).toBeFocused();
      await expect(deckName(page)).toHaveValue("");
    };

    await newDeck();
    await expect(deckName(page)).toHaveAttribute(
      "placeholder",
      "Name this deck"
    );
    await expect(saveLabel(page)).toHaveText(
      "Saves when you name it or add a card"
    );
    await expect(
      page.getByRole("tab", { name: "Library", exact: true })
    ).toHaveAttribute("aria-selected", "true");
    await expect(
      page.getByRole("button", { name: "More Deck actions" })
    ).toHaveCount(0);
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await page.getByRole("button", { name: "‹ All Decks" }).click();
    await expect(
      page.getByRole("heading", { name: "Decks", exact: true })
    ).toBeVisible();
    await expect(tiles).toHaveCount(before);

    // Name first.
    await page.evaluate(() => (window as unknown as Held).__hold());
    await newDeck();
    await deckName(page).fill("Named first");
    await deckName(page).press("Enter");
    await expect(saveLabel(page)).toHaveText("Saving…");
    await page.evaluate(() => (window as unknown as Held).__release());
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(page).not.toHaveURL(/deck=new&/);
    await expect(deckName(page)).toHaveValue("Named first");
    await expect(
      page.getByRole("button", { name: "More Deck actions" })
    ).toBeVisible();
    await page.getByRole("button", { name: "‹ All Decks" }).click();
    await expect(
      page.getByRole("button", { name: "Named first 0 cards in this Deck" })
    ).toBeVisible();

    // A taken name, whatever its case, then a first card while New Deck is taken: New Deck 2.
    await page.evaluate(async () => {
      const api = (
        await import("/src/games/riftbound/local/deckFixtures.ts")
      ).deckFixture("a");
      await api.createDeck(
        { name: "New Deck" },
        {
          signal: new AbortController().signal,
          idempotencyKey: crypto.randomUUID(),
        }
      );
    });
    await newDeck();
    await deckName(page).fill("NAMED FIRST");
    await deckName(page).press("Enter");
    await expect(page.getByRole("alert")).toHaveText(
      "Choose a different Deck name."
    );
    await expect(deckName(page)).toBeFocused();
    await expect(page).toHaveURL(/deck=new&/);
    await deckName(page).press("Escape");
    await expect(deckName(page)).toHaveValue("");
    await page.evaluate(() => (window as unknown as Held).__hold());
    const add = page.getByRole("button", {
      name: "Add Ember Scout Standard",
      exact: true,
    });
    await add.click();
    await add.click();
    await expect(saveLabel(page)).toHaveText("Saving…");
    await page.evaluate(() => (window as unknown as Held).__release());
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(page).not.toHaveURL(/deck=new&/);
    await expect(deckName(page)).toHaveValue("New Deck 2");
    await expect(
      page.getByRole("tab", { name: "Deck 2", exact: true })
    ).toBeVisible();
    const changes = () =>
      page.evaluate(() => (window as unknown as Held).__changes);
    await expect.poll(async () => (await changes()).length).toBe(1);
    expect((await changes())[0]).toMatchObject({
      listRevision: 1,
      changes: [{ quantity: "2" }],
    });
  });
}

// #950: the card that leads a Deck's tile, and the Deck List's card-type groups.
for (const width of [1280, 390, 320]) {
  test.describe(`covers and card-type groups at ${width}`, () => {
    test.use({ viewport: { width, height: 844 } });
    const hooks = "/src/games/riftbound/local/deckTestHooks.ts";
    const COVER = "This is the Deck's cover on My Decks.";
    /** A Deck's tile on My Decks, named by the Deck and its count: the cover is decoration. */
    const tile = (page: Page, name: string) =>
      page.getByRole("button", {
        name: new RegExp(`^${name} \\d+ cards in this Deck$`),
      });
    /** The tile's picture, or the card's name in its place. */
    const cover = (page: Page, name: string) =>
      tile(page, name).locator('[aria-hidden="true"]').first();
    const toDecks = (page: Page) =>
      page.getByRole("button", { name: "‹ All Decks", exact: true }).click();
    const sheet = (page: Page, name: string) =>
      page.getByRole("dialog", { name, exact: true });
    const fits = (page: Page) =>
      page.evaluate(
        () =>
          document.documentElement.scrollWidth <=
          document.documentElement.clientWidth
      );

    test(`a card set as the cover leads the Deck's tile until it is removed as the cover or leaves the Deck List at ${width}`, async ({
      page,
    }) => {
      await page.goto(`${entry}#riftbound:section=decks`);
      // Nobody picked, and no Legend: the card with the most copies. An empty Deck's tile is a plain card.
      await expect(cover(page, "First Light")).toHaveText("Ember Scout");
      await expect(cover(page, "New ideas")).toBeVisible();
      await expect(cover(page, "New ideas")).toHaveText("");
      await expect(tile(page, "New ideas").locator("img")).toHaveCount(0);
      expect(await fits(page)).toBe(true);

      await tile(page, "First Light").click();
      await editLine(page, "Quiet Resolve Standard").click();
      const quiet = sheet(page, "Quiet Resolve");
      const set = quiet.getByRole("button", {
        name: "Set as Cover",
        exact: true,
      });
      const remove = quiet.getByRole("button", {
        name: "Remove as Cover",
        exact: true,
      });
      await expect(quiet).not.toContainText(COVER);
      if (width !== 1280) await expectTouchTarget(set);
      await set.click();
      await expect(
        quiet.getByText("This card is now the Deck's cover.")
      ).toBeVisible();
      await expect(quiet).toContainText(COVER);
      await expect(remove).toBeVisible();
      // The cover is no Deck List change: nothing to undo, and the list stays saved.
      await expect(quiet.getByRole("button", { name: "Undo" })).toHaveCount(0);
      await expect(saveLabel(page)).toHaveText("Saved");
      await page.keyboard.press("Escape");
      await toDecks(page);
      await expect(cover(page, "First Light")).toHaveText("Quiet Resolve");

      // Another card's sheet offers to set it; the cover's own takes it back.
      await tile(page, "First Light").click();
      await editLine(page, "Ember Scout Foil").click();
      await expect(sheet(page, "Ember Scout")).not.toContainText(COVER);
      await expect(
        sheet(page, "Ember Scout").getByRole("button", { name: "Set as Cover" })
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await editLine(page, "Quiet Resolve Standard").click();
      await remove.click();
      await expect(
        quiet.getByText("This card is no longer the Deck's cover.")
      ).toBeVisible();
      await expect(quiet).not.toContainText(COVER);
      await page.keyboard.press("Escape");
      await toDecks(page);
      await expect(cover(page, "First Light")).toHaveText("Ember Scout");

      // The cover's line leaves the Deck List, and the automatic cover is back.
      await tile(page, "First Light").click();
      await editLine(page, "Quiet Resolve Standard").click();
      await set.click();
      await expect(remove).toBeVisible();
      const fewer = quiet.getByRole("button", {
        name: "Decrease quantity",
        exact: true,
      });
      await fewer.click();
      await expect(quiet.getByText("1 on Deck List")).toBeVisible();
      await expect(remove).toBeVisible();
      await fewer.click();
      await expect(quiet).toBeHidden();
      await expect(saveLabel(page)).toHaveText("Saved");
      await toDecks(page);
      await expect(cover(page, "First Light")).toHaveText("Ember Scout");
    });

    test(`a cover changed somewhere else is said and kept until the collector tries again at ${width}`, async ({
      page,
    }) => {
      await page.goto(`${entry}#riftbound:section=decks&deck=deck-1`);
      await editLine(page, "Quiet Resolve Standard").click();
      const quiet = sheet(page, "Quiet Resolve");
      const set = quiet.getByRole("button", {
        name: "Set as Cover",
        exact: true,
      });
      await expect(set).toBeVisible();
      await page.evaluate(
        async (path) =>
          (await import(path)).changeFixtureDeckCover("a", "deck-1", "1"),
        hooks
      );
      await set.click();
      await expect(
        quiet.getByText(
          "This Deck's cover changed somewhere else, so nothing changed. It's up to date now: try again."
        )
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await editLine(page, "Ember Scout Standard").click();
      await expect(sheet(page, "Ember Scout")).toContainText(COVER);
      await page.keyboard.press("Escape");
      await editLine(page, "Quiet Resolve Standard").click();
      await set.click();
      await expect(
        quiet.getByText("This card is now the Deck's cover.")
      ).toBeVisible();
      await page.keyboard.press("Escape");
      await toDecks(page);
      await expect(cover(page, "First Light")).toHaveText("Quiet Resolve");
    });

    test(`a landscape cover shows whole, and a picture that fails gives way to the card's name at ${width}`, async ({
      page,
    }) => {
      await page.goto(
        `${entry}#riftbound:section=decks&deck=deck-1&deckTab=library`
      );
      await listAnyFormat(page.getByRole("tabpanel", { name: "Library" }));
      await addFromLibrary(page, "Moonlit Crossing Standard");
      await editLine(page, "Moonlit Crossing Standard").click();
      const crossing = sheet(page, "Moonlit Crossing");
      await crossing
        .getByRole("button", { name: "Set as Cover", exact: true })
        .click();
      await expect(crossing).toContainText(COVER);
      await page.keyboard.press("Escape");
      await toDecks(page);
      const picture = tile(page, "First Light").locator("img");
      await expect
        .poll(() =>
          picture.evaluate((img: HTMLImageElement) => [
            img.complete,
            img.naturalWidth > img.naturalHeight,
          ])
        )
        .toEqual([true, true]);
      await expect(picture).toHaveCSS("object-fit", "contain");
      expect(await fits(page)).toBe(true);

      await page.route("**/no-such-picture.png", (route) => route.abort());
      await page.evaluate(async (path) => {
        const { collectionFixtureStore } = await import(path);
        const { deckListHeaders } =
          await import("/src/games/riftbound/local/deckListFixtures.ts");
        const { lines } = deckListHeaders(collectionFixtureStore("a")).get(
          "deck-1"
        )!;
        const line = lines.find((l) => l.edition.name === "Moonlit Crossing")!;
        line.edition = { ...line.edition, art: "/no-such-picture.png" };
      }, storePath);
      await tile(page, "First Light").click();
      await toDecks(page);
      // It is asked for again after 1.5 and 5 seconds before the name takes its place.
      await expect(cover(page, "First Light")).toHaveText("Moonlit Crossing", {
        timeout: 15_000,
      });
      await expect(picture).toHaveCount(0);
    });

    test(`the Deck List groups its cards by card type, and an added or removed card changes only its group at ${width}`, async ({
      page,
    }) => {
      await page.goto(`${entry}#riftbound:section=decks&deck=deck-1`);
      const EMBERS = ["Ember Scout Standard", "Ember Scout Foil"];
      await expect
        .poll(() => deckGroups(page))
        .toEqual([
          ["Units, 6 cards", ...EMBERS],
          ["Spells, 2 cards", "Quiet Resolve Standard"],
          ["Card Type Unknown, 1 card", "Forgotten Sentinel Standard"],
        ]);
      await expect(
        deckPanel(page).getByRole("region", { name: "Units, 6 cards" })
      ).toBeVisible();

      await page.getByRole("tab", { name: "Library", exact: true }).click();
      await listAnyFormat(page.getByRole("tabpanel", { name: "Library" }));
      await addFromLibrary(page, "Moonlit Crossing Standard");
      await addFromLibrary(page, "Shore Guardian 1 Standard");
      const added = [
        ["Units, 7 cards", ...EMBERS, "Shore Guardian 1 Standard"],
        ["Spells, 2 cards", "Quiet Resolve Standard"],
        ["Battlefields, 1 card", "Moonlit Crossing Standard"],
        ["Card Type Unknown, 1 card", "Forgotten Sentinel Standard"],
      ];
      const views = page.getByRole("radiogroup", { name: "Deck List view" });
      for (const view of ["Spread", "Piles", "Rows"]) {
        await views.getByRole("radio", { name: view, exact: true }).click();
        await expect.poll(() => deckGroups(page)).toEqual(added);
        expect(await fits(page)).toBe(true);
      }

      // Its last line gone, a group goes with its heading.
      await editLine(page, "Moonlit Crossing Standard").focus();
      await page.keyboard.press("Delete");
      await expect(editLine(page, "Moonlit Crossing Standard")).toHaveCount(0);
      await expect(
        page
          .getByRole("region", { name: "Notifications", exact: true })
          .getByRole("button", { name: "Undo", exact: true })
      ).toBeFocused();
      await editLine(page, "Ember Scout Foil").focus();
      await page.keyboard.press("Delete");
      await expect
        .poll(() => deckGroups(page))
        .toEqual([
          ["Units, 6 cards", ...EMBERS, "Shore Guardian 1 Standard"],
          ["Spells, 2 cards", "Quiet Resolve Standard"],
          ["Card Type Unknown, 1 card", "Forgotten Sentinel Standard"],
        ]);
      await expect(saveLabel(page)).toHaveText("Saved");
    });

    test(`a line moves only within its group, and Undo in the sheet restores the saved order at ${width}`, async ({
      page,
    }) => {
      await page.goto(`${entry}#riftbound:section=decks&deck=deck-1`);
      const [STANDARD, FOIL, SHORE, QUIET, SENTINEL] = [
        "Ember Scout Standard",
        "Ember Scout Foil",
        "Shore Guardian 1 Standard",
        "Quiet Resolve Standard",
        "Forgotten Sentinel Standard",
      ];
      await addFromLibrary(page, SHORE);
      const drawn = [
        ["Units, 7 cards", STANDARD, FOIL, SHORE],
        ["Spells, 2 cards", QUIET],
        ["Card Type Unknown, 1 card", SENTINEL],
      ];
      await expect.poll(() => deckGroups(page)).toEqual(drawn);
      const saved = [STANDARD, FOIL, QUIET, SENTINEL, SHORE];
      expect(await savedOrder(page)).toEqual(saved);
      const toast = page.getByRole("region", {
        name: "Notifications",
        exact: true,
      });

      // Dropped on another group, or alone in its own, a line stays where it was.
      await dragOnto(page, editLine(page, QUIET), editLine(page, STANDARD));
      await expect(page.getByRole("dialog")).toHaveCount(0);
      const said = deckPanel(page)
        .getByRole("status")
        .filter({ hasText: /Moved|already/ });
      await expect(said).toHaveCount(0);
      await editLine(page, QUIET).focus();
      await page.keyboard.press("Alt+ArrowUp");
      await expect(said).toHaveText(
        /^Quiet Resolve Standard is already first\.\s?$/
      );
      await expect(saveLabel(page)).toHaveText("Saved");
      await expect(toast.getByText(/Moved/)).toHaveCount(0);
      expect(await deckGroups(page)).toEqual(drawn);
      expect(await savedOrder(page)).toEqual(saved);
      await page.keyboard.press("Enter");
      await expect(sheet(page, "Quiet Resolve")).toBeVisible();
      await expect(
        page.getByRole("button", { name: /^Move (earlier|later)$/ })
      ).toHaveCount(0);
      await page.keyboard.press("Escape");

      // One place earlier among the Units, though a Spell is saved between them.
      await editLine(page, SHORE).click();
      const shore = sheet(page, "Shore Guardian 1");
      const earlier = shore.getByRole("button", {
        name: "Move earlier",
        exact: true,
      });
      const later = shore.getByRole("button", {
        name: "Move later",
        exact: true,
      });
      await expect(later).toBeDisabled();
      await earlier.click();
      await expect(
        shore.getByRole("status").filter({ hasText: /Moved/ })
      ).toHaveText(`Moved ${SHORE} after ${STANDARD}.`);
      await expect(saveLabel(page)).toHaveText("Saved");
      await expect
        .poll(() => savedOrder(page))
        .toEqual([STANDARD, SHORE, FOIL, QUIET, SENTINEL]);
      await shore.getByRole("button", { name: "Undo", exact: true }).click();
      await expect.poll(() => savedOrder(page)).toEqual(saved);
      await expect(later).toBeDisabled();
      await page.keyboard.press("Escape");
      expect(await deckGroups(page)).toEqual(drawn);
    });
  });
}

test.describe("on a touch tablet, 768 wide", () => {
  test.use({
    viewport: { width: 768, height: 1024 },
    hasTouch: true,
    isMobile: true,
  });
  test("a row in the full-width Deck List keeps its marks on the name's line, with tap-size −1 and +1", async ({
    page,
  }) => {
    await page.goto(`${entry}#riftbound:section=decks&deck=deck-1`);
    const row = page.getByRole("button", {
      name: "Edit Ember Scout Standard",
      exact: true,
    });
    await expect(row).toContainText("×2");
    await expectTouchRow(
      row,
      "Ember Scout",
      {
        add: page.getByRole("button", {
          name: "Add one Ember Scout Standard",
          exact: true,
        }),
        remove: page.getByRole("button", {
          name: "Remove one Ember Scout Standard",
          exact: true,
        }),
      },
      "wide"
    );
  });
});
