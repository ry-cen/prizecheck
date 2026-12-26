// Dragging Riftbound copies onto a Location, and Manage Locations (#954), against a disposable migrated Riftbound database
// through the real gateway (web/tests/support/riftbound-stack.ts). Every result is read back from the API. What the
// collector sees while dragging, and the failures, are in riftbound-drag.spec.ts.
import { randomUUID } from "node:crypto";
import { expect, test, type Locator, type Page } from "@playwright/test";
import {
  startRiftboundStack,
  type RiftboundStack,
} from "./support/riftbound-stack";

test.describe.configure({ mode: "serial", timeout: 120_000 });
// A trace, screenshot or video would keep cookie headers and the OAuth callback URL (code and state) of the sign-in walk.
test.use({
  trace: "off",
  screenshot: "off",
  video: "off",
  viewport: { width: 1280, height: 900 },
});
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

type Node = {
  id: string;
  name: string;
  kind: string;
  parent_id: string | null;
  version: number;
  copy_count: string;
};
async function tree(page: Page): Promise<Node[]> {
  const answer = await page.request.get(
    `${stack.origin}/api/riftbound/location-tree`
  );
  expect(answer.ok()).toBe(true);
  return (await answer.json()).locations;
}
/** Each Location's path and copies, as the API has them. */
async function places(page: Page) {
  const nodes = await tree(page);
  const path = (node: Node): string => {
    const parent = nodes.find(({ id }) => id === node.parent_id);
    return parent ? `${path(parent)} / ${node.name}` : node.name;
  };
  return Object.fromEntries(
    nodes.map((node) => [
      path(node),
      node.kind === "organization"
        ? "Folder"
        : `${node.kind} ${node.copy_count}`,
    ])
  );
}
async function send(page: Page, path: string, data: object) {
  const answer = await page.request.post(
    `${stack.origin}/api/riftbound${path}`,
    {
      headers: { origin: stack.origin },
      data: { ...data, idempotency_key: randomUUID() },
    }
  );
  expect(answer.ok()).toBe(true);
  return answer.json();
}
/** A new collector with 3 copies in Unsorted, 2 in Box, an empty Binder and a Deck. */
async function start(page: Page) {
  await stack.signIn(page);
  const [unsorted] = await tree(page);
  const create = async (path: string, name: string): Promise<string> =>
    (await send(page, path, { name })).location.id;
  const box = await create("/location-tree", "Box");
  await create("/location-tree", "Binder");
  await create("/decks", "Aggro");
  for (const [location, card, quantity] of [
    [unsorted.id, "Alpha Sprite|P-7", "3"],
    [box, "Synthetic Knight|002/100", "2"],
  ])
    await send(page, "/holdings/batch", {
      location_id: location,
      items: [{ edition_id: editions[card][0], quantity }],
    });
  await page.goto("about:blank");
  await page.goto(`${stack.entry}#riftbound:section=collection`);
  await expect(
    page.getByRole("heading", { level: 1, name: "All Owned" })
  ).toBeVisible();
}
const START = {
  Aggro: "deck 0",
  Binder: "storage_leaf 0",
  Box: "storage_leaf 2",
  Unsorted: "storage_leaf 3",
};

const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
const notifications = (page: Page) =>
  page.getByRole("region", { name: "Notifications" });
const panel = (page: Page) =>
  page.getByRole("dialog", { name: "Manage Locations", exact: true });

async function drop(page: Page, from: Locator, to: Locator) {
  await expect(from).toBeVisible();
  await expect(to).toBeVisible();
  const [a, b] = [(await from.boundingBox())!, (await to.boundingBox())!];
  await page.mouse.move(a.x + a.width / 2, a.y + a.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2, { steps: 12 });
  await page.mouse.up();
}
/** Drags a Location onto another in the panel and confirms it. */
async function nest(page: Page, from: string, to: string) {
  await drop(
    page,
    button(panel(page), `Move ${from}`),
    panel(page).getByRole("group", { name: to, exact: true })
  );
  await button(panel(page), "Move Here").click();
}

test("dropped copies are in their new Location, and Undo puts them back", async ({
  page,
}) => {
  await start(page);
  expect(await places(page)).toEqual(START);
  const sprites = page
    .getByRole("region", { name: "Collection results" })
    .getByRole("button", { name: /^Alpha Sprite, .*, Unsorted$/ });
  await sprites.first().click();
  await sprites.nth(1).click({ modifiers: ["ControlOrMeta"] });
  await drop(
    page,
    sprites.first(),
    page
      .getByRole("navigation", { name: "Locations", exact: true })
      .getByRole("link", { name: "Binder", exact: true })
  );
  await expect(notifications(page)).toContainText("Moved 2 copies to Binder");
  expect(await places(page)).toEqual({
    ...START,
    Binder: "storage_leaf 2",
    Unsorted: "storage_leaf 1",
  });
  await button(notifications(page), "Undo").click();
  await expect(notifications(page)).toContainText("Undone");
  expect(await places(page)).toEqual(START);
});

test("Locations and Decks nest by drag, cards keep a Location, and a refused move changes nothing", async ({
  page,
}) => {
  await start(page);
  await button(page, "Manage Locations").click();
  const status = panel(page).getByRole("status");
  await nest(page, "Binder", "Box");
  await expect(status).toHaveText("Moved Binder to Box.");
  const nested = {
    Aggro: "deck 0",
    Box: "Folder",
    "Box / Binder": "storage_leaf 0",
    "Box / Unsorted": "storage_leaf 2",
    Unsorted: "storage_leaf 3",
  };
  expect(await places(page)).toEqual(nested);

  await nest(page, "Aggro", "Box");
  await expect(status).toHaveText("Moved Aggro to Box.");
  const { Aggro: deck, ...rest } = nested;
  expect(await places(page)).toEqual({ ...rest, "Box / Aggro": deck });

  const before = await tree(page);
  await nest(page, "Unsorted", "Box");
  await expect(panel(page).getByRole("alert")).toHaveText(
    "The top-level Unsorted Location can only be renamed or moved once it is empty."
  );
  expect(await tree(page)).toEqual(before);
});
