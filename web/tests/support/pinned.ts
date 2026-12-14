import { expect, type Locator } from "@playwright/test";

/**
 * Where the pinned box holding `inside` sits against the top edge of what it scrolls under: the box that scrolls it
 * (the builder's Library column, a dialog's body), or `under` (the app header) when the page scrolls. `gap` is how far
 * below that edge it sits; `painted` is whether it is what shows one pixel below the edge.
 */
const measurePinned = async (inside: Locator, under?: Locator) => {
  const header = under && (await under.boundingBox())!;
  return inside.evaluate(
    (element, headerBottom) => {
      let pinned: Element = element;
      while (getComputedStyle(pinned).position !== "sticky")
        pinned = pinned.parentElement!;
      let edge = headerBottom;
      if (edge === null) {
        let scroller = pinned.parentElement!;
        while (!/auto|scroll/.test(getComputedStyle(scroller).overflowY))
          scroller = scroller.parentElement!;
        edge = scroller.getBoundingClientRect().top + scroller.clientTop;
      }
      const box = pinned.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, edge + 1);
      return { gap: box.top - edge, painted: !!hit && pinned.contains(hit) };
    },
    header ? header.y + header.height : null
  );
};

export const gapAbovePinned = async (inside: Locator) =>
  (await measurePinned(inside)).gap;

/** Anything above the pinned box is a strip where scrolled tiles show over the pinned controls (#890). */
export const expectFlushPinned = async (inside: Locator, under?: Locator) => {
  const { gap, painted } = await measurePinned(inside, under);
  expect(gap).toBeLessThanOrEqual(0.5);
  expect(painted).toBe(true);
};
