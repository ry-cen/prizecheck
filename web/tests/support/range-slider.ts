// A filter's two-handled slider (web/src/ui/RangeSlider.tsx, #883): two range inputs whose handles are as tall as the
// input and square. Only the handles take the pointer, so a drag starts on one.
import { expect, type Locator, type Page } from "@playwright/test";

export const handle = (
  scope: Page | Locator,
  end: "Lowest" | "Highest",
  name: string
) => scope.getByRole("slider", { name: `${end} ${name}`, exact: true });

/** Drags a handle from where it is to `value`, with a finger or a mouse, and checks it stopped there. */
export async function drag(slider: Locator, value: number, finger: boolean) {
  await slider.scrollIntoViewIfNeeded();
  const { from, to, y } = await slider.evaluate((element, target) => {
    const input = element as HTMLInputElement;
    const box = input.getBoundingClientRect();
    const at = (n: number) =>
      box.x +
      box.height / 2 +
      ((n - Number(input.min)) / (Number(input.max) - Number(input.min))) *
        (box.width - box.height);
    return {
      from: at(Number(input.value)),
      to: at(target),
      y: box.y + box.height / 2,
    };
  }, value);
  const page = slider.page();
  if (finger) {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: "touchStart" | "touchMove" | "touchEnd", x?: number) =>
      cdp.send("Input.dispatchTouchEvent", {
        type,
        touchPoints: x === undefined ? [] : [{ x, y }],
      });
    await touch("touchStart", from);
    for (const step of [0.1, 0.25, 0.5, 0.75, 1])
      await touch("touchMove", from + (to - from) * step);
    await touch("touchEnd");
    await cdp.detach();
  } else {
    await page.mouse.move(from, y);
    await page.mouse.down();
    await page.mouse.move(to, y, { steps: 6 });
    await page.mouse.up();
  }
  await expect(slider).toHaveValue(String(value));
}
