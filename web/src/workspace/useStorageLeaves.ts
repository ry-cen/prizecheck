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

/** The collector's Storage Leaves from one game's Location tree, read by `read` each time `open` turns on, so a
 * Location made meanwhile is offered. `read` must keep its identity for the hook's life. */
export function useStorageLeaves(
  read: () => Promise<TreeNode[]>,
  open: boolean
): Places {
  const [nodes, setNodes] = useState<TreeNode[] | null>(null);
  const [state, setState] = useState<Places["state"]>("loading");
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    read()
      .then((tree) => {
        if (!live) return;
        setNodes(tree);
        setState("ready");
      })
      .catch(() => {
        if (live) setState("failed");
      });
    return () => {
      live = false;
    };
  }, [read, open, generation]);
  const index = useMemo(() => indexLocations(nodes ?? []), [nodes]);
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
