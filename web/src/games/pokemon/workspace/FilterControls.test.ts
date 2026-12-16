import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { NO_FILTERS } from "./collectionModel";
import { FilterControls, foldedFilters } from "./FilterControls";

it("names a remembered set that isn't listed Selected Set, never by its id", () => {
  const filters = { ...NO_FILTERS, set: "set-gone" };
  const drawer = renderToStaticMarkup(
    createElement(FilterControls, { filters, sets: [], onChange: () => {} })
  );
  expect(drawer).toContain(">Selected Set</option>");
  expect(drawer).not.toContain(">set-gone<");
  const [set] = foldedFilters(filters, [], () => {});
  expect(set && "options" in set && set.options.at(-1)).toEqual({
    value: "set-gone",
    label: "Selected Set",
  });
});
