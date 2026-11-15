import type { Route } from "@playwright/test";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { test, expect } from "./support/collectors";
import { createDeck, ORIGIN, setLine } from "./support/loans";

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 812 },
]) {
  for (const outcome of ["delayed", "failed"] as const) {
    test(`Buy missing waits for the current count (${outcome}, ${viewport.width}px)`, async ({
      collectors,
    }) => {
      const output = execFileSync(
        ".venv/bin/python",
        [
          "-c",
          `
from test_prices import ui_world, ui_apply
edition = ui_world(0)["normal"]
ui_apply([{"op": "quote", "edition": edition, "amount": "0.25"}])
print("EDITION" + edition)
`,
        ],
        { env: { ...process.env, PYTHONPATH: "api:api/tests" } }
      ).toString();
      const edition = output.slice(output.lastIndexOf("EDITION") + 7).trim();
      const owner = await collectors.signIn({ contextOptions: { viewport } });
      const page = owner.page;
      const deck = await createDeck(page, `Count ${randomUUID()}`);
      await setLine(page, deck, edition, 60);
      const url = `${ORIGIN}/api/decks/${deck}`;
      await page.goto(`${ORIGIN}/decks/${deck}`);
      const summary = page.getByRole("group", {
        name: "Where this Deck's cards are",
      });
      await expect(summary).toContainText("Not owned60");
      await expect(page.getByText(/ to complete/)).toContainText(
        "60/60 priced"
      );
      const buy = page.getByRole("button", {
        name: "Buy missing",
        exact: true,
      });
      await buy.click();
      const dialog = page.getByRole("dialog", { name: "Export", exact: true });
      await expect(
        dialog.getByRole("radio", {
          name: "Cards you don't own (60)",
          exact: true,
        })
      ).toBeChecked();
      await dialog.getByRole("button", { name: "Close export" }).click();
      await page.getByRole("radio", { name: "List", exact: true }).click();
      let release!: () => void;
      let arrived!: () => void;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      const requested = new Promise<void>((resolve) => {
        arrived = resolve;
      });
      const holdRead = async (route: Route) => {
        if (route.request().method() !== "GET") return route.fallback();
        arrived();
        await gate;
        if (outcome === "failed")
          await route.fulfill({
            status: 503,
            contentType: "application/json",
            body: "{}",
          });
        else await route.continue();
      };
      await page.route(url, holdRead);
      try {
        await page.getByRole("button", { name: /^Remove one / }).click();
        await requested;
        await expect(summary).toContainText("Not owned59");
        // If buying is offered, it must never advertise the previous count as current.
        if (await buy.isEnabled()) {
          await buy.click();
          await expect
            .soft(dialog)
            .not.toContainText("Cards you don't own (60)");
          await dialog.getByRole("button", { name: "Close export" }).click();
        }
        await expect(buy).toBeDisabled();
        await expect(buy).toHaveAccessibleDescription(
          "Wait for this Deck's missing count before buying cards."
        );
        // Export remains usable, but cannot offer a stale not-owned count or prepare that export.
        await page.getByRole("button", { name: "Export", exact: true }).click();
        await dialog
          .getByRole("radio", { name: "TCGplayer Mass Entry", exact: true })
          .click();
        await expect(
          dialog.getByRole("radio", {
            name: "Cards you don't own",
            exact: true,
          })
        ).toBeDisabled();
        await expect(dialog).not.toContainText("Cards you don't own (60)");
      } finally {
        release();
      }
      if (outcome === "failed") {
        await expect(
          page
            .getByRole("status")
            .filter({ hasText: "This Deck couldn't be loaded" })
        ).toBeVisible();
        await expect(buy).toBeDisabled();
        await expect(dialog).not.toContainText("Cards you don't own (60)");
      } else {
        await expect(
          dialog.getByRole("radio", {
            name: "Cards you don't own (59)",
            exact: true,
          })
        ).toBeChecked();
        await dialog.getByRole("button", { name: "Close export" }).click();
        await expect(buy).toBeEnabled();
        await expect(page.getByText(/ to complete/)).toContainText(
          "59/59 priced"
        );
        await buy.click();
        await expect(
          dialog.getByRole("radio", {
            name: "Cards you don't own (59)",
            exact: true,
          })
        ).toBeChecked();
      }
    });
  }
}
