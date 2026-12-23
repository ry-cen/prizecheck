// @vitest-environment jsdom
// Each game's Sign-Ins section names its own game to the gateway and comes back to its own Settings.
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it, vi } from "vitest";
import type { GameId } from "../gameScope";
import { SignInsSection } from "./SignInsSection";

afterEach(() => vi.unstubAllGlobals());

const GAMES: [GameId, string, string][] = [
  ["pokemon", "/auth/link/discord", "/sign-in?next=%2Fsettings"],
  [
    "riftbound",
    "/auth/link/discord?game=riftbound",
    "/sign-in?next=%2Friftbound%3Fsettings%3Dsign-ins",
  ],
];
it.each(GAMES)(
  "connects from %s and signs in again back to its Settings",
  async (game, connect, signInAgain) => {
    const assign = vi.fn();
    const search = "?provider=discord&error=recent_sign_in_required";
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal("location", {
      search,
      href: `http://localhost:3000/${search}`,
      assign,
    });
    vi.stubGlobal("fetch", async (path: string) =>
      Response.json(
        {
          "/auth/methods": { providers: [{ id: "discord", name: "Discord" }] },
          "/auth/sign-ins": { signIns: [] },
          "/auth/sign-out": {},
        }[path]
      )
    );
    const host = document.body.appendChild(document.createElement("div"));
    const root = createRoot(host);
    try {
      await act(async () =>
        root.render(
          createElement(SignInsSection, { game, email: null, active: true })
        )
      );
      expect(host.querySelector("a")?.getAttribute("href")).toBe(connect);
      const again = [...host.querySelectorAll("button")].find(
        (button) => button.textContent === "Sign In Again"
      );
      await act(async () => again!.click());
      expect(assign.mock.calls).toEqual([[signInAgain]]);
    } finally {
      await act(async () => root.unmount());
      host.remove();
    }
  }
);
