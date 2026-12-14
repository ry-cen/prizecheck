import { test, expect } from "@playwright/test";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { signInAsOwner } from "./support/sign-in";
import { createDeck, ORIGIN } from "./support/loans";
import { showAsLegal } from "./support/publish-gate";
import { openSettingsSection } from "./support/settings";

for (const viewport of [
  { width: 1280, height: 800 },
  { width: 375, height: 812 },
]) {
  test(`Handle validation and Publish title focus at ${viewport.width}`, async ({
    page,
  }) => {
    await page.setViewportSize(viewport);
    await signInAsOwner(page, "/settings");
    await openSettingsSection(page, "Privacy");
    const handle = page.getByRole("textbox", { name: "Handle", exact: true });
    await handle.fill("a!");
    await page
      .getByRole("button", { name: "Save Handle", exact: true })
      .click();
    await expect(handle).toHaveAttribute("aria-invalid", "true");
    await expect(handle).toBeFocused();
    await expect(handle).toHaveAccessibleDescription(
      /Use 3 to 20 letters, digits and underscores\./
    );
    expect(
      (
        await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze()
      ).violations
    ).toEqual([]);
    await handle.fill("valid_handle");
    await expect(handle).not.toHaveAttribute("aria-invalid", "true");
    const deck = await createDeck(page, `Title focus ${randomUUID()}`);
    // Match publications.spec.ts: the page requires a legal Target Format result.
    // This journey only opens the dialog; it sends no publish command to the server.
    await showAsLegal(page, deck);
    await page.goto(`${ORIGIN}/decks/${deck}`);
    await page.getByRole("button", { name: "More Deck actions" }).click();
    const publish = page.getByRole("menuitem", { name: "Publish…" });
    await expect(publish).not.toHaveAttribute("aria-disabled");
    await publish.click();
    const dialog = page.getByRole("dialog", { name: "Publish", exact: true });
    await expect(dialog).toBeVisible();
    const title = dialog.getByRole("textbox", {
      name: "Public Title",
      exact: true,
    });
    await expect(title).toBeFocused();
    await expect(title).toHaveValue("");
    await expect(title).toHaveAccessibleDescription(
      /The name shown on the Published Deck\. You need one to publish\./
    );
    await expect(
      dialog.getByRole("button", { name: "Publish Unlisted Snapshot" })
    ).toBeDisabled();
    expect(
      (
        await new AxeBuilder({ page })
          .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
          .analyze()
      ).violations
    ).toEqual([]);
  });
}
