import { Ellipsis, Plus } from "lucide-react";
import { LocationWriteDialog, type LocationAction } from "./LocationWrites";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { PageHeader } from "../../shell/PageHeader";
import { Button } from "../../ui/Button";
import { ScrollArea } from "../../ui/ScrollArea";
import { SearchField } from "../../ui/SearchField";
import { Dialog } from "../../ui/Dialog";
import { FoldedFilters, type FoldedFilter } from "../../ui/FoldedFilters";
import { isOpen } from "../../ui/RangeSlider";
import { CardArt } from "../../ui/CardPopup";
import { CopyTile } from "../../ui/CopyTile";
import { useScrollAhead } from "../../ui/scrollAhead";
import { LocationNav } from "../../workspace/LocationNav";
import {
  ManageLocations,
  ManageLocationsButton,
} from "../../workspace/ManageLocations";
import { StarterLocationsDialog } from "../../workspace/StarterLocationsDialog";
import { starterNotice } from "../../workspace/starterLocations";
import { SortLocationDialog } from "../../workspace/SortLocationDialog";
import { STARTER_SETS } from "./starterSets";
import type { CollectionSorter } from "./sorting";
import { ZERO } from "./quantity";
import { indexLocations } from "../../workspace/locationTree";
import { MOBILE_QUERY, useMediaQuery } from "../../workspace/media";
import {
  CollectionError,
  collectionKey,
  emptyCollectionQuery,
  copiesToAct,
  currentCopies,
  loadedTiles,
  movedCopies,
  plural,
  selectedCopies,
  type CollectionQuery,
  type CollectionReader,
  type CollectionStep,
  type ListedHolding,
  type LoadedHolding,
  type Move,
  type SelectedCopies,
} from "./collection";
import { useListing, type ListingCache, type Step } from "./listing";
import { ListingEnd, ListingNotice, toStartOf } from "./ListingParts";
import { PileCopies } from "../../workspace/PileCopies";
import { pilePressed, pileSpans, pileTile } from "../../workspace/piles";
import { isTileSelected } from "../../workspace/selectionModel";
import type { SelectionSummary } from "../../workspace/selectionModel";
import { DragBadge, useTileDrag } from "../../workspace/tileDrag";
import { useSelection, type TileGesture } from "../../workspace/useSelection";
import { useTileMarquee } from "./tileMarquee";
import { Menu, MORE_BUTTON, type MenuItem } from "../../ui/Menu";
import { Icon } from "../../ui/Icon";
import { useLift, useToast } from "../../ui/Toast";
import { CollectionWriteDialog } from "./CollectionWrites";
import { DeckHeading } from "./DeckHeading";
import type { DeckReader } from "./decks";
import { RiotNotice } from "./RiotNotice";
import { StaleNotice } from "./StaleNotice";
import type { CollectionWriter, WriteResult, UndoRecord } from "./collection";
import { useRead } from "./read";
import { place, type CatalogReader } from "./catalog";
import { useCardFilters } from "./cardFilters";
import { SetPicker } from "./SetPicker";
import { scopedPrefix } from "../../gameScope";
import { ViewButton } from "../../workspace/GalleryControls";
import { DETAILS_PRICE } from "../../prices/EditionPrice";
import { EditionPrice, WRAPPED_PRICE } from "./EditionPrice";
import {
  DEFAULT_DISPLAY,
  type DisplayPrefs,
  type TileRef,
} from "../../workspace/galleryModel";
import {
  CARD_SIZE,
  LAYOUT,
  ON_OFF,
  accountPreferencesKey,
  useAccountPreferences,
  type PreferenceRules,
  type PreferencesPort,
} from "../../workspace/accountPreferences";

/** Layout, card size, Names and Prices, Riftbound's Collection preferences on the account (#793), as Pokémon keeps its
 * display choices. This browser keeps the last ones under a Riftbound key, written when they change, so the page draws
 * them at once; signed in to the Riftbound API, they follow the account once Collection is first shown. */
const DISPLAY_RULES: PreferenceRules = {
  layout: LAYOUT,
  card_size: CARD_SIZE,
  names: ON_OFF,
  prices: ON_OFF,
};

function useDisplay(
  owner: string,
  account: PreferencesPort | undefined,
  active: boolean
) {
  const key = scopedPrefix("riftbound", "collection-display:v1") + owner;
  const [fields, change] = useAccountPreferences(
    DISPLAY_RULES,
    account,
    accountPreferencesKey(owner, "riftbound"),
    () => {
      try {
        const stored = JSON.parse(localStorage.getItem(key) ?? "null");
        return {
          layout: stored?.layout,
          card_size: stored?.size,
          names: stored?.names,
          prices: stored?.prices,
        };
      } catch {
        return {};
      }
    },
    active
  );
  const [first] = useState(fields);
  const display: DisplayPrefs = {
    ...DEFAULT_DISPLAY,
    layout: fields.layout as DisplayPrefs["layout"],
    size: fields.card_size as DisplayPrefs["size"],
    names: fields.names as boolean,
    prices: fields.prices as boolean,
  };
  useEffect(() => {
    if (fields === first) return;
    try {
      localStorage.setItem(
        key,
        JSON.stringify({
          layout: fields.layout,
          size: fields.card_size,
          names: fields.names,
          prices: fields.prices,
        })
      );
    } catch {
      /* The choice lasts for this visit. */
    }
  }, [key, fields, first]);
  return [
    display,
    (next: DisplayPrefs) =>
      change({
        layout: next.layout,
        card_size: next.size,
        names: next.names,
        prices: next.prices,
      }),
  ] as const;
}
/** `pile`: only this pile's selected copies, from its sheet. */
type ActionRequest = {
  mode: "move" | "remove";
  pile?: { key: string; opener: HTMLElement };
};
/** Copies dropped on a Location, from the drop until its Move is answered or given up. Kept apart from `action`, since
 * the collector can go elsewhere while it saves. */
type Dropped = {
  id: string;
  destinationId: string;
  copies: SelectedCopies[];
  /** False while the cards are being read again: the Move waits for their current versions. */
  ready: boolean;
};
/** What a listing's first step says of all of it. */
type Head = Omit<CollectionStep, "rows" | "next">;
/** The next tiles load while the last one is still this far below the window. */
const SCROLL_AHEAD = "0px 0px 800px 0px";

export function CollectionView({
  reader,
  catalog,
  listings,
  writer,
  sorter,
  preferences,
  revision = 1,
  onConfirmed,
  onReload,
  active,
  query,
  onQuery,
  hrefFor,
  onCatalog,
  onImport,
  decks,
}: {
  reader: CollectionReader;
  /** What the filters offer comes from the loaded cards, as in the Catalog. */
  catalog: CatalogReader;
  /** The listings this visit has read. */
  listings?: ListingCache;
  writer?: CollectionWriter;
  sorter?: CollectionSorter;
  /** The collector's account preferences, when signed in to the Riftbound API. */
  preferences?: PreferencesPort;
  revision?: number;
  onConfirmed?: (
    result: WriteResult,
    message: string,
    undo?: UndoRecord
  ) => void;
  /** Reads every view again, after a change made elsewhere. */
  onReload: () => void;
  active: boolean;
  query: CollectionQuery;
  onQuery: (q: CollectionQuery, replace?: boolean) => void;
  /** The address a Location row opens, so it can open in a new tab. */
  hrefFor: (q: CollectionQuery) => string;
  onCatalog: () => void;
  /** Opens Collection Import, for an entry that offers it. */
  onImport?: () => void;
  /** For an entry that offers Decks: reads an open Deck for its cost, and links to it in the deck builder. */
  decks?: {
    reader: DeckReader;
    hrefFor: (deckId: string) => string;
    onOpen: (deckId: string) => void;
  };
}) {
  const clickedLocationTool = useRef<HTMLButtonElement | null>(null);
  const locationOpener = useRef<HTMLElement | null>(null);
  const pendingLocationFocus = useRef<{
    viewKey: string;
    id?: string;
    label?: string;
    /** Focus goes back only if it fell to the page: a collector who has moved on keeps their place. */
    lost?: boolean;
  } | null>(null);
  const [locationAction, setLocationAction] = useState<LocationAction | null>(
    null
  );
  // Apart from `locationAction`: a move can end the view behind the panel, which stays open.
  const [managing, setManaging] = useState(false);
  // The Starter Locations review while it is open: the button focus returns to.
  const [starter, setStarter] =
    useState<RefObject<HTMLButtonElement | null> | null>(null);
  const starterFocus = useRef(starter);
  const emptyStarter = useRef<HTMLButtonElement>(null);
  const sidebarStarter = useRef<HTMLButtonElement>(null);
  const [sorting, setSorting] = useState<string | null>(null);
  const sortOpener = useRef<HTMLElement | null>(null);
  const actionsRef = useRef<HTMLElement | null>(null);
  // The pile sheet's button that opened the action, for focus return.
  const sheetAction = useRef<HTMLElement | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [action, setAction] = useState<{
    mode: "move" | "remove";
    copies: SelectedCopies[];
  } | null>(null);
  // An action asked for while the cards are read again, which opens on their answer: the ones shown may be out of date.
  const [wanted, setWanted] = useState<ActionRequest | null>(null);
  const [dropped, setDropped] = useState<Dropped | null>(null);
  // Whether the collector is still in the view they dropped the cards in.
  const stayed = useRef(false);
  const phone = useMediaQuery(MOBILE_QUERY);
  const selectionLift = useLift("selection");
  const [drawer, setDrawer] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const opener = useRef<HTMLButtonElement>(null);
  const selectedOpener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  // Without scrolling: the collector keeps their place in the gallery.
  const focusHeading = () => heading.current?.focus({ preventScroll: true });
  const results = useRef<HTMLDivElement>(null);
  const focusAfterWrite = useRef(false);
  const [display, setDisplay] = useDisplay(reader.owner, preferences, active);
  // The layout drawn. One the account answers with later waits until nothing is open or selected (below), since listing
  // the tiles anew closes dialogs and clears the selection.
  const [layout, setLayout] = useState(display.layout);
  const piles = layout === "piles";
  const priceId = useId();
  const cards = useCardFilters({
    catalog,
    value: query,
    onChange: changeFilter,
    active,
  });
  const listed = { ...query, ...cards.value, layout };
  const viewKey = collectionKey(reader.owner, listed);
  // What the collector chose, which stays the same when the costs' limits arrive and bring an old link's range to them.
  const askedKey = collectionKey(reader.owner, query);
  const trees = useRead(
    JSON.stringify(["riftbound", "locations", reader.owner, revision]),
    useCallback((s) => reader.locations(s), [reader]),
    active
  );
  const listing = useListing<Head, ListedHolding>({
    key: viewKey,
    read: useCallback(
      async (signal, after): Promise<Step<Head, ListedHolding>> => {
        const { rows, next, ...head } = await reader.list(
          listed,
          signal,
          after
        );
        return { head, rows, next };
      },
      // The key names everything in `listed`.
      [reader, viewKey]
    ),
    active,
    refreshOn: revision,
    cache: listings,
  });
  const { head, rows } = listing;
  // A change found while loading more is in the Locations' counts too.
  useEffect(() => {
    if (listing.changed) trees.retry();
  }, [listing.changed, head]);
  const [picking, setPicking] = useState(false);
  const picker = useRef<HTMLButtonElement>(null);
  const sets = useRead(
    JSON.stringify(["riftbound", "collection-sets", reader.owner]),
    // Read again after a change.
    useCallback((s) => reader.sets(s), [reader, revision]),
    active && (picking || !!query.set)
  );
  // Kept by name, since the set leaves the list with its last copy.
  const namedSet = useRef<{ id: string; name: string } | null>(null);
  namedSet.current =
    sets.value?.find((s) => s.id === query.set) ?? namedSet.current;
  const filters: FoldedFilter[] = [
    ...cards.filters,
    {
      label: "Set",
      value: query.set,
      off: "",
      chosen: !query.set
        ? "Any Set"
        : namedSet.current?.id === query.set
          ? namedSet.current.name
          : "Chosen Set",
      onChange: () => changeFilter({ set: "" }),
      pick: () => setPicking(true),
      pickerRef: picker,
    },
  ];
  const filtered =
    !!(listed.set || listed.domain || listed.type) ||
    !isOpen(listed.energy) ||
    !isOpen(listed.power);
  const nodes = trees.value?.nodes;
  const index = useMemo(() => indexLocations(nodes ?? []), [nodes]);
  const tiles = useMemo(() => {
    const holdings = loadedTiles(rows);
    return {
      holdings,
      byKey: new Map(holdings.map((h) => [h.key, h])),
      count: piles
        ? holdings.length
        : holdings.reduce((total, h) => total + h.copies, 0),
    };
  }, [rows, piles]);
  const ahead = useScrollAhead({
    canLoad: listing.canLoad,
    loadMore: listing.loadMore,
    loading: listing.loadingMore,
    count: tiles.count,
    margin: SCROLL_AHEAD,
    active,
  });
  // The last Move until the list has been read again: meanwhile copies are picked on the tiles from before it.
  const [lastMove, setLastMove] = useState<Move | null>(null);
  const before = useRef(tiles.byKey);
  if (listing.refreshing) before.current = tiles.byKey;
  const moved = useMemo(
    () =>
      lastMove &&
      !listing.refreshing &&
      head &&
      head.ownerRevision >= lastMove.ownerRevision
        ? movedCopies(lastMove, before.current, tiles.byKey)
        : undefined,
    [lastMove, listing.refreshing, head, tiles.byKey]
  );
  // Riftbound's phone keeps its own tap: it selects the copy and shows its details. So the shared hook runs its
  // desktop gestures at every width, and a Select mode tap is sent as a toggle (`gesture`). A pile's press opens its
  // sheet instead (`selection.details`).
  const selection = useSelection<LoadedHolding>({
    holdings: tiles.holdings,
    byKey: tiles.byKey,
    status: head ? "ready" : listing.failed ? "error" : "loading",
    scope: viewKey,
    mobile: false,
    piles,
    active,
    moved,
  });
  // The selection has followed it, in an effect before this one.
  useEffect(() => {
    if (moved) setLastMove(null);
  }, [moved]);
  const drag = useTileDrag<LoadedHolding>({
    enabled: active && !phone && !!writer && !action && !wanted && !dropped,
    index,
    selection,
    onDrop: (destinationId, carried) => {
      stayed.current = true;
      setDropped({
        id: crypto.randomUUID(),
        destinationId,
        copies: selectedCopies(carried, carriedFrom.current),
        ready: false,
      });
    },
  });
  const dragging = drag.badge !== null;
  // The tiles a drag took its copies from, which can leave the list before the drop.
  const carriedFrom = useRef(tiles.byKey);
  if (!dragging) carriedFrom.current = tiles.byKey;
  // In Select mode a phone tap toggles its copy; otherwise Ctrl or Cmd toggles and Shift selects a range.
  const gesture = (event: React.MouseEvent): TileGesture =>
    phone && selection.selectMode
      ? { kind: "click", toggle: true, range: false }
      : {
          kind: "click",
          toggle: event.ctrlKey || event.metaKey,
          range: event.shiftKey,
        };
  const marqueeArea = useRef<HTMLElement>(null);
  const grid = useRef<HTMLUListElement>(null);
  const band = useTileMarquee(marqueeArea, grid, (event) =>
    selection.marquee(
      piles
        ? { ...event, spans: pileSpans(tiles.holdings, event.spans) }
        : event
    )
  );
  const sheet = active && piles ? selection.details : null;
  const occupied = !!(
    starter ||
    sorting ||
    action ||
    dropped ||
    dragging ||
    locationAction ||
    managing ||
    picking ||
    selection.details ||
    selection.selected.size
  );
  useEffect(() => {
    if (!occupied) setLayout(display.layout);
  }, [occupied, display.layout]);
  const inspected = sheet ?? (active ? selection.inspected : null);
  const selected = inspected?.holding.row ?? null;
  const anySelected = active && selection.summary.copies > 0;
  const inspector = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inspector.current) inspector.current.scrollTop = 0;
  }, [inspected?.holding.key]);
  useEffect(() => {
    if (focusAfterWrite.current && !anySelected) {
      focusAfterWrite.current = false;
      focusHeading();
    }
  }, [anySelected]);
  const holdings = useRead(
    JSON.stringify([
      "riftbound",
      "holdings",
      reader.owner,
      selected?.edition.id,
      revision,
    ]),
    useCallback(
      (s) => reader.holdings(selected?.edition.id ?? "", s),
      [reader, selected?.edition.id]
    ),
    !!selected
  );
  // The tiles stay while a change is read back, and so do the names of their Locations.
  const lastNames = useRef(index.byId);
  if (nodes) lastNames.current = index.byId;
  const shownNodes = lastNames.current;
  const sortIndex = useMemo(
    () =>
      indexLocations(
        [...shownNodes.values()].map((node) => ({
          ...node,
          copy_count: node.copyCount,
        }))
      ),
    [shownNodes]
  );
  const sortNode = sorting ? sortIndex.byId.get(sorting) : undefined;
  const sortSource = sortNode?.kind === "storage_leaf" ? sortNode : undefined;
  const [latest, setLatest] = useState(0);
  // Settles once the Locations have been read again, or couldn't be.
  const treeRead = useRef<(() => void) | null>(null);
  const readTree = () =>
    new Promise<void>((resolve) => {
      treeRead.current = resolve;
      trees.retry();
    });
  useEffect(() => {
    if (trees.refreshing || !(nodes || trees.failed)) return;
    treeRead.current?.();
    treeRead.current = null;
  }, [trees.refreshing, nodes, trees.failed]);
  const locationName = (id: string) =>
    lastNames.current.get(id)?.name ?? "Location";
  // `nodes` goes while a change is read back. The buttons stay for it, and an open review keeps the tree it showed; one
  // opened meanwhile waits for the new tree, so it never calls a Location just created new.
  const treeKnown = useRef(false);
  if (nodes) treeKnown.current = true;
  const starterReady = !!writer && !trees.failed && treeKnown.current;
  const reviewIndex = useRef<typeof index | null>(null);
  if (!starter) reviewIndex.current = null;
  else if (nodes) reviewIndex.current = index;
  // One that waited for a tree that couldn't be read is dropped, so a later Retry never opens it unasked.
  useEffect(() => {
    if (starter && trees.failed && !reviewIndex.current) setStarter(null);
  }, [starter, trees.failed]);
  useEffect(() => {
    const pending = pendingLocationFocus.current;
    if (!pending || !nodes) return;
    pendingLocationFocus.current = null;
    if (!active || pending.viewKey !== viewKey) return;
    const focused = document.activeElement;
    if (
      pending.lost &&
      focused !== document.body &&
      focused !== heading.current
    )
      return;
    const target = pending.id
      ? document.getElementById(pending.id)
      : [...document.querySelectorAll<HTMLElement>("button")].find(
          (button) =>
            button.getAttribute("aria-label") === pending.label &&
            button.getClientRects().length > 0
        );
    if (target?.getClientRects().length) target.focus();
    else focusHeading();
  }, [nodes, active, viewKey]);
  // The empty Collection's button goes while the listing is read again, so focus waits for it. A collector who has moved
  // on meanwhile keeps their place.
  const settled =
    ((!!head && !listing.refreshing) || listing.failed) &&
    !!(nodes || trees.failed);
  useEffect(() => {
    if (starter) starterFocus.current = starter;
    if (!active) starterFocus.current = null;
    const button = starterFocus.current;
    if (starter || !button || !settled) return;
    starterFocus.current = null;
    const focused = document.activeElement;
    if (focused !== document.body && focused !== heading.current) return;
    if (button.current?.getClientRects().length) button.current.focus();
    else focusHeading();
  }, [starter, active, settled]);
  useEffect(() => {
    if (active)
      setExpanded(
        (previous) => new Set([...previous, ...index.ancestors(query.location)])
      );
  }, [active, index, query.location]);
  useEffect(() => {
    if (active && nodes && query.location !== "all") {
      const current = nodes.find((n) => n.id === query.location);
      if (!current || current.kind === "organization") {
        setDrawer(false);
        toStartOf(results.current);
        onQuery({ ...query, location: "all" }, true);
        // The view-key effect focuses the heading after the drawer has closed.
      }
    }
  }, [active, nodes, query, onQuery]);
  const skipHeadingFocus = useRef(false);
  const lastKey = useRef(viewKey);
  const lastAsked = useRef(askedKey);
  const lastLayout = useRef(layout);
  useEffect(() => {
    const asked = askedKey !== lastAsked.current;
    lastAsked.current = askedKey;
    if (viewKey !== lastKey.current) {
      lastKey.current = viewKey;
      if (layout !== lastLayout.current) {
        // Focus stays on the control that chose the layout.
        lastLayout.current = layout;
        return;
      }
      if (
        active &&
        asked &&
        !skipHeadingFocus.current &&
        document.activeElement?.tagName !== "INPUT"
      )
        focusHeading();
      skipHeadingFocus.current = false;
    }
  }, [viewKey, askedKey, active]);
  useEffect(() => {
    if (!active) {
      selection.clear();
      selection.closeDetails();
      setDrawer(false);
      setStarter(null);
      setSorting(null);
      setAction(null);
      setWanted(null);
      setLocationAction(null);
      setManaging(false);
      setPicking(false);
      stayed.current = false;
    }
  }, [active, selection.clear, selection.closeDetails]);
  useEffect(() => {
    stayed.current = false;
    setAction(null);
    setWanted(null);
    setLocationAction(null);
    setPicking(false);
  }, [viewKey]);
  function changeFilter(patch: Partial<CollectionQuery>) {
    const next = { ...query, ...patch };
    // Focus stays on the control, as after a new order; the same choice again lists nothing anew.
    skipHeadingFocus.current = collectionKey(reader.owner, next) !== askedKey;
    toStartOf(results.current);
    onQuery(next, true);
  }
  function choose(location: string) {
    skipHeadingFocus.current = phone && location !== query.location;
    selection.clear();
    onQuery({ ...query, location });
    setDrawer(false);
    starterFocus.current = null;
  }
  function beginAction(request: ActionRequest) {
    if (dropped) return;
    const { mode, pile } = request;
    setWanted(listing.refreshing ? request : null);
    if (listing.refreshing) return;
    const copies = copiesToAct(
      selection.selected,
      tiles.byKey,
      moved,
      pile?.key
    );
    if (!copies.length) return;
    sheetAction.current = pile?.opener ?? null;
    setDetailsOpen(false);
    setAction({ mode, copies });
  }
  useEffect(() => {
    if (wanted && !listing.refreshing) beginAction(wanted);
  }, [wanted, listing.refreshing]);
  useEffect(() => {
    if (!dropped || dropped.ready) return;
    // Another view's cards say nothing about the ones carried, so those go as they were and the API checks them.
    const readable = stayed.current && !listing.failed;
    if (readable && listing.refreshing) return;
    setDropped({
      ...dropped,
      copies: readable ? currentCopies(dropped.copies, rows) : dropped.copies,
      ready: true,
    });
  }, [dropped, listing.refreshing, listing.failed, active, viewKey]);
  function openSort(id: string, opener: HTMLElement | null) {
    sortOpener.current = opener;
    setLocationAction(null);
    setDrawer(false);
    setSorting(id);
  }
  function openLocation(
    mode: LocationAction["mode"],
    id?: string,
    parentId?: string | null,
    opener?: HTMLElement
  ) {
    locationOpener.current = opener ?? clickedLocationTool.current;
    setLocationAction({ mode, id, parentId, viewKey });
  }
  const locationTools = writer && (
    <div className="flex items-center gap-1">
      <Button
        variant="quiet"
        icon={Plus}
        label="Create Location"
        onClick={(e) =>
          openLocation("create", undefined, null, e.currentTarget)
        }
      />
      <ManageLocationsButton
        onClick={(opener) => {
          locationOpener.current = opener;
          setManaging(true);
        }}
      />
    </div>
  );
  /** Below the tree, in the sidebar and the drawer. The drawer closes first, and gives focus back to its own opener. */
  const addStarter = (touch = false) =>
    starterReady && (
      <Button
        ref={touch ? undefined : sidebarStarter}
        variant="quiet"
        icon={Plus}
        className="mt-3 ml-1"
        aria-haspopup="dialog"
        onClick={() => {
          setDrawer(false);
          setStarter(touch ? opener : sidebarStarter);
        }}
      >
        Add Starter Locations
      </Button>
    );
  const nav = (touch = false) =>
    trees.failed ? (
      <Failure retry={trees.retry}>Locations couldn't be loaded.</Failure>
    ) : !nodes ? (
      <p role="status">Loading Locations…</p>
    ) : (
      // Without a box of its own: the sticky tree sticks within the whole sidebar.
      <div
        className="contents"
        onClickCapture={(event) => {
          const target = event.target;
          clickedLocationTool.current =
            target instanceof Element ? target.closest("button") : null;
        }}
      >
        <LocationNav
          index={index}
          view={query.location}
          expanded={expanded}
          onToggle={(id) => {
            setExpanded((old) => {
              const next = new Set(old);
              if (next.has(id)) next.delete(id);
              else next.add(id);
              return next;
            });
          }}
          hrefFor={(location) => hrefFor({ ...query, location })}
          onChoose={choose}
          idPrefix={touch ? "riftbound-drawer" : "riftbound-sidebar"}
          touch={touch}
          drop={touch ? undefined : drag.drop}
          onAddChild={
            writer
              ? (id) =>
                  openLocation(
                    "create",
                    undefined,
                    id,
                    clickedLocationTool.current ?? undefined
                  )
              : undefined
          }
          onOpenSettings={
            writer
              ? (id, opener) => openLocation("settings", id, undefined, opener)
              : undefined
          }
        />
      </div>
    );
  const moreActions: MenuItem[] = onImport
    ? [{ label: "Import…", onSelect: onImport }]
    : [];
  const viewed = index.byId.get(query.location);
  if (
    sorter &&
    viewed?.kind === "storage_leaf" &&
    viewed.name === "Unsorted" &&
    viewed.parent_id === null &&
    viewed.copyCount !== ZERO
  )
    moreActions.push({
      label: "Sort Unsorted",
      // The menu has given focus back to its button, which the dialog returns it to.
      onSelect: () =>
        openSort(viewed.id, document.activeElement as HTMLElement),
    });
  /** Beside the search, or on a phone, where the search needs the width, above it. */
  const viewControls = (
    <div className="ml-auto flex items-center gap-2">
      <ViewButton
        sort={query.sort}
        onSortChange={(sort) => {
          // Focus stays on the control, so the collector can try the next order.
          skipHeadingFocus.current = true;
          onQuery({ ...query, sort });
        }}
        display={{ ...display, layout }}
        onDisplayChange={(next) => {
          // A layout chosen here applies at once; another choice leaves a waiting one as the account has it.
          const chosen = next.layout !== layout;
          if (chosen) {
            toStartOf(results.current);
            setLayout(next.layout);
          }
          setDisplay(chosen ? next : { ...next, layout: display.layout });
        }}
      />
      {moreActions.length > 0 && (
        <Menu
          label="More Collection Actions"
          trigger={<Icon icon={Ellipsis} />}
          triggerClassName={MORE_BUTTON}
          items={moreActions}
        />
      )}
    </div>
  );
  /** Tiles of a listed Holding: one per copy, or one pile. */
  const drawn = (holding: LoadedHolding) => (piles ? 1 : holding.copies);
  const copyLabel = (row: LoadedHolding["row"]) =>
    `${row.edition.name}, ${place(row.edition)}, ${row.edition.finish}, ${locationName(row.locationId)}`;
  /** A pile's sheet shows its copies above and the name as its title, so there the art is narrower. */
  const details = (pile = false) =>
    selected && (
      <div className="flex min-w-0 flex-col gap-2 [&_p]:m-0 [&_p]:text-meta">
        <div className={pile ? "mx-auto w-1/2" : undefined}>
          <CardArt
            url={selected.edition.art}
            name={selected.edition.name}
            landscape={selected.edition.orientation === "landscape"}
          />
        </div>
        {!pile && (
          <h2 className="m-0 text-heading font-semibold">
            {selected.edition.name}
          </h2>
        )}
        <p>{place(selected.edition, " · ")}</p>
        <p>
          <span className="text-text-muted">Variant</span>{" "}
          <span className="font-medium">{selected.edition.finish}</span>
        </p>
        <p>
          {[...selected.edition.domains, ...selected.edition.types].join(" · ")}
        </p>
        <div role="separator" className="my-2 border-t border-border" />
        {holdings.failed ? (
          <Failure retry={holdings.retry}>
            Locations couldn't be loaded.
          </Failure>
        ) : !holdings.value ? (
          <p role="status">Loading quantities…</p>
        ) : (
          holdings.value.map((row) => (
            <p key={row.locationId}>
              {index.path(row.locationId)} · {row.quantity}
            </p>
          ))
        )}
        <div role="separator" className="my-2 border-t border-border" />
        <p className={`${DETAILS_PRICE} tabular-nums`}>
          <EditionPrice editionId={selected.edition.id} />
        </p>
      </div>
    );
  return (
    <div hidden={!active}>
      <div className="flex min-w-0">
        <aside className="box-border w-52 shrink-0 border-r border-border p-4 phone:hidden">
          <div className="mr-2 mb-4 ml-3 flex items-center justify-between gap-2">
            <h2 className="m-0 text-micro font-semibold tracking-[1.7px] text-text-subtle uppercase">
              Locations
            </h2>
            {locationTools}
          </div>
          {nav()}
          {addStarter()}
        </aside>
        <main
          data-collection-content
          className="min-w-0 flex-1 p-7 phone:p-4 phone:[&_h1]:text-heading"
        >
          <div className="mb-4 hidden flex-wrap gap-2 phone:flex">
            <Button ref={opener} onClick={() => setDrawer(true)}>
              Locations
            </Button>
            {/* Select mode: taps toggle copies, to Move or Remove many at once. */}
            {writer && (
              <Button
                aria-pressed={selection.selectMode}
                onClick={() => selection.setSelectMode(!selection.selectMode)}
              >
                Select
              </Button>
            )}
            {phone && viewControls}
          </div>
          <div className="mb-5 flex items-baseline gap-4 phone:flex-wrap phone:gap-y-2 [&>div]:mb-0">
            <PageHeader
              headingRef={heading}
              title={
                query.location === "all"
                  ? "All Owned"
                  : locationName(query.location)
              }
            />
            {head && (
              <p className="m-0 text-meta text-text-subtle tabular-nums">
                {plural(head.totals.copies, "copy", "copies")} ·{" "}
                {plural(head.totals.editions, "edition", "editions")}
              </p>
            )}
          </div>
          {/* Gone while Collection is hidden: a Deck List changed meanwhile moves no revision this page reads. */}
          {active &&
            decks &&
            shownNodes.get(query.location)?.kind === "deck" && (
              <DeckHeading
                key={query.location}
                reader={decks.reader}
                deckId={query.location}
                inventoryRevision={head?.ownerRevision ?? null}
                builderHref={decks.hrefFor(query.location)}
                onOpenBuilder={() => decks.onOpen(query.location)}
              />
            )}
          <div
            ref={results}
            className="flex scroll-mt-[calc(var(--spacing-header)+var(--space-4))] items-start gap-2"
          >
            <div className="max-w-130 min-w-0 flex-1">
              <FoldedFilters
                filters={filters}
                notice={cards.notice}
                search={
                  <SearchField
                    label="Search your cards"
                    placeholder="Search your cards…"
                    value={query.search}
                    onChange={(e) => {
                      toStartOf(results.current);
                      onQuery({ ...query, search: e.target.value }, true);
                    }}
                  />
                }
              />
            </div>
            {!phone && viewControls}
          </div>
          {reader.revision && (
            <StaleNotice
              owner={reader.owner}
              readRevision={reader.revision}
              shown={head && !listing.refreshing ? head.ownerRevision : null}
              tree={
                trees.value && !trees.refreshing
                  ? trees.value.ownerRevision
                  : null
              }
              viewKey={viewKey}
              onReload={onReload}
              heading={heading}
              active={active}
              busy={action !== null || dropped !== null || dragging}
              onLatest={setLatest}
              selection={{
                byKey: tiles.byKey,
                selected: selection.selected,
                clear: selection.clear,
              }}
            />
          )}
          <div className="mt-5 flex min-w-0 items-start gap-7">
            <section
              ref={marqueeArea}
              aria-label="Collection results"
              className="min-w-0 flex-1"
              // The lift includes the measured pill and its gap; also reserve its bottom offset.
              style={
                anySelected && writer && !phone
                  ? {
                      paddingBottom: `calc(${selectionLift}px + var(--space-6))`,
                    }
                  : undefined
              }
            >
              {/* Beside the details, not above them: their panel can be as tall as the window, so it has no room to move down. */}
              <RiotNotice className="mb-4" />
              {listing.failed ? (
                <Failure
                  retry={() => {
                    selection.clear();
                    listing.retry();
                  }}
                >
                  Cards couldn't be loaded.
                </Failure>
              ) : !head ? (
                <p role="status" data-page-loading="">
                  Loading Collection…
                </p>
              ) : head.collectionEmpty ? (
                <div role="status">
                  <p>No cards in your Collection yet.</p>
                  <div className="flex flex-wrap gap-2">
                    {starterReady && query.location === "all" && (
                      <Button
                        ref={emptyStarter}
                        aria-haspopup="dialog"
                        onClick={() => setStarter(emptyStarter)}
                      >
                        Set Up Locations
                      </Button>
                    )}
                    <Button onClick={onCatalog}>Browse Catalog</Button>
                    {onImport && (
                      <Button onClick={onImport}>
                        Import from Another Tracker
                      </Button>
                    )}
                  </div>
                </div>
              ) : !rows.length ? (
                <div role="status">
                  <p>
                    {query.search || filtered
                      ? "No cards match your search."
                      : "No cards in this Location."}
                  </p>
                  {(query.search || filtered) && (
                    <Button
                      onClick={() =>
                        onQuery(
                          {
                            ...emptyCollectionQuery,
                            location: query.location,
                            sort: query.sort,
                          },
                          true
                        )
                      }
                    >
                      {filtered ? "Clear Filters" : "Clear Search"}
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  <ListingNotice listing={listing} />
                  <ul
                    ref={grid}
                    aria-busy={listing.busy}
                    data-page-loading={listing.busy ? "" : undefined}
                    className={`m-0 grid list-none ${display.size === "medium" ? "grid-cols-[repeat(auto-fill,minmax(var(--tile-medium),1fr))]" : "grid-cols-[repeat(auto-fill,minmax(var(--tile-small),1fr))]"} gap-x-(--tile-gap-column) gap-y-(--tile-gap-row) p-0`}
                  >
                    {tiles.holdings.flatMap((holding) =>
                      Array.from({ length: drawn(holding) }, (_, ordinal) => {
                        const { row } = holding;
                        const tile: TileRef<LoadedHolding> = piles
                          ? pileTile(holding)
                          : {
                              holding,
                              ordinal,
                              index: holding.start + ordinal,
                            };
                        const last =
                          holding === tiles.holdings.at(-1) &&
                          ordinal === drawn(holding) - 1;
                        const picked =
                          selection.selected.get(holding.key)?.count ?? 0;
                        const pressed = piles
                          ? pilePressed(picked, holding.copies)
                          : isTileSelected(
                              selection.selected,
                              holding.key,
                              ordinal
                            );
                        return (
                          <li
                            key={JSON.stringify([
                              row.locationId,
                              row.edition.id,
                              piles ? "pile" : ordinal,
                            ])}
                            className="min-w-0"
                            onFocus={
                              last
                                ? ahead.onTileFocus(tiles.count - 1)
                                : undefined
                            }
                          >
                            <CopyTile
                              {...copyTile(row)}
                              label={
                                piles
                                  ? `${copyLabel(row)}, ${plural(row.quantity, "copy", "copies")}${pressed === "mixed" ? `, ${picked} selected` : ""}`
                                  : copyLabel(row)
                              }
                              names={display.names}
                              price={
                                display.prices ? (
                                  <span className={WRAPPED_PRICE}>
                                    <EditionPrice
                                      editionId={row.edition.id}
                                      each={piles && holding.copies > 1}
                                    />
                                  </span>
                                ) : undefined
                              }
                              priceId={`${priceId}-${tile.index}`}
                              priceWraps
                              aria-describedby={
                                display.prices
                                  ? `${priceId}-${tile.index}`
                                  : undefined
                              }
                              caption={
                                lastNames.current.get(row.locationId)?.name
                              }
                              selected={pressed}
                              pile={
                                piles
                                  ? {
                                      copies: holding.copies,
                                      quantity: row.quantity,
                                      picked,
                                    }
                                  : undefined
                              }
                              aria-haspopup={piles ? "dialog" : undefined}
                              onPointerDown={(e) => drag.start(tile, e)}
                              onClick={(e) => {
                                selectedOpener.current = e.currentTarget;
                                setDetailsOpen(
                                  !(phone && selection.selectMode)
                                );
                                selection.activate(tile, gesture(e));
                              }}
                              onKeyDown={(event) => {
                                // Space toggles this copy; Enter selects only it, or opens the pile.
                                if (event.key !== " ") return;
                                event.preventDefault();
                                if (!event.repeat)
                                  selection.activate(tile, { kind: "space" });
                              }}
                              onKeyUp={(event) => {
                                if (event.key === " ") event.preventDefault();
                              }}
                            />
                          </li>
                        );
                      })
                    )}
                  </ul>
                  <div className="mt-5 flex flex-col gap-3">
                    <ListingEnd
                      listing={listing}
                      sentinel={ahead.sentinel}
                      all={`All ${BigInt(head.totals.copies).toLocaleString()} copies shown`}
                    />
                  </div>
                </>
              )}
              {band && (
                <div
                  data-marquee-band
                  className="pointer-events-none fixed z-1 box-border border border-solid border-accent bg-accent-wash"
                  aria-hidden="true"
                  style={band}
                />
              )}
            </section>
            {!phone && (
              <aside
                aria-label="Card Details"
                className="sticky top-[calc(var(--layout-header-height)+var(--space-4))] w-72 shrink-0"
              >
                <ScrollArea
                  className={
                    anySelected && writer
                      ? "max-h-[calc(100dvh-var(--layout-header-height)-8rem)]"
                      : "max-h-[calc(100dvh-var(--layout-header-height)-2*var(--space-4))]"
                  }
                  viewportRef={inspector}
                  viewportClassName="overscroll-contain"
                >
                  {details() ?? (
                    <div className="flex aspect-(--tile-aspect) items-center justify-center rounded-card border border-dashed border-border p-4 text-meta text-text-muted">
                      Select a card to see its details.
                    </div>
                  )}
                </ScrollArea>
              </aside>
            )}
          </div>
        </main>
      </div>
      <SetPicker
        open={active && picking}
        sets={sets}
        chosen={query.set}
        onChoose={(set) => {
          changeFilter({ set: set?.id ?? "" });
          setPicking(false);
        }}
        onClose={() => setPicking(false)}
        returnFocus={picker}
      />
      <Dialog
        open={active && drawer && phone}
        title="Locations"
        side="left"
        onClose={() => setDrawer(false)}
        returnFocus={opener}
        history
      >
        <div className="mb-4 flex justify-end">{locationTools}</div>
        {nav(true)}
        {addStarter(true)}
      </Dialog>
      {active && writer && locationAction?.viewKey === viewKey && nodes && (
        <LocationWriteDialog
          key={`${reader.owner}:${viewKey}:${locationAction.mode}:${locationAction.id ?? ""}`}
          action={locationAction}
          nodes={nodes}
          reader={reader}
          writer={writer}
          returnFocus={locationOpener}
          onClose={() => setLocationAction(null)}
          onSort={
            sorter &&
            // The gear in the drawer goes with it, so focus returns to the drawer's own opener.
            ((id) =>
              openSort(id, phone ? opener.current : locationOpener.current))
          }
          onConfirmed={(result, message) => {
            const control = locationOpener.current;
            pendingLocationFocus.current = {
              viewKey,
              id: control?.id || undefined,
              label: control?.getAttribute("aria-label") ?? undefined,
            };
            if ("deletedId" in result)
              pendingLocationFocus.current =
                result.deletedId === query.location
                  ? null
                  : { viewKey, label: "Manage Locations" };
            if ("deletedId" in result && result.deletedId === query.location) {
              setDrawer(false);
              toStartOf(results.current);
              onQuery({ ...query, location: "all" }, true);
              locationOpener.current = phone ? opener.current : heading.current;
            }
            onConfirmed?.(result, message);
          }}
        />
      )}
      {active && writer && managing && (
        <ManageLocations
          loadTree={async () => {
            const { nodes } = await reader.locations(
              new AbortController().signal
            );
            return nodes.map((node) => ({
              ...node,
              copy_count: node.copyCount,
            }));
          }}
          sendMove={({ id, kind, version }, move, idempotencyKey) => {
            const input = {
              id,
              version,
              ...move,
              parentVersion: move.parentVersion ?? undefined,
            };
            // Never aborted: once sent it is confirmed even if the panel has closed.
            const { signal } = new AbortController();
            return kind === "deck"
              ? writer.moveDeck(input, { signal, idempotencyKey })
              : writer.editLocation(input, { signal, idempotencyKey });
          }}
          errorCode={(cause) =>
            cause instanceof CollectionError ? cause.code : ""
          }
          settingsHint="To rename or delete a location, use the gear beside it in Locations."
          addDialog={({ index, parentId, opener, onAdded, onCancel }) => (
            <LocationWriteDialog
              action={{ mode: "create", parentId, viewKey }}
              nodes={[...index.byId.values()]}
              reader={reader}
              writer={writer}
              returnFocus={opener}
              onClose={onCancel}
              onConfirmed={({ location }) =>
                location && void onAdded(location.name)
              }
            />
          )}
          returnFocus={locationOpener}
          onClose={() => setManaging(false)}
          onChanged={onReload}
        />
      )}
      {active && writer && starter && reviewIndex.current && (
        <StarterLocationsDialog
          sets={STARTER_SETS}
          index={reviewIndex.current}
          create={(locations, idempotencyKey) =>
            // Never aborted: once sent it is confirmed even if the review has closed.
            writer.createLocations(
              { locations },
              { signal: new AbortController().signal, idempotencyKey }
            )
          }
          refusalCode={(cause) =>
            cause instanceof CollectionError ? cause.code : null
          }
          onCreated={(result) => {
            setStarter(null);
            onConfirmed?.(result, starterNotice(result.locations));
          }}
          onCancel={() => setStarter(null)}
          onTreeChanged={trees.retry}
          returnFocus={starter}
        />
      )}
      {active && sorter && sortSource && (
        <SortLocationDialog
          {...sorter}
          source={sortSource}
          index={sortIndex}
          latestRevision={Math.max(
            latest,
            trees.value?.ownerRevision ?? 0,
            head?.ownerRevision ?? 0
          )}
          returnFocus={sortOpener}
          onSorted={({ result }) => {
            const control = sortOpener.current;
            // The tree is read again, and a gear in it with it.
            pendingLocationFocus.current = {
              viewKey,
              id: control?.id || undefined,
              label: control?.getAttribute("aria-label") ?? undefined,
              lost: true,
            };
            setSorting(null);
            selection.clear();
            selection.closeDetails();
            onConfirmed?.(
              result,
              `Sorted ${plural(result.copies, "card", "cards")} from ${sortSource.name}.`,
              result.undo
            );
          }}
          onCancel={() => setSorting(null)}
          onTreeChanged={readTree}
        />
      )}
      {/* A pile's card sheet, at every width. It stays open under Move and Remove. */}
      <Dialog
        open={sheet !== null}
        title={sheet?.holding.row.edition.name ?? "Card Details"}
        onClose={selection.closeDetails}
        returnFocus={selectedOpener}
        size="steady"
      >
        {sheet && (
          <div className="flex flex-col gap-6">
            <PileCopies
              key={sheet.holding.key}
              holding={sheet.holding}
              quantity={sheet.holding.row.quantity}
              selected={selection.selected}
              onSelect={selection.setCopies}
              disabled={!!dropped}
              tile={(ordinal) => ({
                ...copyTile(sheet.holding.row),
                label: `${copyLabel(sheet.holding.row)}, copy ${ordinal + 1}`,
              })}
              onMove={
                writer &&
                ((opener) =>
                  beginAction({
                    mode: "move",
                    pile: { key: sheet.holding.key, opener },
                  }))
              }
              onRemove={
                writer &&
                ((opener) =>
                  beginAction({
                    mode: "remove",
                    pile: { key: sheet.holding.key, opener },
                  }))
              }
            />
            {details(true)}
          </div>
        )}
      </Dialog>
      <Dialog
        open={!piles && !!selected && phone && !action && detailsOpen}
        title={selected?.edition.name ?? "Card Details"}
        onClose={() =>
          selection.selectMode ? setDetailsOpen(false) : selection.clear()
        }
        returnFocus={selectedOpener}
      >
        {details()}
        {/* Many selected copies move together from the selection bar's Actions. */}
        {writer && selection.summary.copies === 1 && (
          <div className="mt-4 flex gap-2">
            <Button onClick={() => beginAction({ mode: "move" })}>Move…</Button>
            <Button onClick={() => beginAction({ mode: "remove" })}>
              Remove…
            </Button>
          </div>
        )}
      </Dialog>
      {anySelected && writer && (
        <SelectionActions
          summary={selection.summary}
          actionsRef={actionsRef}
          saving={!!dropped}
          onMove={() => beginAction({ mode: "move" })}
          onRemove={() => beginAction({ mode: "remove" })}
          onDetails={() => {
            if (piles) {
              // Focus returns to the bar's own Details button.
              selectedOpener.current = null;
              selection.openDetails();
            } else setDetailsOpen(true);
          }}
          onClear={() => {
            selection.clear();
            focusHeading();
          }}
        />
      )}
      {active && writer && action && (
        <CollectionWriteDialog
          key={`${viewKey}:${action.mode}`}
          writer={writer}
          reader={reader}
          mode={action.mode}
          copies={action.copies}
          returnFocus={sheetAction.current ? sheetAction : actionsRef}
          onClose={() => setAction(null)}
          onConfirmed={(result, message, undo, move) => {
            focusAfterWrite.current = true;
            if (move) setLastMove({ ...move, ...result });
            onConfirmed?.(result, message, undo);
            selection.clear();
            selection.closeDetails();
          }}
        />
      )}
      {writer && dropped?.ready && (
        <CollectionWriteDialog
          key={dropped.id}
          writer={writer}
          reader={reader}
          mode="move"
          copies={dropped.copies}
          dropOn={dropped.destinationId}
          shown={active}
          returnFocus={actionsRef}
          onClose={() => setDropped(null)}
          onConfirmed={(result, message, undo, move) => {
            if (move) setLastMove({ ...move, ...result });
            onConfirmed?.(result, message, undo);
            if (!stayed.current) return;
            focusAfterWrite.current = actionsRef.current !== null;
            selection.clear();
            selection.closeDetails();
          }}
        />
      )}
      <DragBadge badge={drag.badge} />
    </div>
  );
}
/** What every tile of a Holding's Card Edition draws. */
const copyTile = ({ edition }: LoadedHolding["row"]) => ({
  className: "w-full [&_img]:object-contain",
  title: edition.name,
  name: edition.name,
  setName: edition.set.name,
  // A set with no printed code shows its name on the Names line.
  setCode: edition.set.code || undefined,
  collectorNumber: edition.number,
  variant: edition.finish,
  imageUrl: edition.art,
});
function Failure({
  retry,
  children,
}: {
  retry: () => void;
  children: React.ReactNode;
}) {
  return (
    <div role="alert">
      <p>{children}</p>
      <Button onClick={retry}>Retry</Button>
    </div>
  );
}
function SelectionActions({
  summary,
  saving,
  onMove,
  onRemove,
  onClear,
  onDetails,
  actionsRef,
}: {
  summary: SelectionSummary;
  /** A drop is being saved, so another Move or Removal waits. */
  saving: boolean;
  onMove: () => void;
  onRemove: () => void;
  onClear: () => void;
  onDetails: () => void;
  actionsRef: React.RefObject<HTMLElement | null>;
}) {
  const toast = useToast();
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    actionsRef.current =
      bar.current?.querySelector<HTMLButtonElement>(
        'button[aria-haspopup="menu"]'
      ) ?? null;
    return () => {
      actionsRef.current = null;
    };
  }, [actionsRef]);
  useLayoutEffect(() => {
    const measure = () =>
      toast.setLift(
        "selection",
        (bar.current?.getBoundingClientRect().height ?? 0) + 8
      );
    measure();
    const observer =
      typeof ResizeObserver === "undefined"
        ? null
        : new ResizeObserver(measure);
    if (bar.current) observer?.observe(bar.current);
    return () => {
      observer?.disconnect();
      toast.setLift("selection", 0);
    };
  }, [toast]);
  return (
    <div
      ref={bar}
      aria-label="Selected copies"
      className="fixed bottom-6 left-1/2 z-(--layer-sticky) has-[[aria-expanded=true]]:z-(--layer-modal) box-border flex max-w-[calc(100vw-var(--space-8))] -translate-x-1/2 flex-wrap items-center gap-4 rounded-panel border border-border-strong bg-surface-raised py-2 pl-4 pr-2 text-body text-text phone:inset-x-2 phone:bottom-[calc(var(--layout-tabbar-height)+var(--space-2))] phone:max-w-none phone:translate-x-0 phone:justify-between phone:gap-2 phone:py-1 phone:pl-3 phone:pr-1"
    >
      <p className="m-0 whitespace-nowrap tabular-nums phone:text-meta">
        <strong className="font-semibold">
          {plural(summary.copies, "copy", "copies")} selected
        </strong>
        <span className="text-meta text-text-muted">
          {" "}
          · {plural(summary.editions, "edition", "editions")} ·{" "}
          {plural(summary.locations, "location", "locations")}
        </span>
      </p>
      <span className="hidden phone:contents">
        <Button onClick={onDetails}>Details</Button>
      </span>
      <Menu
        label="Actions"
        trigger="Actions"
        triggerClassName="inline-flex min-h-tap items-center rounded-control border border-border bg-surface-raised px-3 text-control text-text"
        side="above"
        items={[
          { label: "Move…", onSelect: onMove, disabled: saving },
          { label: "Remove…", onSelect: onRemove, disabled: saving },
          { label: "Clear Selection", onSelect: onClear },
        ]}
      />
    </div>
  );
}
