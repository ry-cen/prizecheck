import { expect, type Locator, type Page } from "@playwright/test";

/** Draws the app in the wide font CI's Linux uses, DejaVu Sans, or Verdana, which is as wide, where it isn't installed. */
export const useWideFont = (page: Page) =>
  page.addStyleTag({
    content: `:root { --font-sans: "DejaVu Sans", Verdana, sans-serif !important; }`,
  });

/** Nothing in the element, such as a dialog, reaches past its sides. */
export const expectNothingCutOff = async (box: Locator) =>
  expect(
    await box.evaluate((element) => {
      const { left, right } = element.getBoundingClientRect();
      return Array.from(element.querySelectorAll("*"))
        .filter((child) => {
          const box = child.getBoundingClientRect();
          return (
            box.width > 0 && (box.left < left - 0.5 || box.right > right + 0.5)
          );
        })
        .map((child) => `${child.tagName} ${child.textContent}`);
    })
  ).toEqual([]);
