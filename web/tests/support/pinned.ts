import type { Locator } from "@playwright/test";

/**
 * How far the pinned box holding `inside` sits below the top of the box that scrolls it (the builder's Library
 * column, a dialog's body). Anything above 0 is a strip where scrolled tiles show over the pinned controls (#890).
 */
export const gapAbovePinned = (inside: Locator) =>
  inside.evaluate((element) => {
    let pinned: Element = element;
    while (getComputedStyle(pinned).position !== "sticky")
      pinned = pinned.parentElement!;
    let scroller = pinned.parentElement!;
    while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY))
      scroller = scroller.parentElement!;
    return (
      pinned.getBoundingClientRect().top -
      (scroller.getBoundingClientRect().top + scroller.clientTop)
    );
  });
