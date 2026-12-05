import { describe, expect, it } from "vitest";
import type { TreeNode } from "../location_generated";
import {
  branchOf,
  indexLocations,
  inTreeOrder,
  isFolder,
} from "./locationTree";

const node = (
  id: string,
  name: string,
  parent_id: string | null = null,
  kind = "storage_leaf"
): TreeNode => ({ id, name, parent_id, kind, version: 1, depth: 1 });

// Shelf
//   Binder 10
//   Binder 2
//     Sleeve
//   binder 2 (same name, ignoring case; the id breaks the tie)
// Deck
// Unsorted
const tree = [
  node("unsorted", "Unsorted"),
  node("b10", "Binder 10", "shelf"),
  node("deck", "Deck", null, "deck"),
  node("shelf", "Shelf", null, "organization"),
  node("sleeve", "Sleeve", "b2"),
  node("b2", "Binder 2", "shelf", "organization"),
  node("b2-lower", "binder 2", "shelf"),
];
const ids = (nodes: TreeNode[]) => nodes.map((n) => n.id);

describe("inTreeOrder", () => {
  it("lists every Location depth first, siblings in natural A–Z order", () => {
    const index = indexLocations(tree);
    expect(ids(inTreeOrder(index))).toEqual([
      "deck",
      "shelf",
      "b2",
      "sleeve",
      "b2-lower",
      "b10",
      "unsorted",
    ]);
    expect(inTreeOrder(index).map((n) => index.path(n.id))).toEqual([
      "Deck",
      "Shelf",
      "Shelf / Binder 2",
      "Shelf / Binder 2 / Sleeve",
      "Shelf / binder 2",
      "Shelf / Binder 10",
      "Unsorted",
    ]);
  });

  it("walks into only the Locations `into` allows, and starts below `from`", () => {
    const index = indexLocations(tree);
    expect(ids(inTreeOrder(index, { into: (n) => n.id !== "b2" }))).toEqual([
      "deck",
      "shelf",
      "b2",
      "b2-lower",
      "b10",
      "unsorted",
    ]);
    expect(ids(inTreeOrder(index, { from: "shelf" }))).toEqual([
      "b2",
      "sleeve",
      "b2-lower",
      "b10",
    ]);
    expect(ids(inTreeOrder(index, { from: "sleeve" }))).toEqual([]);
    expect(ids(inTreeOrder(index, { from: "missing" }))).toEqual([]);
    // A workflow keeps its own rule by filtering: the leaves a Move can target.
    expect(
      ids(inTreeOrder(index, { into: isFolder }).filter((n) => !isFolder(n)))
    ).toEqual(["deck", "sleeve", "b2-lower", "b10", "unsorted"]);
  });

  it("lists nothing for an empty tree", () => {
    const index = indexLocations([]);
    expect(inTreeOrder(index)).toEqual([]);
    expect(index.path("missing")).toBe("Unknown location");
  });

  it("follows a tree twelve levels deep, each Location before the ones inside it", () => {
    const chain = Array.from({ length: 12 }, (_, i) =>
      node(`l${i}`, `Level ${i + 1}`, i ? `l${i - 1}` : null, "organization")
    );
    const index = indexLocations([...chain].reverse());
    expect(ids(inTreeOrder(index))).toEqual(chain.map((n) => n.id));
    expect(index.path("l11")).toBe(chain.map((n) => n.name).join(" / "));
  });

  it("puts a Location whose parent is missing at the top level and lists a loop once", () => {
    const index = indexLocations([
      node("orphan", "Orphan", "gone"),
      node("x", "X", "y"),
      node("y", "Y", "x"),
    ]);
    expect(ids(inTreeOrder(index))).toEqual(["orphan"]);
    expect(ids(inTreeOrder(index, { from: "x" }))).toEqual(["y"]);
    expect(index.path("x")).toBe("Y / X");
  });
});

describe("branchOf", () => {
  it("is the Location and everything inside it", () => {
    const index = indexLocations(tree);
    expect(branchOf(index, "shelf")).toEqual(
      new Set(["shelf", "b2", "sleeve", "b2-lower", "b10"])
    );
    expect(branchOf(index, "sleeve")).toEqual(new Set(["sleeve"]));
    expect(branchOf(index, "missing")).toEqual(new Set(["missing"]));
  });

  it("stops where Locations loop", () => {
    const index = indexLocations([node("x", "X", "y"), node("y", "Y", "x")]);
    expect(branchOf(index, "x")).toEqual(new Set(["x", "y"]));
  });
});
