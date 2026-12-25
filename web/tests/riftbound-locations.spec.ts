import { expect, type Locator, type Page } from "@playwright/test";
import { test } from "./support/art-upstream";
const origin = process.env.TEST_ORIGIN || "http://127.0.0.1:5173";
const entry = `${origin}/src/games/riftbound/local/index.html`;
const path = "/src/games/riftbound/local/collectionFixtures.ts";
/** Chooses one of the Location's actions from the ⋯ menu in its settings. */
async function choose(settings: Locator, name: "Rename" | "Move" | "Delete") {
  await settings.getByRole("button", { name: /^More Actions for / }).click();
  await settings.getByRole("menuitem", { name, exact: true }).click();
}

async function inspect(page: Page, owner = "a", scenario = "normal") {
  return page.evaluate(
    async ({ path, owner, scenario }) => {
      const m = await import(path);
      return structuredClone(m.collectionFixtureStore(owner, scenario));
    },
    { path, owner, scenario }
  );
}
for (const width of [1280, 375]) {
  test(`ordinary fixture Location management at ${width}`, async ({
    page,
  }, info) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 });
    const calls: string[] = [];
    page.on("request", (r) => {
      if (/^\/(api|auth)(\/|$)/.test(new URL(r.url()).pathname))
        calls.push(r.url());
    });
    await page.addInitScript(() =>
      localStorage.setItem(
        "prizecheck:workspace:preferences:v1:1",
        "wp3-sentinel"
      )
    );
    await page.goto(`${entry}#riftbound:section=collection`);
    const phone = width === 375;
    const drawer = page.getByRole("dialog", { name: "Locations", exact: true });
    const openNav = async () => {
      if (phone && !(await drawer.isVisible()))
        await page
          .getByRole("button", { name: "Locations", exact: true })
          .click();
    };
    const nav = () =>
      phone
        ? drawer
        : page.locator("aside").filter({
            has: page.getByRole("navigation", {
              name: "Locations",
              exact: true,
            }),
          });
    const dialog = page.getByRole("dialog", {
      name: "Create Location",
      exact: true,
    });
    const settings = page.getByRole("dialog", {
      name: /^(Travel box|Journey box|Binders|Empty binder|Unsorted)$/,
      exact: true,
    });
    await openNav();
    await expect(
      nav().getByRole("button", { name: "Create Location", exact: true })
    ).toBeVisible();
    const other = await inspect(page, "b");
    const shot = async (name: string) => {
      const filename = info.outputPath(`${name}-${width}.png`);
      await page.screenshot({ path: filename });
      await info.attach(name, { path: filename, contentType: "image/png" });
    };
    if (!phone)
      await nav()
        .getByRole("link", { name: "Empty binder", exact: true })
        .hover();
    await shot(phone ? "phone-drawer-tools" : "desktop-sidebar-tools");
    const manage = nav().getByRole("button", {
      name: "Manage Locations",
      exact: true,
    });
    await manage.evaluate((button) => {
      (document.activeElement as HTMLElement)?.blur();
      (button as HTMLButtonElement).click();
    });
    await expect(
      page.getByRole("dialog", { name: "Manage Locations", exact: true })
    ).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(manage).toBeFocused();
    const create = async (name: string, parent = "") => {
      await openNav();
      await nav()
        .getByRole("button", { name: "Create Location", exact: true })
        .click();
      await dialog
        .getByRole("textbox", { name: "Name", exact: true })
        .fill(name);
      await dialog
        .getByRole("combobox", { name: "Parent", exact: true })
        .selectOption(parent);
      await dialog
        .getByRole("button", { name: "Create Location", exact: true })
        .click();
      await expect(dialog).toHaveCount(0);
    };
    await nav()
      .getByRole("button", { name: "Create Location", exact: true })
      .focus();
    await page.keyboard.press("Enter");
    await dialog
      .getByRole("textbox", { name: "Name", exact: true })
      .fill("Travel box");
    await shot(phone ? "phone-create" : "desktop-create");
    await page.keyboard.press("Escape");
    await expect(
      nav().getByRole("button", { name: "Create Location", exact: true })
    ).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(
      dialog.getByRole("textbox", { name: "Name", exact: true })
    ).toBeFocused();
    await page.keyboard.type("Travel box");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Tab");
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    await expect(
      nav().getByRole("button", { name: "Create Location", exact: true })
    ).toBeFocused();
    await create("Spare sleeves", "2");
    await openNav();
    await nav().getByRole("button", { name: "Binders", exact: true }).click();
    await nav()
      .getByRole("button", {
        name: "Add Child Location to Binders / Blue binder",
        exact: true,
      })
      .click();
    await page.keyboard.press("Escape");
    const childOpener = nav().getByRole("button", {
      name: "Add Child Location to Binders / Blue binder",
      exact: true,
    });
    await childOpener.evaluate((button) => {
      (document.activeElement as HTMLElement)?.blur();
      (button as HTMLButtonElement).click();
    });
    await page.keyboard.press("Escape");
    await expect(childOpener).toBeFocused();
    await childOpener.evaluate((button) => {
      (document.activeElement as HTMLElement)?.blur();
      (button as HTMLButtonElement).click();
    });
    await expect(dialog.getByRole("combobox", { name: "Parent" })).toHaveValue(
      "3"
    );
    await dialog
      .getByRole("textbox", { name: "Name", exact: true })
      .fill("Blue pages");
    await dialog
      .getByRole("radio", { name: "Move Existing Cards into Blue pages" })
      .check();
    await dialog
      .getByRole("button", { name: "Create Location", exact: true })
      .click();
    await expect(dialog).toHaveCount(0);
    await expect(
      nav().getByRole("button", {
        name: "Add Child Location to Binders / Blue binder",
        exact: true,
      })
    ).toBeFocused();
    const converted = await inspect(page);
    const child = converted.locations.find(
      (n: { name: string }) => n.name === "Blue pages"
    );
    expect(
      converted.rows.some((r: { locationId: string }) => r.locationId === "3")
    ).toBe(false);
    expect(
      converted.rows.some(
        (r: { locationId: string }) => r.locationId === child.id
      )
    ).toBe(true);
    await openNav();
    await nav().getByRole("link", { name: "Travel box", exact: true }).click();
    await expect(
      page.getByRole("region", { name: "Collection results" })
    ).toContainText("No cards in this Location.");

    await openNav();
    await nav()
      .getByRole("button", { name: "Settings for Travel box", exact: true })
      .evaluate((button) => {
        (document.activeElement as HTMLElement)?.blur();
        (button as HTMLButtonElement).click();
      });
    await shot("settings");
    await choose(settings, "Rename");
    const beforeNoop = await inspect(page);
    await expect(
      settings.getByRole("button", { name: "Save Name", exact: true })
    ).toBeDisabled();
    expect((await inspect(page)).revision).toBe(beforeNoop.revision);
    await settings.getByRole("textbox", { name: "New Name" }).fill("Binders");
    await settings.getByRole("button", { name: "Save Name" }).click();
    await expect(settings.getByRole("alert")).toContainText(
      "A sibling already has that name."
    );
    await settings
      .getByRole("textbox", { name: "New Name" })
      .fill("Journey box");
    await settings.getByRole("button", { name: "Save Name" }).click();
    await expect(settings).toHaveCount(0);
    await expect(
      nav().getByRole("button", {
        name: "Settings for Journey box",
        exact: true,
      })
    ).toBeFocused();
    await openNav();
    if (phone && (await drawer.isVisible()))
      await page.keyboard.press("Escape");
    await expect(
      page.getByRole("heading", { name: "Journey box", exact: true })
    ).toBeVisible();
    await openNav();
    await nav()
      .getByRole("button", { name: "Settings for Binders", exact: true })
      .click();
    await choose(settings, "Move");
    await expect(
      settings.getByRole("combobox", { name: "Parent", exact: true })
    ).toBeFocused();
    await expect(
      settings.getByRole("combobox").locator('option[value="2"]')
    ).toHaveCount(0);
    await expect(
      settings.getByRole("combobox").locator('option[value="3"]')
    ).toHaveCount(0);
    await settings.getByRole("button", { name: "Cancel", exact: true }).click();
    await nav()
      .getByRole("button", { name: "Settings for Journey box", exact: true })
      .click();
    await choose(settings, "Move");
    await settings.getByRole("combobox").selectOption("2");
    await settings
      .getByRole("button", { name: "Move Location", exact: true })
      .click();
    await expect(settings).toHaveCount(0);
    await openNav();
    await nav()
      .getByRole("button", { name: "Settings for Binders", exact: true })
      .click();
    // At rest only the ⋯ trigger shows.
    const more = settings.getByRole("button", {
      name: /^More Actions for /,
    });
    await expect(more).toHaveAttribute("aria-expanded", "false");
    await expect(settings.getByRole("menu")).toHaveCount(0);
    await expect(
      settings.getByRole("button", { name: /^(Rename|Move|Delete)/ })
    ).toHaveCount(0);
    await more.focus();
    await page.keyboard.press("Enter");
    const del = settings.getByRole("menuitem", { name: "Delete", exact: true });
    await expect(del).toHaveAttribute("aria-disabled", "true");
    await expect(del).toHaveAccessibleDescription(
      "Only an empty Location with no children can be deleted."
    );
    for (const name of ["Rename", "Move", "Delete"])
      await expect(
        settings.getByRole("menuitem", { name, exact: true })
      ).toBeInViewport({ ratio: 1 });
    await shot("actions-menu");
    // Escape closes only the menu.
    await page.keyboard.press("Escape");
    await expect(settings.getByRole("menu")).toHaveCount(0);
    await expect(more).toBeFocused();
    await page.keyboard.press("Enter");
    await page.keyboard.press("Enter");
    await expect(
      settings.getByRole("textbox", { name: "New Name" })
    ).toBeFocused();
    await page.keyboard.press("Escape");
    await nav()
      .getByRole("button", { name: "Settings for Unsorted", exact: true })
      .click();
    // Unsorted holds cards: the same menu as any Location, and no way to delete it yet.
    await settings
      .getByRole("button", { name: "More Actions for Unsorted", exact: true })
      .click();
    await expect(
      settings.getByRole("menuitem", { name: "Delete", exact: true })
    ).toHaveAttribute("aria-disabled", "true");
    await shot("unsorted-actions");
    await page.keyboard.press("Escape");
    await choose(settings, "Rename");
    await settings.getByRole("textbox", { name: "New Name" }).fill("Inbox");
    await settings.getByRole("button", { name: "Save Name" }).click();
    await expect(settings.getByRole("alert")).toContainText(
      "The top-level Unsorted Location can only be renamed or moved once it is empty."
    );
    await page.keyboard.press("Escape");
    if (phone) await page.keyboard.press("Escape");
    await openNav();
    await nav()
      .getByRole("link", { name: "Empty binder", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Empty binder", exact: true })
    ).toBeVisible();
    await openNav();
    await nav()
      .getByRole("button", { name: "Settings for Empty binder", exact: true })
      .click();
    await choose(settings, "Delete");
    await expect(
      settings.getByRole("textbox", { name: "Location Name" })
    ).toBeFocused();
    await settings
      .getByRole("textbox", { name: "Location Name" })
      .fill("wrong");
    await expect(
      settings.getByRole("button", { name: "Delete Location", exact: true })
    ).toBeDisabled();
    await expect(settings.getByRole("alert")).toHaveCount(0);
    await settings
      .getByRole("textbox", { name: "Location Name" })
      .fill(" Empty binder ");
    await settings
      .getByRole("button", { name: "Delete Location", exact: true })
      .click();
    await expect(settings).toHaveCount(0);
    if (phone && (await drawer.isVisible()))
      await page.keyboard.press("Escape");
    await expect(
      page.getByRole("heading", { name: "All Owned", exact: true })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "All Owned", exact: true })
    ).toBeFocused();
    expect(await inspect(page, "b")).toEqual(other);
    expect(
      await page.evaluate(() =>
        localStorage.getItem("prizecheck:workspace:preferences:v1:1")
      )
    ).toBe("wp3-sentinel");
    expect(calls).toEqual([]);
  });
  for (const scenario of [
    "location-failure",
    "location-stale",
    "location-slow",
  ])
    test(`${scenario} lifecycle at ${width}`, async ({ page }) => {
      await page.setViewportSize({ width, height: width === 375 ? 812 : 800 });
      await page.goto(
        `${entry}?collection=${scenario}#riftbound:section=collection`
      );
      if (width === 375)
        await page
          .getByRole("button", { name: "Locations", exact: true })
          .click();
      await page
        .getByRole("button", { name: "Settings for Empty binder", exact: true })
        .filter({ visible: true })
        .click();
      const dialog = page.getByRole("dialog", {
        name: /^(Travel box|Journey box|Binders|Empty binder|Unsorted)$/,
        exact: true,
      });
      if (scenario === "location-stale")
        await page.evaluate(async (path) => {
          const m = await import(path);
          const writer = m.collectionFixtureWriter("a", "location-stale");
          const edit = writer.editLocation;
          const requests: { version: number; key: string }[] = [];
          writer.editLocation = (
            input: { version: number },
            options: { idempotencyKey: string }
          ) => {
            requests.push({
              version: input.version,
              key: options.idempotencyKey,
            });
            return edit(input, options);
          };
          document.addEventListener("wp3-requests", () => {
            document.body.dataset.locationRequests = JSON.stringify(requests);
          });
        }, path);
      await choose(dialog, "Rename");
      await dialog
        .getByRole("textbox", { name: "New Name" })
        .fill("Saved once");
      if (scenario === "location-slow")
        await page.evaluate(async (path) => {
          const m = await import(path);
          const writer = m.collectionFixtureWriter("a", "location-slow");
          const edit = writer.editLocation;
          // Deliberately ignore cancellation to simulate a server that confirms after navigation.
          writer.editLocation = (
            input: unknown,
            options: { signal: AbortSignal; idempotencyKey: string }
          ) =>
            edit(input, { ...options, signal: new AbortController().signal });
        }, path);
      await dialog.getByRole("button", { name: "Save Name" }).click();
      if (scenario === "location-slow") {
        await page.evaluate(() => {
          location.hash = "#riftbound:section=catalog";
        });
        await expect(dialog).toHaveCount(0);
        await expect(
          page.getByRole("region", { name: "Catalog results" })
        ).toBeVisible();
        await expect
          .poll(async () => (await inspect(page, "a", scenario)).revision)
          .toBe(2);
        await expect(
          page.getByRole("region", { name: "Notifications" })
        ).not.toContainText("Renamed");
      } else {
        await expect(dialog.getByRole("alert")).toBeVisible();
        await dialog
          .getByRole("button", {
            name:
              scenario === "location-stale" ? "Reload and Retry" : "Save Name",
            exact: true,
          })
          .click();
        await expect(dialog).toHaveCount(0);
        if (scenario === "location-stale") {
          const requests = await page.evaluate(() => {
            document.dispatchEvent(new Event("wp3-requests"));
            return JSON.parse(document.body.dataset.locationRequests!);
          });
          expect(requests.map((r: { version: number }) => r.version)).toEqual([
            1, 2,
          ]);
          expect(requests[0].key).not.toBe(requests[1].key);
        }
        await expect
          .poll(async () => (await inspect(page, "a", scenario)).revision)
          .toBe(2);
      }
    });
}

test("Enter in the Rename field saves once, and sends nothing for an unchanged name", async ({
  page,
}) => {
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto(`${entry}#riftbound:section=collection`);
  await page
    .getByRole("button", { name: "Settings for Empty binder", exact: true })
    .filter({ visible: true })
    .click();
  const dialog = page.getByRole("dialog", {
    name: "Empty binder",
    exact: true,
  });
  await page.evaluate(async (path) => {
    const m = await import(path);
    const writer = m.collectionFixtureWriter("a", "normal");
    const edit = writer.editLocation;
    const names: string[] = [];
    writer.editLocation = (input: { name: string }, options: unknown) => {
      names.push(input.name);
      return edit(input, options);
    };
    document.addEventListener("wp3-requests", () => {
      document.body.dataset.locationRequests = JSON.stringify(names);
    });
  }, path);
  const written = () =>
    page.evaluate(() => {
      document.dispatchEvent(new Event("wp3-requests"));
      return JSON.parse(document.body.dataset.locationRequests || "[]");
    });
  await choose(dialog, "Rename");
  const field = dialog.getByRole("textbox", { name: "New Name" });
  await expect(field).toBeEnabled();
  await field.focus();
  await expect(field).toBeFocused();
  // Unchanged name: the real Enter key must not send a write.
  await page.keyboard.press("Enter");
  await expect(field).toBeVisible();
  expect(await written()).toEqual([]);
  await field.fill("Renamed binder");
  await field.focus();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Enter");
  await expect(dialog).toHaveCount(0);
  expect(await written()).toEqual(["Renamed binder"]);
  expect((await inspect(page)).revision).toBe(2);
});

/** Press Tab until the target has focus, as a keyboard collector would. */
async function tabTo(page: Page, target: Locator) {
  for (let i = 0; i < 8; i++) {
    await page.keyboard.press("Tab");
    if (await target.evaluate((el) => el === document.activeElement)) return;
  }
  await expect(target).toBeFocused();
}

for (const width of [1280, 375])
  test(`a Move is paused and the source's change is shown at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 });
    await page.goto(
      `${entry}?collection=location-stale#riftbound:section=collection`
    );
    if (width === 375)
      await page
        .getByRole("button", { name: "Locations", exact: true })
        .click();
    await page
      .getByRole("button", { name: "Settings for Empty binder", exact: true })
      .filter({ visible: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Empty binder",
      exact: true,
    });
    await choose(dialog, "Move");
    await dialog.getByRole("combobox").selectOption("2");
    await dialog
      .getByRole("button", { name: "Move Location", exact: true })
      .click();
    const retry = dialog.getByRole("button", {
      name: "Reload and Retry",
      exact: true,
    });
    await expect(retry).toBeVisible();
    // The refusal's read is still running while the controls are disabled; wait for them before using the keys.
    await expect(retry).toBeEnabled();
    await expect(dialog.getByRole("combobox")).toBeEnabled();
    // The source gains a copy before the collector confirms again.
    await page.evaluate(async (path) => {
      const m = await import(path);
      const store = m.collectionFixtureStore("a", "location-stale");
      store.rows.push({ ...store.rows[0], locationId: "5", quantity: 1 });
    }, path);
    // Real keys only: from the parent choice, Tab past Cancel to the submit button and press Enter.
    await dialog.getByRole("combobox").focus();
    await tabTo(page, retry);
    await page.keyboard.press("Enter");
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole("alert")).toContainText(
      "Copies: 1 copy (was 0 copies)"
    );
    // The pause moves focus to what changed, so a repeated Enter confirms nothing unseen.
    await expect(dialog.getByRole("alert")).toBeFocused();
    await page.keyboard.press("Enter");
    const paused = await inspect(page, "a", "location-stale");
    expect(
      paused.locations.find((n: { id: string }) => n.id === "5").parent_id
    ).toBe(null);
    await expect(retry).toBeEnabled();
    await tabTo(page, retry);
    await page.keyboard.press("Enter");
    await expect(dialog).toHaveCount(0);
    const moved = await inspect(page, "a", "location-stale");
    expect(
      moved.locations.find((n: { id: string }) => n.id === "5").parent_id
    ).toBe("2");
  });

for (const [scenario, message] of [
  [
    "location-stale-refused",
    "Binders already has a Location named Empty binder.",
  ],
  ["location-stale-failed", "Unable to save this change. Please retry."],
] as const)
  test(`focus stays in the dialog when a retried Move is read unchanged and then fails (${scenario})`, async ({
    page,
  }) => {
    await page.goto(
      `${entry}?collection=${scenario}#riftbound:section=collection`
    );
    await page
      .getByRole("button", { name: "Settings for Empty binder", exact: true })
      .filter({ visible: true })
      .click();
    const dialog = page.getByRole("dialog", {
      name: "Empty binder",
      exact: true,
    });
    const inDialog = () =>
      page.evaluate(() => {
        const active = document.activeElement;
        return (
          !!active &&
          active !== document.body &&
          !!active.closest("dialog[open]")
        );
      });
    await choose(dialog, "Move");
    await dialog.getByRole("combobox").selectOption("2");
    await dialog
      .getByRole("button", { name: "Move Location", exact: true })
      .click();
    const retry = dialog.getByRole("button", {
      name: "Reload and Retry",
      exact: true,
    });
    await expect(retry).toBeEnabled();
    await expect(dialog.getByRole("combobox")).toBeEnabled();
    // A copy arrives, so the first Reload and retry stops on a list of changes.
    await page.evaluate(
      async ({ path, scenario }) => {
        const m = await import(path);
        const store = m.collectionFixtureStore("a", scenario);
        store.rows.push({ ...store.rows[0], locationId: "5", quantity: 1 });
      },
      { path, scenario }
    );
    await dialog.getByRole("combobox").focus();
    await tabTo(page, retry);
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText(
      "Copies: 1 copy (was 0 copies)"
    );
    await expect(dialog.getByRole("alert")).toBeFocused();
    // Nothing changes before the second Reload and retry: the read is unchanged, the alert goes, the write is sent and fails.
    await expect(retry).toBeEnabled();
    await tabTo(page, retry);
    await page.keyboard.press("Enter");
    await expect(dialog.getByRole("alert")).toContainText(message);
    await expect(dialog).toBeVisible();
    await expect.poll(inDialog).toBe(true);
  });

for (const width of [1280, 375])
  test(`viewed leaf conversion and move redirect at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 375 ? 812 : 800 });
    await page.goto(`${entry}#riftbound:section=collection`);
    const phone = width === 375;
    const drawer = page.getByRole("dialog", { name: "Locations", exact: true });
    const open = async () => {
      if (phone && !(await drawer.isVisible()))
        await page
          .getByRole("button", { name: "Locations", exact: true })
          .click();
    };
    const nav = () =>
      page
        .getByRole("navigation", { name: "Locations", exact: true })
        .filter({ visible: true });
    await open();
    await nav().getByRole("button", { name: "Binders", exact: true }).click();
    await nav().getByRole("link", { name: "Blue binder", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "Blue binder", exact: true })
    ).toBeVisible();
    await open();
    await nav()
      .getByRole("button", {
        name: "Add Child Location to Binders / Blue binder",
        exact: true,
      })
      .click();
    const create = page.getByRole("dialog", {
      name: "Create Location",
      exact: true,
    });
    await create
      .getByRole("textbox", { name: "Name", exact: true })
      .fill("Viewed pages");
    await create
      .getByRole("radio", { name: "Move Existing Cards into Viewed pages" })
      .check();
    await create
      .getByRole("button", { name: "Create Location", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "All Owned", exact: true })
    ).toBeFocused();
    if (phone) await expect(drawer).not.toBeVisible();
    const converted = await inspect(page);
    const child = converted.locations.find(
      (n: { name: string }) => n.name === "Viewed pages"
    );
    expect(
      converted.rows.some(
        (r: { locationId: string }) => r.locationId === child.id
      )
    ).toBe(true);
    expect(
      converted.rows.some((r: { locationId: string }) => r.locationId === "3")
    ).toBe(false);
    await open();
    await nav()
      .getByRole("link", { name: "Empty binder", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "Empty binder", exact: true })
    ).toBeVisible();
    await open();
    await nav()
      .getByRole("button", {
        name: "Settings for Binders / Red binder",
        exact: true,
      })
      .click();
    const settings = page.getByRole("dialog", {
      name: "Red binder",
      exact: true,
    });
    await choose(settings, "Move");
    await expect(
      settings.getByRole("combobox").locator('option[value="2"]')
    ).toHaveCount(0);
    await settings.getByRole("combobox").selectOption("5");
    await settings
      .getByRole("button", { name: "Move Location", exact: true })
      .click();
    await expect(
      page.getByRole("heading", { name: "All Owned", exact: true })
    ).toBeFocused();
    if (phone) await expect(drawer).not.toBeVisible();
    const moved = await inspect(page);
    expect(
      moved.locations.find((n: { id: string }) => n.id === "4").parent_id
    ).toBe("5");
    expect(moved.locations.find((n: { id: string }) => n.id === "5").kind).toBe(
      "organization"
    );
  });

for (const width of [1280, 390])
  test(`a stocked Unsorted takes Locations, keeping its cards in a nested Unsorted, at ${width}`, async ({
    page,
  }) => {
    await page.setViewportSize({ width, height: width === 390 ? 844 : 800 });
    await page.goto(`${entry}#riftbound:section=collection`);
    const phone = width === 390;
    const drawer = page.getByRole("dialog", { name: "Locations", exact: true });
    const nav = async () => {
      if (phone && !(await drawer.isVisible()))
        await page
          .getByRole("button", { name: "Locations", exact: true })
          .click();
      return page
        .getByRole("navigation", { name: "Locations", exact: true })
        .filter({ visible: true });
    };
    const before = await inspect(page);
    const copies = (
      store: { rows: { locationId: string; quantity: number }[] },
      id: string
    ) =>
      store.rows
        .filter((r) => r.locationId === id)
        .reduce((n, r) => n + r.quantity, 0);
    const nested = (
      store: { locations: { id: string; name: string; parent_id: string }[] },
      parent: string
    ) =>
      store.locations.find(
        (n) => n.name === "Unsorted" && n.parent_id === parent
      )!.id;

    await (
      await nav()
    )
      .getByRole("button", {
        name: "Add Child Location to Unsorted",
        exact: true,
      })
      .click();
    const create = page.getByRole("dialog", {
      name: "Create Location",
      exact: true,
    });
    const submit = create.getByRole("button", {
      name: "Create Location",
      exact: true,
    });
    const name = create.getByRole("textbox", { name: "Name", exact: true });
    await expect(create.getByRole("combobox")).toHaveValue("1");
    await name.fill("Unsorted");
    const separate = create.getByRole("radio", {
      name: "Create a Separate Unsorted Child for Existing Cards",
    });
    await expect(
      create.getByRole("group", {
        name: "Unsorted contains cards. Where should they go?",
      })
    ).toBeVisible();
    await expect(create.getByRole("radio")).toHaveCount(2);
    await expect(create.getByRole("radio", { checked: true })).toHaveCount(0);
    await expect(submit).toBeDisabled();
    await separate.check();
    await submit.click();
    await expect(create.getByRole("alert")).toContainText(
      "The separate Unsorted child needs a unique name."
    );
    await expect(name).toBeFocused();
    expect((await inspect(page)).revision).toBe(before.revision);
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type("Pages");
    await expect(create.getByRole("alert")).toHaveCount(0);
    await submit.click();
    await expect(create).toHaveCount(0);
    const added = await inspect(page);
    expect([copies(added, "1"), copies(added, nested(added, "1"))]).toEqual([
      0,
      copies(before, "1"),
    ]);

    // Empty binder goes into Blue binder, whose cards stay in a nested Unsorted.
    await (
      await nav()
    )
      .getByRole("button", { name: "Settings for Empty binder", exact: true })
      .click();
    const settings = page.getByRole("dialog", {
      name: "Empty binder",
      exact: true,
    });
    await choose(settings, "Move");
    await settings
      .getByRole("combobox")
      .selectOption({ label: "Binders / Blue binder" });
    await expect(settings).toContainText(
      `Blue binder holds ${copies(before, "3")} copies. They move into a new Unsorted child inside it, so every card stays in a storage location.`
    );
    await settings
      .getByRole("button", { name: "Move Location", exact: true })
      .click();
    await expect(settings).toHaveCount(0);
    const moved = await inspect(page);
    expect(
      moved.locations.find((n: { id: string }) => n.id === "5").parent_id
    ).toBe("3");
    expect([copies(moved, "3"), copies(moved, nested(moved, "3"))]).toEqual([
      0,
      copies(before, "3"),
    ]);
    await (
      await nav()
    )
      .getByRole("button", { name: "Unsorted", exact: true })
      .click();
    await expect(
      (await nav())
        .getByRole("list", { name: "Unsorted", exact: true })
        .getByRole("link")
    ).toHaveText([/Pages/, /Unsorted/]);
  });
