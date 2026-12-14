import type { Page } from "@playwright/test";

/** A folded Settings section's title row. */
export const sectionToggle = (page: Page, title: string) =>
  page
    .getByRole("heading", { level: 2, name: title, exact: true })
    .getByRole("button");

/** Opens a folded Settings section, leaving an open one open. */
export async function openSettingsSection(page: Page, title: string) {
  const toggle = sectionToggle(page, title);
  if ((await toggle.getAttribute("aria-expanded")) !== "true")
    await toggle.click();
}
