import { test, expect, type Page } from "@playwright/test";
import { signInAsOwner } from "./support/sign-in";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { expectPageChecks } from "./support/page-check";
import { expectTouchTarget } from "./support/touch-target";
import { startAsNewOwner } from "./support/owner";

// Rename on the deck builder (#291). No catalog is needed: the Decks are created through the gateway.

const ORIGIN = process.env.TEST_ORIGIN || "http://localhost:5173";

async function signIn(page: Page) {
  // Card artwork never reaches the network.
  await page.route(/^https:\/\/assets\.tcgdex\.net\//, (route) =>
    route.abort()
  );
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("DELETE FROM auth_send_event");
    await startAsNewOwner(pool);
  } finally {
    await pool.end();
  }
  await signInAsOwner(page, "/collection");
  await expect(
    page.getByRole("navigation", { name: "Main views" })
  ).toBeVisible();
}

async function createDeck(page: Page, name: string): Promise<string> {
  const created = await page.request.post(`${ORIGIN}/api/decks`, {
    headers: { origin: ORIGIN },
    data: { name, idempotency_key: randomUUID() },
  });
  expect(created.status()).toBe(201);
  return (await created.json()).location.id as string;
}

async function readDeck(page: Page, deckId: string) {
  const response = await page.request.get(`${ORIGIN}/api/decks/${deckId}`);
  expect(response.status()).toBe(200);
  return (await response.json()).deck as { name: string; version: number };
}

const heading = (page: Page) => page.getByRole("heading", { level: 1 });
const field = (page: Page) => page.getByRole("textbox", { name: "Deck name" });
const saveLabel = (page: Page) => page.locator("[data-save-status]");
const suffix = () => randomUUID().slice(0, 6);

test.describe("on a desktop", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("the Deck name is a field drawn as the heading: Enter saves, Esc and a blank name keep the name, and the text never moves", async ({
    page,
  }) => {
    await signIn(page);
    const before = `Before ${suffix()}`;
    const after = `After ${suffix()}`;
    const deckId = await createDeck(page, before);
    await page.goto(`${ORIGIN}/decks/${deckId}`);
    await expect(field(page)).toHaveValue(before);
    // The field is inside the page's h1, and no Rename button or pencil shows on a computer.
    await expect(heading(page).getByRole("textbox")).toHaveCount(1);
    await expect(page.getByRole("button", { name: /Rename/ })).toHaveCount(0);
    await expect(saveLabel(page)).toHaveText("Saved");

    // The text keeps the heading's size, weight and place, and the save label stays put, at rest and while editing.
    const look = () =>
      field(page).evaluate((input) => {
        const style = getComputedStyle(input);
        const range = document.createRange();
        const label = document.querySelector("[data-save-status]")!;
        range.selectNodeContents(input.closest("h1")!);
        return {
          size: style.fontSize,
          weight: style.fontWeight,
          // Where the text starts: the field's content box.
          left:
            input.getBoundingClientRect().left +
            parseFloat(style.paddingLeft) +
            parseFloat(style.borderLeftWidth),
          top:
            input.getBoundingClientRect().top +
            parseFloat(style.paddingTop) +
            parseFloat(style.borderTopWidth),
          label: label.getBoundingClientRect().left,
        };
      });
    const atRest = await look();
    expect(atRest.size).toBe("24px");
    expect(atRest.weight).toBe("600");
    const headingBox = (await heading(page).boundingBox())!;
    expect(Math.abs(atRest.left - headingBox.x)).toBeLessThan(1);
    await field(page).click();
    await expect(field(page)).toBeFocused();
    expect(await look()).toEqual(atRest);
    await expectPageChecks(page, "deck builder, renaming");

    await field(page).fill("x");
    await page.keyboard.press("Escape");
    await expect(field(page)).toHaveValue(before);
    await expect(heading(page)).toBeFocused();

    await field(page).fill("   ");
    await page.keyboard.press("Enter");
    await expect(field(page)).toHaveValue(before);

    await field(page).fill(after);
    // After a rename the page reads the Deck again, so Export sees the owner revision the rename moved.
    const reread = page.waitForResponse(
      (response) =>
        response.request().method() === "GET" &&
        new URL(response.url()).pathname === `/api/decks/${deckId}`
    );
    await page.keyboard.press("Enter");
    await expect(heading(page)).toBeFocused();
    await expect(field(page)).toHaveValue(after);
    expect((await reread).status()).toBe(200);
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(
      page.getByRole("status").filter({ hasText: "Renamed the Deck to" })
    ).toHaveText(`Renamed the Deck to ${after}.`);
    await expect
      .poll(async () => (await readDeck(page, deckId)).name)
      .toBe(after);

    // Leaving the field saves too.
    const left = `Left ${suffix()}`;
    await field(page).fill(left);
    await page.getByRole("button", { name: "Export", exact: true }).focus();
    await expect
      .poll(async () => (await readDeck(page, deckId)).name)
      .toBe(left);

    await page.getByRole("link", { name: "All Decks" }).click();
    await expect(
      page
        .getByRole("navigation", { name: "Deck index" })
        .getByRole("link", { name: left, exact: true })
    ).toBeVisible();
  });

  test("a name another Deck has keeps the field focused with the typed text, and a stale Deck is read again", async ({
    page,
  }) => {
    await signIn(page);
    const alpha = `Alpha ${suffix()}`;
    const beta = `Beta ${suffix()}`;
    const moved = `Moved ${suffix()}`;
    const gamma = `Gamma ${suffix()}`;
    await createDeck(page, alpha);
    const deckId = await createDeck(page, beta);
    await page.goto(`${ORIGIN}/decks/${deckId}`);
    await expect(field(page)).toHaveValue(beta);

    await field(page).fill(alpha);
    await page.keyboard.press("Enter");
    const alert = page.getByRole("alert");
    await expect(alert).toHaveText("Choose a different Deck name.");
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue(alpha);
    await expect(field(page)).toHaveAttribute("aria-invalid", "true");
    await expect(field(page)).toHaveAccessibleDescription(
      "Choose a different Deck name."
    );
    await expect(saveLabel(page)).toHaveText("Not saved");
    // Leaving it unchanged puts the saved name back rather than asking again.
    await page.keyboard.press("Tab");
    await expect(field(page)).toHaveValue(beta);
    await expect(alert).toHaveCount(0);
    await expect(saveLabel(page)).toHaveText("Saved");
    // Names over 120 characters can't be typed.
    await expect(field(page)).toHaveAttribute("maxlength", "120");

    const current = await readDeck(page, deckId);
    const behind = await page.request.patch(`${ORIGIN}/api/decks/${deckId}`, {
      headers: { origin: ORIGIN },
      data: {
        name: moved,
        version: current.version,
        idempotency_key: randomUUID(),
      },
    });
    expect(behind.status()).toBe(200);

    await field(page).fill(gamma);
    await page.keyboard.press("Enter");
    await expect(alert).toHaveText(
      "This Deck changed somewhere else, so it wasn't renamed. It's up to date now: try again."
    );
    await expect(field(page)).toBeFocused();
    await expect(field(page)).toHaveValue(gamma);
    await page.keyboard.press("Enter");
    await expect(alert).toHaveCount(0);
    await expect
      .poll(async () => (await readDeck(page, deckId)).name)
      .toBe(gamma);
  });

  test("a rename with no answer shows Not saved, and Try again reuses its idempotency key", async ({
    page,
  }) => {
    await signIn(page);
    const before = `Retry ${suffix()}`;
    const after = `Retried ${suffix()}`;
    const deckId = await createDeck(page, before);
    const sent: { keys: string[]; bodies: string[][] } = {
      keys: [],
      bodies: [],
    };
    await page.route(`**/api/decks/${deckId}`, async (route) => {
      const request = route.request();
      if (request.method() !== "PATCH") return route.continue();
      const body = request.postDataJSON() as Record<string, string>;
      sent.keys.push(body.idempotency_key);
      sent.bodies.push(Object.keys(body).sort());
      if (sent.keys.length === 1) return route.abort();
      return route.continue();
    });
    await page.goto(`${ORIGIN}/decks/${deckId}`);

    await field(page).fill(after);
    await page.keyboard.press("Enter");
    await expect(page.getByRole("alert")).toHaveText(
      "The Deck couldn't be renamed. Check your connection and try again."
    );
    await expect(saveLabel(page)).toContainText("Not saved");
    await saveLabel(page)
      .getByRole("button", { name: "Try again", exact: true })
      .click();
    await expect(saveLabel(page)).toHaveText("Saved");
    await expect(field(page)).toHaveValue(after);
    expect(sent.keys).toHaveLength(2);
    expect(sent.keys[0]).toBe(sent.keys[1]);
    expect(sent.bodies[1]).toEqual(["idempotency_key", "name", "version"]);
  });
});

test.describe("on a phone", () => {
  test.use({
    viewport: { width: 375, height: 812 },
    hasTouch: true,
    isMobile: true,
  });

  test("on a phone a faded pencil selects the name, the actions stay in one row and nothing scrolls sideways", async ({
    page,
  }) => {
    await signIn(page);
    const name = `Phone ${suffix()}`;
    const deckId = await createDeck(page, name);
    await page.goto(`${ORIGIN}/decks/${deckId}`);
    const pencil = page.getByRole("button", { name: "Rename Deck" });
    await expectTouchTarget(pencil);
    await pencil.tap();
    await expect(field(page)).toBeFocused();
    expect(
      await field(page).evaluate(
        (input: HTMLInputElement) =>
          input.value.slice(input.selectionStart!, input.selectionEnd!) ===
          input.value
      )
    ).toBe(true);
    // Import and Export are in the ⋯ menu here: Gather, Buy missing and ⋯ share one row.
    await expect(
      page.getByRole("button", { name: "Import", exact: true })
    ).toBeHidden();
    const more = page.getByRole("button", { name: "More Deck actions" });
    await expectTouchTarget(more);
    const tops = await Promise.all(
      [
        page.getByRole("button", { name: /^Gather/ }),
        page.getByRole("button", { name: "Buy missing" }),
        more,
      ].map(async (control) => (await control.boundingBox())!.y)
    );
    expect(new Set(tops).size).toBe(1);
    await more.tap();
    await expect(page.getByRole("menuitem")).toHaveText([
      "Import",
      "Export",
      // An empty Deck can't be published yet, so the reason follows the label.
      /^Publish…/,
      "Open in Want List",
      "Delete Deck…",
    ]);
    await page.keyboard.press("Escape");
    await expect(more).toBeFocused();
    await expectPageChecks(page, "deck builder, renaming, phone");
  });
});
