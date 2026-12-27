// @vitest-environment jsdom
import { act, createElement as h, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { expect, test, vi } from "vitest";
import type { TreeNode } from "../location_generated";
import { useStorageLeaves } from "./useStorageLeaves";

const leaf = {
  id: "box",
  name: "Box",
  kind: "storage_leaf",
  parent_id: null,
  version: 1,
  depth: 1,
} as TreeNode;

test.each([
  ["a failure", () => Promise.reject(new Error("offline")), "loading"],
  ["an empty answer", () => Promise.resolve([]), "loading"],
  ["an answer", () => Promise.resolve([leaf]), "ready"],
] as const)(
  "opened again after %s, no frame shows it as the new read's answer unless it had Locations",
  async (_, first, expected) => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    const read = vi
      .fn<() => Promise<TreeNode[]>>()
      .mockImplementationOnce(first)
      .mockResolvedValue([leaf]);
    const seen: string[] = [];
    function Probe({ open }: { open: boolean }) {
      const places = useStorageLeaves(read, open);
      useLayoutEffect(() => {
        if (open) seen.push(places.state);
      });
      return null;
    }
    const root = createRoot(document.createElement("div"));
    const show = (open: boolean) =>
      act(async () => root.render(h(Probe, { open })));
    await show(true);
    await show(false);
    seen.length = 0;
    await show(true);
    expect(seen[0]).toBe(expected);
    expect(seen.at(-1)).toBe("ready");
    await act(async () => root.unmount());
    vi.unstubAllGlobals();
  }
);
