// @vitest-environment jsdom
import { act, createElement, type ReactNode } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EditionPrice, RiftboundPrices } from "./EditionPrice";
import { fixturePrices } from "./local/priceFixtures";

let host: HTMLDivElement;
let root: Root;
const fetched = vi.fn();
beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", fetched.mockReset());
  host = document.createElement("div");
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  vi.unstubAllGlobals();
  vi.useRealTimers();
});
async function show(page: ReactNode) {
  await act(async () => root.render(page));
  await act(async () => void (await vi.advanceTimersByTimeAsync(500)));
}
const slots = (...ids: string[]) =>
  ids.map((id) => createElement(EditionPrice, { key: id, editionId: id }));

it("shows the prices Riftbound's API answers with", async () => {
  fetched.mockResolvedValue(
    Response.json({
      prices: [
        { edition_id: "priced", status: "quote", display_amount: "$60.50" },
        { edition_id: "metal", status: "unavailable", reason: "no_price" },
      ],
    })
  );
  await show(slots("priced", "metal"));
  expect([...host.children].map((slot) => slot.textContent)).toEqual([
    "$60.50",
    "Price unavailable",
  ]);
  expect(fetched).toHaveBeenCalledOnce();
  expect(fetched.mock.calls[0][0]).toBe("/api/riftbound/prices/editions");
  expect(JSON.parse(fetched.mock.calls[0][1].body)).toEqual({
    edition_ids: ["priced", "metal"],
  });
});

it("shows a page's own prices instead, and asks the API for none", async () => {
  await show(
    createElement(
      RiftboundPrices,
      { value: fixturePrices("normal") },
      slots("1", "3")
    )
  );
  expect([...host.children].map((slot) => slot.textContent)).toEqual([
    "$0.25",
    "Price unavailable",
  ]);
  expect(fetched).not.toHaveBeenCalled();
});
