import type { Locator } from "@playwright/test";

/**
 * The empty space between a dialog's bottom edge and the lowest thing drawn inside it. Only leaf elements count: a
 * flex wrapper or scroll area stretches to the frame's bottom on a fixed-height dialog, so measuring every descendant
 * reads about 1 px whether or not there is an empty band.
 */
export const bandBelow = (sheet: Locator) =>
  sheet.evaluate((node) => {
    const frame = node.getBoundingClientRect();
    let lowest = frame.top;
    for (const child of node.querySelectorAll("*")) {
      if (child.childElementCount > 0) continue;
      const box = child.getBoundingClientRect();
      if (box.height > 0 && box.width > 0 && box.bottom <= frame.bottom)
        lowest = Math.max(lowest, box.bottom);
    }
    return frame.bottom - lowest;
  });
