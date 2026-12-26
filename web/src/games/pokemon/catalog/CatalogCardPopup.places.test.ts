// @vitest-environment jsdom
import { act, createElement as h, type ReactNode } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { ToastProvider } from "../../../ui/Toast";
import type { TreeNode, TreeResponse } from "../../../location_generated";
import { getLocationTree } from "../location_generated";
import { CatalogCardPopup } from "./CatalogCardPopup";

vi.mock("../location_generated", () => ({ getLocationTree: vi.fn() }));
vi.mock("../../../ui/CardPopup", () => ({
  CardPopup: ({ children, open }: { children: ReactNode; open: boolean }) =>
    h("div", { role: "dialog", hidden: !open }, children),
  CardArt: () => null,
}));
vi.mock("../EditionPrice", () => ({ EditionPrice: () => null }));
vi.mock("./useCardDetails", () => ({
  useCardDetails: () => ({
    reload: vi.fn(),
    details: {
      state: "ready",
      browse: "ok",
      rows: [],
      printing: {
        id: "p",
        name: "Switch",
        identity_name: "Switch",
        source: "tcgdex",
        editions: [],
      },
      editions: [
        { id: "e", active: true, descriptor: { finish: "normal" }, owned: 0 },
      ],
    },
  }),
  useCopiesWhere: () => ({ state: "ready", holdings: [] }),
}));
vi.mock("../social/FriendsWhoHaveThis", () => ({
  FriendsWhoHaveThis: () => null,
}));
vi.mock("../trades/AskToTrade", () => ({ AskToTrade: () => null }));

// What the Add row says about the collector's Locations while they load, when there are none and when they fail.
const unsorted = {
  id: "u",
  parent_id: null,
  name: "Unsorted",
  kind: "storage_leaf",
} as TreeNode;
const answer = (...locations: TreeNode[]) => ({ locations }) as TreeResponse;
const read = vi.mocked(getLocationTree);
let host: HTMLDivElement;
let root: ReturnType<typeof createRoot>;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.createElement("div");
  document.body.append(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  read.mockReset();
  vi.unstubAllGlobals();
});

const show = (open = true) =>
  act(async () =>
    root.render(
      h(
        ToastProvider,
        null,
        h(CatalogCardPopup, {
          request: open
            ? { printingId: "p", editionId: "e", row: null, report: null }
            : null,
          onClose: vi.fn(),
          position: null,
          canPrevious: false,
          canNext: false,
          onPrevious: vi.fn(),
          onNext: vi.fn(),
          pendingFor: () => ({ current: null }),
          location: null,
          onLocation: vi.fn(),
          alsoOffer: null,
          onAdded: async () => null,
        })
      )
    )
  );
const row = () =>
  document.querySelector<HTMLElement>('[aria-label="Add to Collection"]')!;
const picker = () => row().querySelector("select");
const buttons = () =>
  [...row().querySelectorAll("button")].map((button) => button.textContent);
/** Holds the next read until the returned function answers it. */
function hold() {
  let settle!: (tree: TreeResponse) => void;
  read.mockReturnValueOnce(new Promise((resolve) => (settle = resolve)));
  return (tree: TreeResponse) => act(async () => settle(tree));
}

test("the Add row says Locations are loading, then that there are no Storage Leaves, with nothing to press", async () => {
  const settle = hold();
  await show();
  expect(picker()!.textContent).toBe("Loading Locations…");
  await settle(answer());
  expect(row().textContent).toBe("LocationNo Storage Leaves yet");
  expect(picker()).toBeNull();
  expect(buttons()).toEqual([]);
});

test("a failed read offers Retry, which says Locations are loading and then offers them", async () => {
  read.mockRejectedValueOnce(new Error("down"));
  await show();
  expect(row().textContent).toBe("LocationLocations unavailableRetry");
  const settle = hold();
  const retry = row().querySelector("button")!;
  retry.focus();
  await act(async () => retry.click());
  expect(picker()!.textContent).toBe("Loading Locations…");
  expect(document.activeElement).toBe(row());
  await settle(answer(unsorted));
  expect(picker()!.value).toBe("u");
  expect(buttons()).toContain("Add 1");
});

test("opened again after there were none, it reads again and offers a Location made meanwhile", async () => {
  read.mockResolvedValueOnce(answer());
  await show();
  expect(row().textContent).toContain("No Storage Leaves yet");
  await show(false);
  const settle = hold();
  await show();
  expect(picker()!.textContent).toBe("Loading Locations…");
  await settle(answer(unsorted));
  expect(picker()!.value).toBe("u");
});

test("opened again after there were some, they stay offered while they are read again", async () => {
  read.mockResolvedValueOnce(answer(unsorted));
  await show();
  await show(false);
  const settle = hold();
  await show();
  expect(picker()!.value).toBe("u");
  expect(picker()!.disabled).toBe(false);
  await settle(answer(unsorted, { ...unsorted, id: "b", name: "Binder" }));
  expect(picker()!.options).toHaveLength(2);
});
