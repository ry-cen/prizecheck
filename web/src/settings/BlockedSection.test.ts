// @vitest-environment jsdom
// The Blocked list on a page mounted hidden before its first visit, as Pokémon's Settings is (#1099).
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { getBlocked } from "../social_generated";
import { BlockedSection } from "./BlockedSection";

vi.mock("../social_generated", async (original) => ({
  ...(await original<typeof import("../social_generated")>()),
  getBlocked: vi.fn(),
}));

type Answer = Awaited<ReturnType<typeof getBlocked>>;
const NOBODY: Answer = { blocked: [] };
const MISTY: Answer = {
  blocked: [
    { block_id: "b1", display_name: "Misty W", handle: null, trader_id: null },
  ],
};
let host: HTMLElement;
let root: Root;
/** Answers each read, in the order they were sent. */
let answers: ((answer: Answer) => void)[];

const show = (active: boolean) =>
  act(async () => root.render(createElement(BlockedSection, { active })));
const answer = (read: number, value: Answer) =>
  act(async () => answers[read](value));
const names = () =>
  [...host.querySelectorAll("li")].map(
    (row) => row.querySelector("span span")!.textContent
  );

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  answers = [];
  vi.mocked(getBlocked).mockImplementation(
    () => new Promise((resolve) => answers.push(resolve))
  );
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

it("lists a collector blocked after the hidden mount, the first time it is shown", async () => {
  await show(false);
  await answer(0, NOBODY);
  await show(true);
  expect(answers).toHaveLength(2);
  // Quietly: what it had stays up until the answer arrives.
  expect(host.textContent).toContain("You haven't blocked anyone.");
  expect(host.textContent).not.toContain("Loading");
  await answer(1, MISTY);
  expect(names()).toEqual(["Misty W"]);
});

it("ignores the hidden mount's answer when it arrives after the newer one", async () => {
  await show(false);
  await show(true);
  expect(answers).toHaveLength(2);
  await answer(1, MISTY);
  await answer(0, NOBODY);
  expect(names()).toEqual(["Misty W"]);
});

it("reads once when mounted already shown, and again on each return", async () => {
  await show(true);
  await answer(0, NOBODY);
  expect(answers).toHaveLength(1);
  await show(false);
  expect(answers).toHaveLength(1);
  await show(true);
  expect(answers).toHaveLength(2);
});
