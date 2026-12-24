// Riftbound Collection's filters (#948) in the fixture app: set, card type, domain and both costs, behind the Filters
// button the Catalog has. Through the real API they are in riftbound-connected-collection.spec.ts.
import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./support/art-upstream";
import {
  filterChoice,
  filterRow,
  filtersButton,
  openFilters,
} from "./support/catalog-filters";
import { withView } from "./support/collection-controls";
import { expectPageChecks } from "./support/page-check";
import { drag, handle } from "./support/range-slider";

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:5173";
const entry = `${origin}/src/games/riftbound/local/index.html`;
const hash = "#riftbound:section=collection";
const EMBER = "Ember Scout, FL 001, Standard";

type Row = {
  edition: { id: string; name: string };
  locationId: string;
  quantity: number;
};
/** The fixture owner's Holdings as "<card> in <Location id>: <quantity>", with `extra` more Ember Scouts in Unsorted. */
const store = (page: Page, { scenario = "normal", extra = 0 } = {}) =>
  page.evaluate(
    async ({ scenario, extra }) => {
      const { collectionFixtureStore } = await import(
        /* @vite-ignore */ "/src/games/riftbound/local/collectionFixtures.ts" as string
      );
      const { rows } = collectionFixtureStore("a", scenario) as { rows: Row[] };
      for (let n = 0; n < extra; n++)
        rows.push({
          ...rows[0],
          edition: { ...rows[0].edition, id: `extra-${n}` },
          quantity: 1,
        });
      return rows.map(
        (row) =>
          `${row.edition.name} ${row.edition.id} in ${row.locationId}: ${row.quantity}`
      );
    },
    { scenario, extra }
  );

const results = (page: Page) =>
  page.getByRole("region", { name: "Collection results" });
const tiles = (page: Page) =>
  results(page).getByRole("listitem").getByRole("button");
const bar = (page: Page) => page.locator('[aria-label="Selected copies"]');
const chips = (page: Page) =>
  page.getByRole("list", { name: "Filters on" }).getByRole("button");
const press = (page: Page, name: string) =>
  page.getByRole("button", { name, exact: true });
/** The totals line, and the pages under the tiles. */
async function listed(page: Page, totals: string, pages = 1, shown = 1) {
  await expect(page.getByText(totals, { exact: true })).toBeVisible();
  await expect(page.getByText(`Page ${shown} of ${pages}`)).toBeVisible();
}
const everything = "38 copies · 13 editions";

for (const viewport of [
  { width: 1280, height: 860 },
  { width: 390, height: 844 },
]) {
  const phone = viewport.width < 640;
  const use = (control: Locator) => (phone ? control.tap() : control.click());

  test.describe(`at ${viewport.width} px`, () => {
    test.use({ viewport, hasTouch: phone });

    test("each filter narrows the cards, the totals and the pages, and keeps focus", async ({
      page,
    }) => {
      await page.goto(entry + hash);
      await listed(page, everything, 2);
      await press(page, "Next Page").click();
      await listed(page, everything, 2, 2);
      await expect(filtersButton(page)).toHaveAccessibleName("Filters");
      await use(filtersButton(page));
      // A Collection has no Format to filter by.
      await expect(filterRow(page, "Domain")).toBeVisible();
      await expect(filterRow(page, "Format")).toHaveCount(0);

      const fury = filterChoice(page, "Domain", "Fury");
      await use(fury);
      await listed(page, "9 copies · 2 editions");
      await expect(tiles(page)).toHaveCount(9);
      await expect(fury).toBeChecked();
      await expect(fury).toBeFocused();
      await use(filterChoice(page, "Domain", "Any"));
      await use(filterChoice(page, "Card Type", "Battlefield"));
      await listed(page, "1 copy · 1 edition");
      await use(filterChoice(page, "Card Type", "Any"));

      // The keyboard moves each handle, which says its value and keeps focus.
      const low = handle(page, "Lowest", "Energy Cost");
      const high = handle(page, "Highest", "Energy Cost");
      await low.press("ArrowRight");
      await listed(page, "33 copies · 10 editions", 2);
      await expect(low).toBeFocused();
      await expect(low).toMatchAriaSnapshot(
        `- slider "Lowest Energy Cost": "2"`
      );
      for (let cost = 8; cost > 2; cost--) await high.press("ArrowLeft");
      await listed(page, "15 copies · 4 editions");
      await expect(high).toBeFocused();
      await expect(high).toMatchAriaSnapshot(
        `- slider "Highest Energy Cost": "3"`
      );
      // A full slider hides nothing, a card with no cost among them.
      await drag(low, 1, phone);
      await drag(high, 9, phone);
      await listed(page, everything, 2);
      await expect(filtersButton(page)).toHaveAccessibleName("Filters");
      const power = handle(page, "Highest", "Power Cost");
      await drag(power, 0, phone);
      await listed(page, "10 copies · 4 editions");
      await expectPageChecks(page, "Filters open");
      await drag(power, 2, phone);

      const anySet = filterChoice(page, "Set", "Any Set");
      await use(anySet);
      const picker = page.getByRole("dialog", { name: "Choose a Set" });
      await expect(
        picker.getByRole("button", { name: "Any Set" })
      ).toHaveAttribute("aria-pressed", "true");
      await expectPageChecks(page, "the set picker");
      await page.keyboard.press("Escape");
      await expect(anySet).toBeFocused();
      await use(anySet);
      await use(picker.getByRole("button", { name: "Distant Shores" }));
      await expect(picker).toHaveCount(0);
      await listed(page, "27 copies · 9 editions", 2);
      await expect(filterChoice(page, "Set", "Distant Shores")).toBeFocused();

      // No card has them all: Clear Filters brings every card back.
      await use(filterChoice(page, "Domain", "Fury"));
      await expect(results(page).getByRole("status")).toContainText(
        "No cards match your search."
      );
      await use(press(page, "Clear Filters"));
      await listed(page, everything, 2);
      await expect(chips(page)).toHaveCount(0);
      expect(new URL(page.url()).hash).not.toMatch(
        /collection(Set|Type|Domain|Energy|Power)/
      );
    });

    test("filters stay through a reload, Back and another Location, and a chip's × turns one off", async ({
      page,
    }) => {
      await page.goto(entry);
      await page
        .getByRole("navigation", {
          name: phone ? "Mobile navigation" : "Main navigation",
        })
        .getByRole("button", { name: "Collection", exact: true })
        .click();
      await openFilters(page);
      await use(filterChoice(page, "Domain", "Calm"));
      await use(filterChoice(page, "Card Type", "Unit"));
      await handle(page, "Lowest", "Energy Cost").press("ArrowRight");
      await handle(page, "Highest", "Power Cost").press("ArrowLeft");
      await use(filterChoice(page, "Set", "Any Set"));
      await use(
        page
          .getByRole("dialog")
          .getByRole("button", { name: "Distant Shores", exact: true })
      );
      const kept = "15 copies · 5 editions";
      await listed(page, kept);

      // A filter is no step of its own: Back leaves the Collection, as in the Catalog.
      await page.goBack();
      await expect(
        page.getByRole("heading", { name: "Catalog", exact: true })
      ).toBeVisible();
      await page.goForward();
      await listed(page, kept);
      await page.reload();
      await listed(page, kept);
      const on = [
        "Calm",
        "Unit",
        "Energy Cost 2+",
        "Power Cost up to 1",
        "Distant Shores",
      ];
      await expect(chips(page)).toHaveText(on);
      await expect(filtersButton(page)).toHaveAccessibleName(
        "Filters, 5 active"
      );
      await expectPageChecks(page, "filters on");

      const location = async (name: string) => {
        if (phone) await press(page, "Locations").click();
        await page
          .getByRole("link", { name, exact: true })
          .filter({ visible: true })
          .click();
      };
      await location("Unsorted");
      await expect(results(page).getByRole("status")).toContainText(
        "No cards match your search."
      );
      await expect(chips(page)).toHaveText(on);
      await page.goBack();
      await listed(page, kept);

      // Focus goes on to the chip in the removed one's place.
      await use(press(page, "Remove filter: Energy Cost 2+"));
      await listed(page, "18 copies · 6 editions");
      await expect(chips(page).nth(2)).toHaveText("Power Cost up to 1");
      await expect(chips(page).nth(2)).toBeFocused();
      await use(press(page, "Remove filter: Distant Shores"));
      await expect(chips(page)).toHaveCount(3);
      await use(press(page, "Remove filter: Power Cost up to 1"));
      await listed(page, "27 copies · 9 editions", 2);
      await press(page, "Next Page").click();
      await expect(tiles(page)).toHaveCount(3);
      await page.goBack();
      await expect(tiles(page)).toHaveCount(24);
      await expect(chips(page)).toHaveText(["Calm", "Unit"]);
    });

    test("a changed filter drops the selection while the cards still load, and a Move takes only shown cards", async ({
      page,
    }) => {
      const scenario = "slow";
      await page.goto(`${entry}?collection=${scenario}${hash}`);
      await expect(tiles(page)).toHaveCount(24);
      await openFilters(page);
      if (phone) await use(press(page, "Select"));
      await use(tiles(page).last());
      await expect(bar(page)).toContainText("1 copy selected");
      await use(filterChoice(page, "Domain", "Fury"));
      await expect(results(page).getByRole("status")).toHaveText(
        "Loading Collection…"
      );
      await expect(bar(page)).toHaveCount(0);
      await expect(tiles(page)).toHaveCount(9);
      await expect(bar(page)).toHaveCount(0);

      const before = await store(page, { scenario });
      const unsorted = results(page).getByRole("button", {
        name: `${EMBER}, Unsorted`,
        exact: true,
      });
      await use(unsorted.nth(0));
      if (phone) await use(unsorted.nth(1));
      else await unsorted.nth(1).click({ modifiers: ["ControlOrMeta"] });
      await expect(bar(page)).toContainText("2 copies selected");
      await use(press(page, "Actions"));
      await use(page.getByRole("menuitem", { name: "Move…", exact: true }));
      const move = page.getByRole("dialog", { name: "Move 2 Copies" });
      await move
        .getByRole("combobox", { name: "Location" })
        .selectOption({ label: "Empty binder" });
      await use(move.getByRole("button", { name: "Move 2 Copies" }));
      await expect(move).toHaveCount(0);
      await listed(page, "9 copies · 2 editions");
      expect(await store(page, { scenario })).toEqual([
        ...before.map((row) =>
          row === "Ember Scout 1 in 1: 3" ? "Ember Scout 1 in 1: 1" : row
        ),
        "Ember Scout 1 in 5: 2",
      ]);
    });

    test("Piles pages the filtered piles", async ({ page }) => {
      await page.goto(entry + hash);
      await listed(page, everything, 2);
      await withView(page, () =>
        page.getByRole("radio", { name: "Piles", exact: true }).click()
      );
      await expect(tiles(page)).toHaveCount(15);
      await openFilters(page);
      await use(filterChoice(page, "Domain", "Fury"));
      await listed(page, "9 copies · 2 editions");
      await expect(tiles(page)).toHaveCount(4);
      await store(page, { extra: 30 });
      await use(filterChoice(page, "Card Type", "Unit"));
      await listed(page, "39 copies · 32 editions", 2);
      await press(page, "Next Page").click();
      await listed(page, "39 copies · 32 editions", 2, 2);
      await expect(tiles(page)).toHaveCount(10);
      await handle(page, "Lowest", "Energy Cost").press("End");
      await expect(results(page).getByRole("status")).toContainText(
        "No cards match your search."
      );
    });
  });
}

test("every filter on fits a 320 px screen, folded and open", async ({
  page,
}) => {
  await page.setViewportSize({ width: 320, height: 640 });
  await page.goto(
    `${entry}${hash}&collectionSet=2&collectionType=Unit&collectionDomain=Calm&collectionEnergy=2-8&collectionPower=0-1`
  );
  await listed(page, "15 copies · 5 editions");
  await expect(chips(page)).toHaveCount(5);
  await expectPageChecks(page, "filters on");
  await openFilters(page);
  await expectPageChecks(page, "Filters open");
});
