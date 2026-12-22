// @vitest-environment jsdom
import { act, createElement, useState } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { RangeSlider, type RangeValue } from "./RangeSlider";

const limits = { min: 0, max: 12 };
/** Every range the slider reported, in order. */
const reported: RangeValue[] = [];
let root: Root;
let host: HTMLDivElement;

function Held({ start }: { start: RangeValue }) {
  const [value, setValue] = useState(start);
  return createElement(RangeSlider, {
    label: "Energy Cost",
    limits,
    value,
    onChange: (next) => {
      reported.push(next);
      setValue(next);
    },
  });
}
const show = (start: RangeValue) =>
  act(() =>
    root.render(createElement(Held, { key: JSON.stringify(start), start }))
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(() => {
  act(() => root.unmount());
  host.remove();
  reported.length = 0;
  vi.unstubAllGlobals();
});

const handle = (name: string) =>
  host.querySelector<HTMLInputElement>(`input[aria-label="${name}"]`)!;
const low = () => handle("Lowest Energy Cost");
const high = () => handle("Highest Energy Cost");
/** Moves a handle as the platform does: the input holds the new value, then says so. */
const move = (input: HTMLInputElement, value: number) =>
  act(() => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )!.set!.call(input, String(value));
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

it("starts at the full range with two named range inputs over the whole scale", () => {
  show({ min: null, max: null });
  for (const input of [low(), high()])
    expect([input.type, input.min, input.max, input.step]).toEqual([
      "range",
      "0",
      "12",
      "1",
    ]);
  expect([low().value, high().value]).toEqual(["0", "12"]);
  expect(host.textContent).toBe("0–12");
});

it("reports the end that moved, and an end back at its limit as open", () => {
  show({ min: null, max: null });
  move(low(), 2);
  move(high(), 5);
  expect(host.textContent).toBe("2–5");
  move(low(), 0);
  move(high(), 12);
  expect(reported).toEqual([
    { min: 2, max: null },
    { min: 2, max: 5 },
    { min: null, max: 5 },
    { min: null, max: null },
  ]);
});

it("stops each handle at the other, which stays where it is", () => {
  show({ min: 3, max: 6 });
  move(low(), 9);
  expect([low().value, high().value]).toEqual(["6", "6"]);
  expect(host.textContent).toBe("6");
  move(low(), 10);
  expect([low().value, high().value]).toEqual(["6", "6"]);
  move(low(), 3);
  move(high(), 1);
  expect([low().value, high().value]).toEqual(["3", "3"]);
  expect(reported).toEqual([
    { min: 6, max: 6 },
    { min: 3, max: 6 },
    { min: 3, max: 3 },
  ]);
});

it("lets both handles meet at either end, with the other end still open", () => {
  show({ min: null, max: null });
  move(high(), 0);
  expect(reported.at(-1)).toEqual({ min: null, max: 0 });
  move(high(), 12);
  move(low(), 12);
  expect(reported.at(-1)).toEqual({ min: 12, max: null });
  expect([low().value, high().value]).toEqual(["12", "12"]);
});

it("shows one cost as text, with nothing to slide", () => {
  act(() =>
    root.render(
      createElement(RangeSlider, {
        label: "Power Cost",
        limits: { min: 1, max: 1 },
        value: { min: null, max: null },
        onChange: () => {},
      })
    )
  );
  expect(host.querySelector("input")).toBeNull();
  expect(host.textContent).toBe("1");
});
