import { useEffect, type RefObject } from "react";
import { StaleBanner } from "../../workspace/StaleBanner";
import {
  useStaleCollection,
  type ReadRevision,
} from "../../workspace/useStaleCollection";
import {
  EMPTY_SELECTION,
  type SelectableHolding,
  type Selection,
} from "../../workspace/selectionModel";

const NO_TILES: ReadonlyMap<string, SelectableHolding> = new Map();
const nothing = () => {};

/** The Collection or Decks banner that says the collector's copies changed in another tab, window or device, with
 * Reload, as Pokémon's Collection shows it. `shown` is the owner revision the view's data was read at, null while it
 * reads, so the view's own reads never show the banner; `tree`, when the view shows the Location tree, is the
 * revision the tree was read at, and the older of the two counts. Reload reads the view again; on the Collection it also clears the selection, and says so when selected copies
 * had changed. The game-keyed composition above it serves one game and one collector. */
export function StaleNotice({
  owner,
  readRevision,
  shown,
  tree = shown,
  viewKey,
  onReload,
  heading,
  active = true,
  busy = false,
  selection,
  onLatest,
}: {
  owner: string;
  readRevision: ReadRevision;
  shown: number | null;
  /** The Location tree's owner revision, null while it reads. The tree is read apart from the rest of the view. */
  tree?: number | null;
  /** The view's query: a note waiting for a reload is dropped when it changes. */
  viewKey: string;
  onReload: () => void;
  /** Takes focus when Reload or the note's Dismiss goes away with the banner. */
  heading: RefObject<HTMLElement | null>;
  active?: boolean;
  busy?: boolean;
  selection?: {
    byKey: ReadonlyMap<string, SelectableHolding>;
    selected: Selection;
    clear: () => void;
  };
  /** Told the newest owner revision seen, wherever the change was made. */
  onLatest?: (ownerRevision: number) => void;
}) {
  const staleness = useStaleCollection({
    userId: owner,
    game: "riftbound",
    readRevision,
    galleryRevision: shown,
    galleryStatus: shown === null ? "loading" : "ready",
    byKey: selection?.byKey ?? NO_TILES,
    galleryKey: viewKey,
    reloadGallery: onReload,
    treeRevision: tree,
    treeReady: tree !== null,
    reloadTree: nothing,
    selected: selection?.selected ?? EMPTY_SELECTION,
    clearSelection: selection?.clear ?? nothing,
    busy,
    active,
  });
  const { latest } = staleness;
  useEffect(() => {
    if (latest !== null) onLatest?.(latest);
  }, [latest, onLatest]);
  return (
    <StaleBanner
      active={active}
      stale={staleness.stale}
      note={staleness.note}
      busy={busy}
      onReload={() => {
        if (busy) return;
        staleness.reload();
        heading.current?.focus({ preventScroll: true });
      }}
      onDismissNote={() => {
        staleness.dismissNote();
        heading.current?.focus({ preventScroll: true });
      }}
    />
  );
}
