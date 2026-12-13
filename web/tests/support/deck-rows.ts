import { expect, type Locator } from "@playwright/test";
import { expectTouchTarget } from "./touch-target";

/** The Rows width below which a row puts its marks and price under the Edition (`rows-narrow`, 28rem). */
const NARROW_ROWS = 448;

/**
 * A Deck List row on a touch screen (#878): the card's name has room and isn't cut short, the row's −1 and +1 are
 * shown as 44 px tap targets, and nothing scrolls sideways. In a narrow Deck List (a phone, or a touch tablet's
 * two-column pane) the marks sit under the Edition; in a wide one they share the name's line.
 */
export async function expectTouchRow(
  row: Locator,
  name: string,
  steps: { add: Locator; remove: Locator },
  width: "narrow" | "wide"
) {
  const listWidth = await row.evaluate(
    (button) => button.closest("ul")!.clientWidth
  );
  if (width === "narrow") expect(listWidth).toBeLessThanOrEqual(NARROW_ROWS);
  else expect(listWidth).toBeGreaterThan(NARROW_ROWS);
  // The last match: a small image without artwork can carry the name too.
  const title = row.getByText(name, { exact: true }).last();
  const titleBox = (await title.boundingBox())!;
  const marks = (await row.locator("[data-copy-state]").first().boundingBox())!;
  if (width === "narrow")
    expect(marks.y).toBeGreaterThanOrEqual(titleBox.y + titleBox.height);
  else expect(marks.y).toBeLessThan(titleBox.y + titleBox.height);
  expect(titleBox.width).toBeGreaterThanOrEqual(120);
  expect(
    await title.evaluate((span) => span.scrollWidth <= span.clientWidth)
  ).toBe(true);
  await expect(steps.add).toBeVisible();
  await expectTouchTarget(steps.add);
  await expectTouchTarget(steps.remove);
  expect(
    await row.evaluate(
      (button) =>
        button.ownerDocument.documentElement.scrollWidth <=
        button.ownerDocument.documentElement.clientWidth
    )
  ).toBe(true);
}
