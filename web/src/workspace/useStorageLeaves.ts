import { useCallback, useEffect, useMemo, useState } from "react";
import type { TreeNode } from "../location_generated";
import { indexLocations, inTreeOrder, isFolder } from "./locationTree";

export type Place = { id: string; label: string };

export type Places = {
  state: "loading" | "ready" | "failed";
  /** Storage Leaves in tree order, each named by its full path ("Shelf / Binder 2"). */
  leaves: Place[];
  /** A Location's full path, or null when the tree doesn't know it. */
  path: (id: string) => string | null;
  reload: () => void;
};

type Tree = { state: Places["state"]; nodes: TreeNode[] };
/** Leaves already read stay offered while they are read again. A failure or an empty answer is not kept that way. */
const reading = (last: Tree): Tree =>
  last.state === "ready" &&
  last.nodes.some((node) => node.kind === "storage_leaf")
    ? last
    : { ...last, state: "loading" };

/** The collector's Storage Leaves from one game's Location tree, read by `read` each time `open` turns on, so a
 * Location made meanwhile is offered. `read` must keep its identity for the hook's life. */
export function useStorageLeaves(
  read: () => Promise<TreeNode[]>,
  open: boolean
): Places {
  const [{ state, nodes }, setTree] = useState<Tree>({
    state: "loading",
    nodes: [],
  });
  const [generation, setGeneration] = useState(0);
  // Set while rendering, so no frame passes the last failure off as the answer to the read about to start.
  const [wasOpen, setWasOpen] = useState(open);
  if (open !== wasOpen) {
    setWasOpen(open);
    if (open) setTree(reading);
  }
  useEffect(() => {
    if (!open) return;
    let live = true;
    setTree(reading);
    read()
      .then((tree) => {
        if (live) setTree({ state: "ready", nodes: tree });
      })
      .catch(() => {
        if (live) setTree((last) => ({ ...last, state: "failed" }));
      });
    return () => {
      live = false;
    };
  }, [read, open, generation]);
  const index = useMemo(() => indexLocations(nodes), [nodes]);
  const leaves = useMemo(
    () =>
      inTreeOrder(index, { into: isFolder })
        .filter((node) => node.kind === "storage_leaf")
        .map((node) => ({ id: node.id, label: index.path(node.id) })),
    [index]
  );
  const path = useCallback(
    (id: string) => (index.byId.has(id) ? index.path(id) : null),
    [index]
  );
  const reload = useCallback(() => setGeneration((value) => value + 1), []);
  return { state, leaves, path, reload };
}
