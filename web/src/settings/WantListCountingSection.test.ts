// @vitest-environment jsdom
// The Settings pages' Decks section against a game's settings port: what each choice sends, and what the collector sees
// when a change is refused as stale or doesn't get through. The error is neither game's own class.
import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type {
  AccountSettings,
  SetWantListCounting,
} from "../settings_generated";
import { WantListCountingSection } from "./WantListCountingSection";

class PortError extends Error {
  constructor(readonly status: number) {
    super("refused");
  }
}

const EVERY_DECK = "Every Deck Built at Once";
const ONE_DECK = "One Deck at a Time";
let root: Root;
let host: HTMLElement;
/** The account, as the server holds it. */
let account: AccountSettings;
let sent: SetWantListCounting[];
/** What the server answers the next change with instead of making it. */
let failure: Error | null;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  account = { want_list_counting: "all_at_once", revision: 1 };
  sent = [];
  failure = null;
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  const settings = {
    read: async () => account,
    change: async (command: SetWantListCounting) => {
      sent.push(command);
      if (failure) {
        const cause = failure;
        failure = null;
        throw cause;
      }
      if (command.revision !== account.revision) throw new PortError(409);
      account = {
        want_list_counting: command.want_list_counting,
        revision: account.revision + 1,
      };
      return account;
    },
  };
  await act(async () =>
    root.render(createElement(WantListCountingSection, { settings }))
  );
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const option = (name: string) =>
  [...host.querySelectorAll("label")]
    .find((label) => label.textContent === name)!
    .querySelector("input")!;
const choose = (name: string) => act(async () => option(name).click());
const chosen = () =>
  [EVERY_DECK, ONE_DECK].filter((name) => option(name).checked);
const text = (role: string) =>
  host.querySelector(`[role="${role}"]`)?.textContent ?? null;

it("saves each choice at the revision it read", async () => {
  expect(chosen()).toEqual([EVERY_DECK]);
  await choose(ONE_DECK);
  expect(chosen()).toEqual([ONE_DECK]);
  expect(text("status")).toBe(`Want List counting set to ${ONE_DECK}.`);
  await choose(EVERY_DECK);
  expect(text("status")).toBe(`Want List counting set to ${EVERY_DECK}.`);
  expect(sent.map((c) => [c.want_list_counting, c.revision])).toEqual([
    ["one_at_a_time", 1],
    ["all_at_once", 2],
  ]);
  expect(account).toEqual({ want_list_counting: "all_at_once", revision: 3 });
});

it("reads the settings again when they changed somewhere else, and saves the next try", async () => {
  account = { want_list_counting: "all_at_once", revision: 3 };
  await choose(ONE_DECK);
  expect(text("alert")).toBe(
    "Your settings changed somewhere else, so this change wasn't saved. They're up to date now: try again."
  );
  expect(chosen()).toEqual([EVERY_DECK]);
  await choose(ONE_DECK);
  expect(text("alert")).toBeNull();
  expect(account).toEqual({ want_list_counting: "one_at_a_time", revision: 4 });
});

it("shows the saved choice after a change that didn't get through, and retries it with the same key", async () => {
  failure = new PortError(503);
  await choose(ONE_DECK);
  expect(text("alert")).toBe(
    "The setting couldn't be saved. Check your connection and try again."
  );
  expect(chosen()).toEqual([EVERY_DECK]);
  await choose(ONE_DECK);
  expect(chosen()).toEqual([ONE_DECK]);
  expect(sent[1]).toEqual(sent[0]);
});
