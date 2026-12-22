// @vitest-environment jsdom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { GameId } from "../gameScope";
import { GameSwitch } from "./GameSwitch";

const assign = vi.fn();
let host: HTMLElement;
let root: ReturnType<typeof createRoot>;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  // jsdom lays nothing out, and a menu closes when its trigger is out of view.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(
    new DOMRect(10, 10, 40, 40)
  );
  vi.stubGlobal("visualViewport", {
    width: 800,
    height: 600,
    offsetLeft: 0,
    offsetTop: 0,
    addEventListener() {},
    removeEventListener() {},
  });
  vi.stubGlobal("location", { assign });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  assign.mockReset();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function open(game: GameId, look: "name" | "icon") {
  await act(async () => root.render(h(GameSwitch, { game, look })));
  const trigger = host.querySelector("button")!;
  await act(async () => trigger.click());
  const choices = [
    ...host.querySelectorAll<HTMLButtonElement>('[role="menuitemradio"]'),
  ];
  return { trigger, choices };
}

it.each([
  ["pokemon", "Pokémon", 1, "/riftbound"],
  ["riftbound", "Riftbound", 0, "/collection"],
] as const)(
  "on %s checks that game, opens the other one's page and stays put when the same game is chosen",
  async (game, name, other, path) => {
    const { trigger, choices } = await open(game, "name");
    expect(trigger.getAttribute("aria-label")).toBe(`Game: ${name}`);
    expect(trigger.textContent).toBe(name);
    expect(
      choices.map((c) => [c.textContent, c.getAttribute("aria-checked")])
    ).toEqual([
      ["Pokémon", String(game === "pokemon")],
      ["Riftbound", String(game === "riftbound")],
    ]);
    await act(async () => choices[1 - other].click());
    expect(assign).not.toHaveBeenCalled();
    const again = await open(game, "icon");
    expect(again.trigger.getAttribute("aria-label")).toBe(`Game: ${name}`);
    expect(again.trigger.textContent).toBe("");
    await act(async () => again.choices[other].click());
    expect(assign.mock.calls).toEqual([[path]]);
  }
);
