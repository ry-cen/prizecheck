// Collection's sort and display choices on the collector's account (#793): each device draws its own copy at once, then
// follows the account, so every signed-in device starts from the same choices. A second device is a second browser
// context signed in as the same collector, with browser storage of its own. Filters stay on each device.
import { expect, test, type Browser, type Page } from "@playwright/test";
import { Pool } from "pg";
import { startAsNewOwner } from "./support/owner";
import { signInAsOwner } from "./support/sign-in";
import { withView } from "./support/collection-controls";

const VIEWPORT = { width: 1280, height: 900 };
const STALE = "Your collection has changed since this view loaded.";

async function signIn(page: Page) {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  try {
    await pool.query("DELETE FROM auth_send_event");
    await startAsNewOwner(pool);
  } finally {
    await pool.end();
  }
  await signInAsOwner(page, "/collection");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All Owned");
}

/** Another device: its own browser context and storage, signed in as the same collector. */
async function secondDevice(browser: Browser) {
  const context = await browser.newContext({ viewport: VIEWPORT });
  const page = await context.newPage();
  await signInAsOwner(page, "/collection");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All Owned");
  return { context, page };
}

const sort = (page: Page) =>
  page.getByRole("combobox", { name: "Sort", exact: true });
const layout = (page: Page, name: "Spread" | "Piles") =>
  page
    .getByRole("radiogroup", { name: "Layout" })
    .getByRole("radio", { name, exact: true });
const size = (page: Page) =>
  page.getByRole("combobox", { name: "Card Size", exact: true });
const names = (page: Page) =>
  page.getByRole("button", { name: "Names", exact: true });
const prices = (page: Page) =>
  page.getByRole("button", { name: "Prices", exact: true });

async function expectChoices(
  page: Page,
  choices: {
    sort: string;
    size: string;
    names: boolean;
    prices: boolean;
    layout?: "Spread" | "Piles";
  }
) {
  await withView(page, async () => {
    await expect(layout(page, choices.layout ?? "Spread")).toBeChecked();
    await expect(sort(page)).toHaveValue(choices.sort);
    await expect(size(page)).toHaveValue(choices.size);
    await expect(names(page)).toHaveAttribute(
      "aria-pressed",
      String(choices.names)
    );
    await expect(prices(page)).toHaveAttribute(
      "aria-pressed",
      String(choices.prices)
    );
  });
}

const api = async (page: Page, path: string) => {
  const response = await page.request.get(new URL(path, page.url()).href);
  expect(response.status(), path).toBe(200);
  return response.json();
};
const accountPreferences = (page: Page) =>
  api(page, "/api/settings/preferences");
const userId = async (page: Page) =>
  ((await api(page, "/auth/session")) as { userId: string }).userId;

/** Waits until this device has no preference change the account hasn't answered. */
const settled = (page: Page) =>
  expect
    .poll(() =>
      page.evaluate(() => {
        const state = Object.entries(localStorage).find(([key]) =>
          key.startsWith("prizecheck:account-preferences:v1:")
        )?.[1];
        return state ? JSON.parse(state).unsent : null;
      })
    )
    .toEqual({});

/** Makes this device one from before the account kept preferences: `stored` in its browser storage, never synced. A
 * device that has read an account with preferences remembers it, so wait for that read first (`accountHasSome`). */
async function storedBeforeRelease(
  page: Page,
  stored: object,
  accountHasSome: boolean
) {
  if (accountHasSome) await settled(page);
  const user = await userId(page);
  await page.evaluate(
    ([user, stored]) => {
      localStorage.setItem(
        `prizecheck:workspace:preferences:v1:${user}`,
        stored
      );
      localStorage.removeItem(`prizecheck:account-preferences:v1:${user}`);
    },
    [user, JSON.stringify(stored)]
  );
  await page.reload();
}

test("sort and display chosen on one device are where a second signed-in device starts, and two devices keep different changes", async ({
  page,
  browser,
}) => {
  await page.setViewportSize(VIEWPORT);
  await signIn(page);
  const { owner_revision: revision } = await api(
    page,
    "/api/collection/revision"
  );
  await withView(page, async () => {
    await sort(page).selectOption("set-asc");
    await layout(page, "Piles").click();
    await size(page).selectOption("medium");
    await names(page).click();
    await prices(page).click();
  });
  await settled(page);

  const phone = await secondDevice(browser);
  try {
    await expectChoices(phone.page, {
      sort: "set-asc",
      layout: "Piles",
      size: "medium",
      names: true,
      prices: true,
    });

    // Each device changes a different preference from the same revision: both changes stay.
    await withView(phone.page, () =>
      sort(phone.page).selectOption("quantity-desc")
    );
    await withView(page, () => size(page).selectOption("small"));
    await settled(phone.page);
    await settled(page);
    for (const device of [page, phone.page]) {
      await device.reload();
      await expectChoices(device, {
        sort: "quantity-desc",
        layout: "Piles",
        size: "small",
        names: true,
        prices: true,
      });
    }
    expect(await accountPreferences(page)).toEqual({
      preferences: {
        sort: "quantity-desc",
        layout: "piles",
        card_size: "small",
        names: true,
        prices: true,
      },
      revision: expect.any(Number),
    });
    // Preferences are not an inventory change: the revision Collection's stale check reads never moved.
    expect(await api(page, "/api/collection/revision")).toEqual({
      owner_revision: revision,
    });
    for (const device of [page, phone.page])
      await expect(device.getByText(STALE)).toHaveCount(0);
  } finally {
    await phone.context.close();
  }
});

test("a device's choices from before carry over to the account once, and another device's own never overwrite them", async ({
  page,
  browser,
}) => {
  await page.setViewportSize(VIEWPORT);
  await signIn(page);
  await storedBeforeRelease(
    page,
    {
      sort: "set-desc",
      filters: { set: "", category: "Energy", type: "" },
      display: { size: "small", names: true, prices: false },
    },
    false
  );
  await settled(page);
  await expectChoices(page, {
    sort: "set-desc",
    size: "small",
    names: true,
    prices: false,
  });
  await expect(
    page.getByRole("button", { name: "Filters, 1 active", exact: true })
  ).toBeVisible();
  expect(await accountPreferences(page)).toEqual({
    preferences: {
      sort: "set-desc",
      layout: "spread",
      card_size: "small",
      names: true,
      prices: false,
    },
    revision: 1,
  });

  const phone = await secondDevice(browser);
  try {
    // A new device with nothing chosen takes the account's choices, not its own defaults; the filter stays behind.
    await expectChoices(phone.page, {
      sort: "set-desc",
      size: "small",
      names: true,
      prices: false,
    });
    await expect(
      phone.page.getByRole("button", { name: "Filters", exact: true })
    ).toBeVisible();
    // A device with choices of its own from before: the account already has choices, so it keeps them and the device
    // takes them.
    await storedBeforeRelease(
      phone.page,
      {
        sort: "name-desc",
        filters: { set: "", category: "", type: "" },
        display: { size: "medium", names: false, prices: false },
      },
      true
    );
    await settled(phone.page);
    const account = {
      sort: "set-desc",
      size: "small",
      names: true,
      prices: false,
    };
    await expectChoices(phone.page, account);
    await page.reload();
    await expectChoices(page, account);
    expect((await accountPreferences(page)).revision).toBe(1);
  } finally {
    await phone.context.close();
  }
});

test("without a reachable preferences route, Collection uses this device's choices and nothing errors", async ({
  page,
}) => {
  await page.setViewportSize(VIEWPORT);
  await signIn(page);
  await withView(page, () => names(page).click());
  await settled(page);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/settings/preferences", (route) => route.abort());
  await page.reload();
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("All Owned");
  await withView(page, async () => {
    await expect(names(page)).toHaveAttribute("aria-pressed", "true");
    await sort(page).selectOption("set-asc");
    await prices(page).click();
  });
  await expectChoices(page, {
    sort: "set-asc",
    size: "small",
    names: true,
    prices: true,
  });
  await expect(page.getByRole("alert")).toHaveCount(0);
  expect(errors).toEqual([]);

  // Once the route answers again, the changes made meanwhile reach the account.
  await page.unroute("**/api/settings/preferences");
  await page.reload();
  await settled(page);
  expect((await accountPreferences(page)).preferences).toEqual({
    sort: "set-asc",
    layout: "spread",
    card_size: "small",
    names: true,
    prices: true,
  });
});
