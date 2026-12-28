import { expect, type Page } from "@playwright/test";

/**
 * Waits for a closed dialog's history entry to come down. A dialog that owns an entry (ui/historyLayers.ts) hides at
 * once and then goes Back; a goto or reload sent before that Back lands is cancelled by it (net::ERR_ABORTED). A Back sent
 * before then lands with it, on the same page. Pokémon keeps the entry in `prizecheckLayers`, Riftbound in `layer`.
 */
export async function layerEntryGone(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          history.state?.prizecheckLayers?.length ??
          Number(!!history.state?.layer)
      )
    )
    .toBe(0);
}

/** Waits for an open dialog's history entry, so Back closes the dialog and stays on the page. */
export async function layerEntryHeld(page: Page) {
  await expect
    .poll(() =>
      page.evaluate(() => history.state?.prizecheckLayers?.length ?? 0)
    )
    .toBe(1);
}
