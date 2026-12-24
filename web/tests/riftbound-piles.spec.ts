// Riftbound Collection's Piles layout (#999) in the fixture app: one pile for each Card Edition in each Location, 24 to
// a page. Its choice on the collector's account is in riftbound-connected-collection.spec.ts.
import { expect, type Page } from "@playwright/test";
import { test } from "./support/art-upstream";
import { openView, withView } from "./support/collection-controls";
import { expectPageChecks } from "./support/page-check";

const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:5173";
const entry = `${origin}/src/games/riftbound/local/index.html`;
const hash = "#riftbound:section=collection";
const EMBER = "Ember Scout, FL 001, Standard";

type Row = {
  edition: { id: string; name: string };
  locationId: string;
  quantity: number;
};
/** The fixture owner's Holdings, and `extra` more of one copy each in Unsorted. */
const store = (page: Page, extra = 0) =>
  page.evaluate(async (extra) => {
    const { collectionFixtureStore } = await import(
      /* @vite-ignore */ "/src/games/riftbound/local/collectionFixtures.ts" as string
    );
    const { rows } = collectionFixtureStore("a", "normal") as { rows: Row[] };
    for (let n = 0; n < extra; n++)
      rows.push({
        ...rows[0],
        edition: { ...rows[0].edition, id: `extra-${n}`, name: `Extra ${n}` },
        quantity: 1,
      });
    return rows.map((row): [string, string, number] => [
      row.edition.id,
      row.locationId,
      row.quantity,
    ]);
  }, extra);

const results = (page: Page) =>
  page.getByRole("region", { name: "Collection results" });
const tiles = (page: Page) =>
  results(page).getByRole("listitem").getByRole("button");
const pile = (page: Page, name: string) =>
  results(page).getByRole("button", { name, exact: true });
const bar = (page: Page) => page.locator('[aria-label="Selected copies"]');
const layout = (page: Page, name: "Spread" | "Piles") =>
  page.getByRole("radio", { name, exact: true });
const choose = (page: Page, name: "Spread" | "Piles") =>
  withView(page, () => layout(page, name).click());

for (const viewport of [
  { width: 1280, height: 860 },
  { width: 390, height: 844 },
  { width: 320, height: 640 },
]) {
  test(`Piles, a pile's sheet and whole-pile selection at ${viewport.width} px`, async ({
    page,
  }) => {
    const phone = viewport.width < 640;
    await page.setViewportSize(viewport);
    await page.goto(entry + hash);
    await expect(tiles(page)).toHaveCount(24);
    const before = await store(page);
    // Page 2 of the copies, with one selected: Piles cuts its own pages, so it starts over with nothing selected.
    await page.getByRole("button", { name: "Next Page", exact: true }).click();
    const copies = before.reduce((sum, [, , quantity]) => sum + quantity, 0);
    await expect(tiles(page)).toHaveCount(copies - 24);
    // On a phone a copy opens its details outside Select mode.
    const select = page.getByRole("button", { name: "Select", exact: true });
    if (phone) await select.click();
    await tiles(page).first().click();
    await expect(bar(page)).toContainText("1 copy selected");
    if (phone) await select.click();
    await openView(page);
    await expect(layout(page, "Spread")).toBeChecked();
    await layout(page, "Piles").click();
    await expect(tiles(page)).toHaveCount(before.length);
    await expect(layout(page, "Piles")).toBeFocused();
    await expect(bar(page)).toHaveCount(0);
    await expect(page.getByText("Page 1 of 1")).toBeVisible();
    await expectPageChecks(page, "View with Layout");
    await withView(page, async () => {});

    // The same card in two Locations is two piles.
    const unsorted = pile(page, `${EMBER}, Unsorted, 3 copies`);
    await expect(unsorted.getByText("×3", { exact: true })).toBeVisible();
    await expect(pile(page, `${EMBER}, Blue binder, 2 copies`)).toContainText(
      "×2"
    );
    await expectPageChecks(page, "Piles");

    // Enter opens the sheet; a copy chosen there stays chosen after it closes.
    await unsorted.focus();
    await page.keyboard.press("Enter");
    const sheet = page.getByRole("dialog", { name: "Ember Scout" });
    await expect(sheet).toContainText("0 of 3 selected");
    await expect(
      sheet.getByRole("button", { name: "Move…", exact: true })
    ).toBeDisabled();
    await sheet
      .getByRole("button", { name: `${EMBER}, Unsorted, copy 2` })
      .click();
    await expect(sheet).toContainText("1 of 3 selected");
    await expectPageChecks(page, "a pile's sheet");
    await page.keyboard.press("Escape");
    const partly = pile(page, `${EMBER}, Unsorted, 3 copies, 1 selected`);
    await expect(partly).toBeFocused();
    await expect(partly).toHaveAttribute("aria-pressed", "mixed");
    await expect(bar(page)).toContainText("1 copy selected");

    // Space takes a whole pile; the sheet still acts on its own pile's copy alone.
    const blue = pile(page, `${EMBER}, Blue binder, 2 copies`);
    await blue.focus();
    await page.keyboard.press("Space");
    await expect(blue).toHaveAttribute("aria-pressed", "true");
    await expect(bar(page)).toContainText("3 copies selected");
    await expectPageChecks(page, "piles selected");
    await partly.click();
    const remove = sheet.getByRole("button", { name: "Remove 1 Copy…" });
    await remove.click();
    const confirm = page.getByRole("dialog", {
      name: "Remove 1 Copy from Your Collection",
    });
    await expect(confirm).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(confirm).toHaveCount(0);
    await expect(remove).toBeFocused();
    await remove.click();
    await confirm.getByRole("button", { name: "Remove 1 Copy" }).click();
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(pile(page, `${EMBER}, Unsorted, 2 copies`)).toBeVisible();
    expect(await store(page)).toEqual(
      before.map(([id, location, quantity]) => [
        id,
        location,
        id === "1" && location === "1" ? 2 : quantity,
      ])
    );

    // The selection bar removes a whole pile.
    if (!phone) await blue.click({ modifiers: ["ControlOrMeta"] });
    else {
      await select.click();
      await blue.click();
      await expect(page.getByRole("dialog")).toHaveCount(0);
    }
    await expect(bar(page)).toContainText("2 copies selected");
    await page.getByRole("button", { name: "Actions", exact: true }).click();
    await page.getByRole("menuitem", { name: "Remove…" }).click();
    await page
      .getByRole("dialog", { name: "Remove 2 Copies from Your Collection" })
      .getByRole("button", { name: "Remove 2 Copies" })
      .click();
    await expect(blue).toHaveCount(0);
    await expect(tiles(page)).toHaveCount(before.length - 1);

    // Remembered on this device.
    await page.reload();
    await expect(tiles(page)).toHaveCount(before.length);
    await choose(page, "Spread");
    await expect(tiles(page)).toHaveCount(24);
  });
}

test("Piles puts 24 piles on a page, and a range or a marquee takes whole piles", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 860 });
  await page.goto(entry + hash);
  await expect(tiles(page)).toHaveCount(24);
  const { length } = await store(page, 30);
  // From page 2, in a listing that has a second page of piles too: Piles still starts at the first.
  await page.getByRole("button", { name: "Next Page", exact: true }).click();
  await expect(page.getByText(/^Page 2 of/)).toBeVisible();
  await choose(page, "Piles");
  await expect(tiles(page)).toHaveCount(24);
  await expect(
    page.getByText(`Page 1 of ${Math.ceil(length / 24)}`)
  ).toBeVisible();
  await page.getByRole("button", { name: "Next Page", exact: true }).click();
  await expect(tiles(page)).toHaveCount(Math.min(24, length - 24));
  await page
    .getByRole("button", { name: "Previous Page", exact: true })
    .click();

  const first = pile(page, `${EMBER}, Blue binder, 2 copies`);
  await expect(first).toBeVisible();
  const labels = await tiles(page).evaluateAll((all) =>
    all.map((tile) => tile.getAttribute("aria-label")!)
  );
  const copies = (from: number, to: number) =>
    labels
      .slice(from, to)
      .reduce((sum, label) => sum + Number(label.match(/, (\d+) cop/)![1]), 0);
  await tiles(page)
    .nth(0)
    .click({ modifiers: ["ControlOrMeta"] });
  await tiles(page)
    .nth(2)
    .click({ modifiers: ["Shift"] });
  await expect(bar(page)).toContainText(`${copies(0, 3)} copies selected`);

  await tiles(page).last().scrollIntoViewIfNeeded();
  const last = (await tiles(page).last().boundingBox())!;
  await page.mouse.move(last.x + last.width + 24, last.y + 8);
  await page.mouse.down();
  await page.mouse.move(last.x + 8, last.y + last.height - 8, { steps: 8 });
  await page.mouse.up();
  await expect(bar(page)).toContainText("1 copy selected");
  await expect(tiles(page).last()).toHaveAttribute("aria-pressed", "true");
});
