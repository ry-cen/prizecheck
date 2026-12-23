// @vitest-environment jsdom
import { act, createElement, createRef } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { FormatResult } from "./formatResult";
import { FormatResultsDialog } from "./FormatResultsDialog";

type Props = Parameters<typeof FormatResultsDialog<FormatResult>>[0];
let root: Root;
let host: HTMLDivElement;
let props: Props;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Object.assign(HTMLDialogElement.prototype, {
    showModal(this: HTMLDialogElement) {
      this.open = true;
    },
    close(this: HTMLDialogElement) {
      this.open = false;
    },
  });
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
  props = {
    open: true,
    onClose: () => {},
    returnFocus: createRef<HTMLElement>(),
    label: "Standard",
    today: {
      status: "legal",
      issues: [],
      evaluated_on: "2026-12-22",
      notes: [],
    },
    disclaimer: "Advice",
    names: new Map(),
    readOn: () => new Promise(() => {}),
    readKey: "1",
  };
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (next: Partial<Props> = {}) => {
  props = { ...props, ...next };
  return act(async () =>
    root.render(createElement(FormatResultsDialog<FormatResult>, props))
  );
};
const button = (words: string) =>
  [...host.querySelectorAll("button")].find((b) => b.textContent === words);
const press = (words: string) => act(async () => button(words)!.click());

it("today's check failing under it: Retry reads it again and keeps focus in the dialog", async () => {
  const onRetry = vi.fn(() => void render({ todayState: "checking" }));
  await render({ todayState: "failed", onRetry });
  expect(host.textContent).toContain("The result couldn't be checked.");
  expect(host.textContent).not.toContain("No issues found.");
  button("Retry")!.focus();
  await press("Retry");
  expect(onRetry).toHaveBeenCalledOnce();
  expect(button("Retry")).toBeUndefined();
  expect(host.textContent).toContain("Checking…");
  expect(document.activeElement?.getAttribute("role")).toBe("status");
  await render({ todayState: "ready" });
  expect(document.activeElement?.textContent).toContain("No issues found.");
});

it("offers no Retry without a way to retry", async () => {
  await render({ readOn: () => Promise.reject(new Error("offline")) });
  const field = host.querySelector("input")!;
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(field, "2027-01-29");
    field.dispatchEvent(new Event("input", { bubbles: true }));
  });
  expect(host.textContent).toContain(
    "The result for Jan 29, 2027 couldn't be checked."
  );
  expect(button("Retry")).toBeUndefined();
});

it("keeps long lists of cards and reasons behind their own buttons", async () => {
  await render({
    today: {
      status: "unknown",
      evaluated_on: "2026-12-22",
      notes: [],
      issues: [
        {
          code: "count",
          reason: "We can't count it",
          kind: "deck",
          effect: "unknown",
          lines: ["a"],
          more: { label: "Show What", reasons: ["The Main Deck", "The Runes"] },
        },
        {
          code: "cards",
          reason: "We can't check 2 cards yet",
          kind: "card",
          effect: "unknown",
          // As the API sorts them; the dialog lists them in the Deck List's order.
          lines: ["b", "a"],
          more: { label: "Show 2 Cards" },
        },
      ],
    },
    names: new Map([
      ["a", "Ember Scout (FL 001 · Foil)"],
      ["b", "Quiet Resolve (FL 002 · Normal)"],
    ]),
  });
  for (const [label, items] of [
    ["Show What", ["The Main Deck", "The Runes"]],
    [
      "Show 2 Cards",
      ["Ember Scout (FL 001 · Foil)", "Quiet Resolve (FL 002 · Normal)"],
    ],
  ] as const) {
    const toggle = button(label)!;
    const list = document.getElementById(
      toggle.getAttribute("aria-controls")!
    )!;
    expect([...list.children].map((li) => li.textContent)).toEqual(items);
    expect([toggle.getAttribute("aria-expanded"), list.hidden]).toEqual([
      "false",
      true,
    ]);
    await press(label);
    expect([toggle.getAttribute("aria-expanded"), list.hidden]).toEqual([
      "true",
      false,
    ]);
    await press(label);
    expect(list.hidden).toBe(true);
  }
});
