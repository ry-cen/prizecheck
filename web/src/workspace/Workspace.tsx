import { useFirstReadSettled } from "../shell/keptRead";
import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { Camera as CameraIcon, Menu as MenuIcon, Plus } from "lucide-react";
import { useAddToast, type AddedCards } from "../catalog/useAddToast";
import {
  getLocationTree,
  type TreeLocation,
  type TreeNode,
} from "../location_generated";
import { BorrowedDialog } from "../loans/BorrowedDialog";
import { LendOfferDialog } from "../loans/LendOfferDialog";
import { LentOutDialog } from "../loans/LentOutDialog";
import { Button } from "../ui/Button";
import { Dialog } from "../ui/Dialog";
import { useToastClearance } from "../ui/Toast";
import { SearchField } from "../ui/SearchField";
import { PhoneHeaderActions } from "../shell/HeaderActions";
import { openScanner } from "../shell/openScanner";
import { AddCardsGallery } from "./AddCardsGallery";
import { CorrectionsNotice } from "./CorrectionsNotice";
import { CreateLocationDialog } from "./CreateLocationDialog";
import { DeckHeading } from "./DeckHeading";
import { Gallery } from "./Gallery";
import {
  DisplayControls,
  FilterControls,
  FiltersDrawer,
  FiltersDrawerButton,
  FiltersToggle,
  SortControl,
} from "./GalleryControls";
import {
  activeFilterCount,
  borrowedKey,
  holdingKey,
  NO_FILTERS,
  plural,
  queryToParams,
  type DisplayPrefs,
  type GalleryFilters,
  type GalleryQuery,
} from "./galleryModel";
import { useGalleryPrefs, type GalleryPrefs } from "./galleryPrefs";
import { DetailsSheet, Inspector } from "./Inspector";
import type { LendRow } from "./inventoryActionsModel";
import { MoveDialog, RemovalDialog } from "./InventoryDialogs";
import {
  LocationNav,
  type DropTargets,
  type WorkspaceView,
} from "./LocationNav";
import { LocationSettings } from "./LocationSettings";
import { ManageLocations, ManageLocationsButton } from "./ManageLocations";
import { indexLocations, isFolder } from "./locationTree";
import { MOBILE_QUERY, useMediaQuery } from "./media";
import { focusWorkspaceHeading, SelectionBar } from "./SelectionBar";
import {
  selectedBorrowed,
  selectedGroups,
  selectionScope,
} from "./selectionModel";
import { isCollectionIdle } from "./collectionIdle";
import { StaleBanner } from "./StaleBanner";
import { DragBadge, useTileDrag } from "./tileDrag";
import { useUndoToast } from "./UndoToast";
import { useDebouncedValue } from "./useDebouncedValue";
import { useGalleryData } from "./useGalleryData";
import { PendingMoveNotice } from "./PendingMoveNotice";
import { useInventoryActions } from "./useInventoryActions";
import { useOwnedSets } from "./useOwnedSets";
import { useSelection } from "./useSelection";
import { useStaleCollection } from "./useStaleCollection";
import { collectionAddress, collectionHref } from "./workspaceLink";

const FOCUSABLE =
  'button:not(:disabled), a[href], input:not(:disabled), select:not(:disabled), [tabindex]:not([tabindex="-1"])';

type Props = {
  /** The signed-in user; their gallery preferences are stored under it in this browser. */
  userId: string;
  address: string;
  onNavigate: (
    to: string,
    options?: { replace?: boolean; preserveScroll?: boolean; overlay?: boolean }
  ) => void;
  onCloseCard: (to: string) => void;
  /** False while the app shell shows another page. The workspace stays mounted, hidden, and keeps its
   * state; document-level keys are ignored meanwhile, and showing it again checks for changes made on
   * other pages (#162). */
  active: boolean;
  /** Opens a Deck in the deck builder on Decks, from the open Deck's banner (#181). */
  onOpenDeck: (deckId: string) => void;
  /** Opens Collection Import (#226): Import… in the header, and Import from another tracker on an empty Collection. */
  onImport: () => void;
  /** Opens a Loan on the Loans tab (/loans/<id>), from the Lent out list (social network #253). */
  onOpenLoan: (loanId: string) => void;
};

/** The collector workspace (Collection, inside the app shell): the phone header, the Location sidebar
 * (desktop) or drawer (phone), and the gallery area. The shell draws the desktop header and the tabs. */
export function Workspace({
  userId,
  address,
  onNavigate,
  onCloseCard,
  active,
  onOpenDeck,
  onImport,
  onOpenLoan,
}: Props) {
  const [nodes, setNodes] = useState<TreeLocation[]>([]);
  // Copies lent to Friends (#253): the tree's Lent out entry. A mocked tree may leave it out.
  const [lentCopies, setLentCopies] = useState("0");
  const [lentOpen, setLentOpen] = useState(false);
  // Friends' copies in the collector's Locations (#254): the tree's Borrowed entry.
  const [borrowedCopies, setBorrowedCopies] = useState("0");
  // Lend to a Friend… (#258): the selected copies being offered, or null while the dialog is closed.
  const [lending, setLending] = useState<LendRow[] | null>(null);
  const [ownerRevision, setOwnerRevision] = useState<number | null>(null);
  const [treeState, setTreeState] = useState<"loading" | "ready" | "error">(
    "loading"
  );
  const lastAddress = useRef(address);
  if (active) lastAddress.current = address;
  const route = collectionAddress(
    new URL(lastAddress.current, window.location.origin).search
  );
  const view = route.location;
  // The Borrowed list's own address (?borrowed=1): reload, Back, Forward and a pasted link bring it back.
  const borrowedOpen = active && route.borrowed;
  const setView = (next: WorkspaceView) => {
    if (next !== view) onNavigate(collectionHref(next, query));
  };
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [drawerOpen, setDrawerOpen] = useState(false);
  const query = route.query;
  // The Shell owns route/history scroll. Only a collector's local listing controls reset it here;
  // a later gallery read must never overwrite a position the Shell has already restored.
  const resetListingScroll = () => {
    if (active) window.scrollTo(0, 0);
  };
  const setQuery = (next: string) => {
    if (next === query) return;
    if (next.trim() !== query.trim()) resetListingScroll();
    onNavigate(collectionHref(view, next), { replace: true });
  };
  // The create form's preselected parent: undefined while closed, null for Top level.
  const [createFor, setCreateFor] = useState<string | null | undefined>(
    undefined
  );
  // Sort, filter values and display choices are remembered per user; search lives in the address.
  const [prefs, setPrefs] = useGalleryPrefs(userId);
  const changePrefs = (next: GalleryPrefs) => {
    if (
      next.sort !== prefs.sort ||
      JSON.stringify(next.filters) !== JSON.stringify(prefs.filters)
    )
      resetListingScroll();
    setPrefs(next);
  };
  const display = prefs.display;
  const setDisplay = (next: DisplayPrefs) =>
    setPrefs((previous) => ({ ...previous, display: next }));
  const setFilters = (next: GalleryFilters) =>
    changePrefs({ ...prefs, filters: next });
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [filtersDrawerOpen, setFiltersDrawerOpen] = useState(false);
  const marqueeArea = useRef<HTMLElement>(null);
  const filtersOpener = useRef<HTMLButtonElement>(null);
  const closeFiltersDrawer = useCallback(() => setFiltersDrawerOpen(false), []);
  const [manageOpen, setManageOpen] = useState(false);
  // A Location's settings (#292), opened from its gear in the sidebar or the drawer. On a phone it stacks over the
  // open drawer, so closing it can give focus back to the gear inside the drawer.
  const [settingsFor, setSettingsFor] = useState<{
    id: string;
    idPrefix: string;
    path: string;
    parentId: string | null;
  } | null>(null);
  const settingsOpener = useRef<HTMLElement | null>(null);
  // Where focus goes once the settings close or the Location is deleted, and where Collection goes after a delete.
  const [afterDelete, setAfterDelete] = useState<{
    id: string;
    parentId: string | null;
    idPrefix: string;
  } | null>(null);
  const [focusAfter, setFocusAfter] = useState<{
    id: string;
    parentId: string | null;
    idPrefix: string;
  } | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [locationNotice, setLocationNotice] = useState("");
  const [cardNotice, setCardNotice] = useState("");
  // The same line inside the phone drawer: the page behind a modal drawer is inert, so a delete made there is read here.
  const [drawerAnnouncement, setDrawerAnnouncement] = useState("");
  // Add cards (#175): open, and the Location it adds to (null: its picker chooses).
  const [adding, setAdding] = useState<{ fixed: string | null } | null>(null);
  const addOpener = useRef<HTMLButtonElement>(null);
  const dockRef = useRef<HTMLDivElement>(null);
  const drawerOpener = useRef<HTMLButtonElement>(null);
  // Each Edition's Storage Leaves as the inspector read them, per owner revision (#164).
  const ownedTotals: Parameters<typeof Inspector>[0]["ownedTotals"] = useRef(
    new Map()
  ).current;

  // Reloads can overlap (Reload, an action, Manage locations); only the newest one's answer lands,
  // so an older tree never replaces a newer one.
  const treeGeneration = useRef(0);
  // `mayLand`, for the return refresh: asked once the answer is in, and when it says no the tree on screen stays.
  const readTree = useCallback(async (mayLand?: () => boolean) => {
    const generation = ++treeGeneration.current;
    setTreeState("loading");
    try {
      const result = await getLocationTree();
      if (generation !== treeGeneration.current) return;
      if (mayLand && !mayLand()) {
        setTreeState("ready");
        return;
      }
      setNodes(result.locations);
      setLentCopies(result.lent_copies ?? "0");
      setBorrowedCopies(result.borrowed_copies ?? "0");
      setOwnerRevision(result.owner_revision);
      setTreeState("ready");
    } catch {
      if (generation !== treeGeneration.current) return;
      // A background refresh that fails leaves the tree on screen, and the banner, rather than an error page.
      setTreeState(mayLand ? "ready" : "error");
    }
  }, []);
  const loadTree = useCallback(() => readTree(), [readTree]);
  useEffect(() => {
    void loadTree();
  }, [loadTree]);

  const index = useMemo(() => indexLocations(nodes), [nodes]);
  const chosen = view === "all" ? undefined : index.byId.get(view);
  // Only a Storage Leaf or Deck opens. A Location that disappeared from the tree, or became a folder (Add child,
  // a nesting move, another tab), falls back to All owned; the gallery can't list a folder.
  const current = chosen && !isFolder(chosen) ? chosen : undefined;
  const heading = current?.name ?? "All owned";
  // A Location link the tree hasn't shown yet (the first read is out or failed, or a missing id waits on the second
  // read that confirms it): Add cards waits, so it opens set to that Location rather than with the picker. A Location
  // that is really gone falls back to All owned, where Add cards opens with the picker as usual.
  const locationUnresolved = view !== "all" && !current;
  const galleryView: WorkspaceView = current ? view : "all";
  // Typing settles for 250 ms before the gallery reloads. The selection scope ignores `sort`, so
  // sorting keeps the selection and search or filter changes clear it.
  const searchText = useDebouncedValue(query, 250);
  const galleryQuery: GalleryQuery = {
    view: galleryView,
    search: searchText,
    filters: prefs.filters,
    sort: prefs.sort,
  };
  const gallery = useGalleryData(galleryQuery, ownerRevision);
  useFirstReadSettled(
    treeState === "error" ||
      (treeState === "ready" && gallery.status !== "loading")
  );
  const galleryKey = JSON.stringify(queryToParams(galleryQuery));
  const sets = useOwnedSets(galleryView, gallery.ownerRevision);
  const narrowed =
    searchText.trim() !== "" || activeFilterCount(prefs.filters) > 0;
  const mobile = useMediaQuery(MOBILE_QUERY);
  // The toast host and the bars under it stand over the page: the last row scrolls clear of them (a phone's shell
  // clears them itself, and this page's own bottom padding adds to that).
  const toastClearance = useToastClearance();
  // The card keys the desktop inspector wrote to the address. A missing card whose key it wrote is the
  // collector's own action (a Move, an Inventory Removal) and is dropped without a notice.
  const inspectedInUrl = useRef<string | null>(null);
  // The desktop aside's Move… and Remove… use the sheet's flow for the copy the aside shows. `asideAction`
  // marks that case: the aside is not a sheet, so completion has no sheet to close. `asideRouted` marks a copy
  // that only the address names (nothing selected), and `keepAsideCard` is true while Cancel restores that
  // empty selection, which must not drop the copy from the address. `asideReturn` is the opener to refocus
  // after Cancel.
  const asideAction = useRef(false);
  const asideRouted = useRef(false);
  const keepAsideCard = useRef(false);
  const asideReturn = useRef<HTMLButtonElement | null>(null);
  // A Move that leaves copies of the card behind keeps the desktop aside open on it: the card the Move was started
  // from, until the Move's dialog has closed. A phone's sheet closes after a Move, as it always has.
  const keepCard = useRef<{ key: string; ordinal: number } | null>(null);
  const moveFallback = useRef<{ key: string; revision: number | null } | null>(
    null
  );
  const selection = useSelection({
    holdings: gallery.holdings,
    byKey: gallery.byKey,
    status: gallery.status,
    routeDetails: route.card
      ? {
          key: route.card,
          ordinal: Number.isSafeInteger(route.copy) ? route.copy : 0,
        }
      : null,
    onDetails: (card) => {
      const next = collectionHref(
        view,
        query,
        card?.holding.key,
        card?.ordinal
      );
      if (!active || next === address) return;
      setCardNotice("");
      if (card === null) onCloseCard(next);
      else onNavigate(next, { preserveScroll: true, overlay: true });
    },
    // The desktop inspector is a side panel: its address writes replace the entry and never add one.
    onInspect: (card) => {
      if (!active || mobile) return;
      if (card === null && keepAsideCard.current) return;
      const kept = card === null ? keepCard.current : null;
      const shown = card ?? kept;
      const key = card?.holding.key ?? kept?.key;
      const next = collectionHref(view, query, key, shown?.ordinal);
      // The address may already name the card (a reloaded page): it is still this Move that owns it.
      if (kept) inspectedInUrl.current = kept.key;
      if (next === address) return;
      if (key) inspectedInUrl.current = key;
      onNavigate(next, { replace: true, preserveScroll: true });
    },
    scope: selectionScope({ ...galleryQuery, search: searchText.trim() }),
    mobile,
    active,
  });
  const previousMobile = useRef(mobile);
  const pendingInspectorResync = useRef(false);
  useEffect(() => {
    if (mobile) pendingInspectorResync.current = false;
    else if (previousMobile.current) pendingInspectorResync.current = true;
    previousMobile.current = mobile;
    // Collection stays mounted across tabs. Keep a hidden desktop transition pending until it is shown.
    if (!active || !pendingInspectorResync.current) return;
    pendingInspectorResync.current = false;
    if (!selection.inspected) return;
    const card = selection.inspected;
    const next = collectionHref(view, query, card.holding.key, card.ordinal);
    if (next === address) return;
    inspectedInUrl.current = card.holding.key;
    onNavigate(next, { replace: true, preserveScroll: true });
  }, [active, mobile, selection.inspected, view, query, address, onNavigate]);
  // Narrowing to the phone layout must not open the details sheet for a card only the desktop inspector wrote.
  useEffect(() => {
    if (!active || !mobile || inspectedInUrl.current === null) return;
    if (route.card !== inspectedInUrl.current) return;
    inspectedInUrl.current = null;
    onNavigate(collectionHref(view, query), {
      replace: true,
      preserveScroll: true,
    });
  }, [active, mobile, route.card, view, query]);
  useEffect(() => {
    // Validate only the complete listing for the addressed Location and settled search.
    if (
      !active ||
      treeState !== "ready" ||
      gallery.status !== "ready" ||
      view !== galleryView ||
      query !== searchText
    )
      return;
    const params = new URL(address, window.location.origin).searchParams;
    const hasCopy = params.has("copy");
    const holding = route.card ? gallery.byKey.get(route.card) : undefined;
    // Forget what the inspector wrote once the address no longer names that card.
    if (route.card !== inspectedInUrl.current) inspectedInUrl.current = null;
    // A Move's follow-up: the source Holding wins while it has copies once the listing is read again (its owner
    // revision is new); the old listing still holds it, so only then is the fallback dropped.
    const moved = moveFallback.current;
    if (moved && holding && gallery.ownerRevision !== moved.revision)
      moveFallback.current = null;
    if (params.has("card") && !holding) {
      if (!mobile && route.card && route.card === inspectedInUrl.current) {
        // The inspected card left the listing (a Move or a removal): that is the collector's own action. The
        // moved copies' new Holding takes its place when this view still lists it.
        moveFallback.current = null;
        if (moved && gallery.byKey.has(moved.key)) {
          inspectedInUrl.current = moved.key;
          onNavigate(collectionHref(view, query, moved.key), {
            replace: true,
            preserveScroll: true,
          });
          return;
        }
        inspectedInUrl.current = null;
        onNavigate(collectionHref(view, query), {
          replace: true,
          preserveScroll: true,
        });
        return;
      }
      setCardNotice("This card is unavailable here. Showing your cards.");
      onCloseCard(collectionHref(view, query));
    } else if (
      hasCopy &&
      (!holding ||
        !Number.isSafeInteger(route.copy) ||
        route.copy < 0 ||
        route.copy >= holding.copies)
    ) {
      setCardNotice(
        holding
          ? "This copy is unavailable. Showing the first copy."
          : "This card link is incomplete. Showing your cards."
      );
      if (holding)
        onNavigate(collectionHref(view, query, route.card!), {
          replace: true,
          preserveScroll: true,
          overlay: true,
        });
      else onCloseCard(collectionHref(view, query));
    }
  }, [
    active,
    treeState,
    gallery.status,
    gallery.byKey,
    galleryView,
    view,
    query,
    searchText,
    address,
  ]);
  // Browser Back or Forward can hide Collection while an overlay is open (it stays mounted, hidden), which
  // would leave a modal or a scroll lock over the page now shown. Leaving closes them all.
  const { closeDetails } = selection;
  useEffect(() => {
    if (active) return;
    setDrawerOpen(false);
    setFiltersDrawerOpen(false);
    closeDetails();
    setCreateFor(undefined);
    setManageOpen(false);
    setSettingsFor(null);
    setAdding(null);
    setLentOpen(false);
    setLending(null);
  }, [active, closeDetails]);
  // Ticket 107: Move, Inventory Removal and Undo, and the desktop tile drag.
  const actions = useInventoryActions({
    active,
    userId,
    selection,
    holdings: gallery.holdings,
    byKey: gallery.byKey,
    status: gallery.status,
    index,
    reloadGallery: gallery.reload,
    reloadTree: loadTree,
  });
  // A sheet shortcut temporarily selects exactly its tile. Cancellation restores the selection;
  // success follows the existing action flow (clear selection and close the details sheet).
  const sheetAction = useRef<(() => void) | null>(null);
  const sheetActionOpener = useRef<HTMLButtonElement | null>(null);
  const sheetActionCard = useRef<typeof selection.details>(null);
  const [sheetActionDone, setSheetActionDone] = useState(false);
  // A sheet or aside action ends on Cancel, Escape, success or failure of the dialog: nothing of it may
  // outlive that, or a later selection-bar dialog would act on the stale opener.
  function endSheetAction() {
    sheetAction.current = null;
    sheetActionOpener.current = null;
    sheetActionCard.current = null;
    asideAction.current = false;
    asideRouted.current = false;
    keepAsideCard.current = false;
  }
  function openSheetAction(kind: "move" | "remove", opener: HTMLButtonElement) {
    const subject = selection.details ?? (mobile ? null : selection.inspected);
    if (!subject || actions.busy || actions.dialog) return;
    // The desktop aside doesn't offer these while several copies are selected; the selection bar does.
    if (selection.details === null && selection.summary.copies > 1) return;
    if (kind === "remove" && subject.holding.borrowed) return;
    asideReturn.current = null;
    asideAction.current = selection.details === null;
    asideRouted.current = asideAction.current && selection.selected.size === 0;
    sheetActionOpener.current = opener;
    sheetActionCard.current = subject;
    sheetAction.current = selection.selectForAction(subject);
    if (kind === "move") actions.openMove();
    else actions.openRemoval();
  }
  // The Move is about to run: when copies of the card shown remain in its Location afterwards, its details stay.
  function keepDetailsAfter(destinationId: string) {
    keepCard.current = null;
    if (mobile) return;
    const subject = sheetActionCard.current ?? selection.inspected;
    if (!subject) return;
    keepCard.current = { key: subject.holding.key, ordinal: 0 };
    // Once the listing is read again: the source Holding while it has copies, else the destination's, when this
    // view lists it (All owned does, a Location doesn't).
    moveFallback.current = {
      key: subject.holding.borrowed
        ? borrowedKey(
            subject.holding.borrowed.loanId,
            destinationId,
            subject.holding.holding.edition_id
          )
        : holdingKey(destinationId, subject.holding.holding.edition_id),
      revision: gallery.ownerRevision,
    };
  }
  function confirmMove(destinationId: string) {
    keepDetailsAfter(destinationId);
    actions.confirmMove(destinationId);
  }
  function cancelInventoryDialog(forced = false) {
    if (actions.busy && !forced) return;
    keepCard.current = null;
    moveFallback.current = null;
    actions.closeDialog(forced);
    const restore = sheetAction.current;
    // Only a sheet or aside action restores a selection or returns focus; a selection-bar dialog has
    // neither and leaves focus to the actions hook (Actions).
    const aside = restore !== null && asideAction.current;
    keepAsideCard.current = aside && asideRouted.current;
    if (aside) asideReturn.current = sheetActionOpener.current;
    restore?.();
    endSheetAction();
  }
  useEffect(() => {
    if (actions.dialog) return;
    keepCard.current = null;
    if (!sheetAction.current) return;
    // Completion must schedule a commit even if the reload already removed the routed details.
    setSheetActionDone(true);
    if (!asideAction.current) selection.closeDetails();
    endSheetAction();
  }, [actions.dialog, selection.closeDetails]);
  // Cancelling from the aside puts focus back on the button that opened the dialog. The actions hook
  // sends it to the selection bar's Actions button when a dialog closes, so this runs after that effect.
  useEffect(() => {
    const opener = asideReturn.current;
    if (actions.dialog || !opener) return;
    asideReturn.current = null;
    if (opener.isConnected) opener.focus({ preventScroll: true });
  }, [actions.dialog]);
  useLayoutEffect(() => {
    if (!sheetActionDone || selection.details) return;
    setSheetActionDone(false);
    if (active) focusWorkspaceHeading();
  }, [sheetActionDone, selection.details, active]);

  // A reload temporarily removes the routed card. Keep its existing sheet mounted underneath
  // its action so remounting a native dialog cannot take the top layer or focus from Move.
  // Back and breakpoint changes still remove the sheet immediately.
  const sheetCard =
    selection.details ??
    (mobile &&
    actions.dialog &&
    sheetAction.current &&
    route.card === sheetActionCard.current?.holding.key
      ? sheetActionCard.current
      : null);

  // Lend to a Friend… (#258) closing: its Dialog gives focus back to Actions, but an offer that went out cleared the
  // selection, and Actions with it, so the workspace heading takes focus then rather than the page.
  const lendingOpen = active && lending !== null;
  const wasLending = useRef(lendingOpen);
  useLayoutEffect(() => {
    if (
      wasLending.current &&
      !lendingOpen &&
      active &&
      !actions.actionsButton.current?.isConnected
    )
      focusWorkspaceHeading();
    wasLending.current = lendingOpen;
  }, [lendingOpen, active, actions.actionsButton]);
  const drag = useTileDrag({
    enabled: !mobile && !actions.busy,
    index,
    selection,
    onDrop: actions.dropMove,
  });
  // Ticket 113: the stale-collection banner. Changes made elsewhere show a banner with Reload. The one refresh
  // by itself: Collection shown again from another page of the app, idle, reads the tiles and the tree quietly.
  const idle = isCollectionIdle({
    selectedCopies: selection.selected.size,
    working: actions.busy,
    dragging: drag.badge !== null,
    actionDialogOpen: actions.dialog !== null,
    pendingCommand: actions.pending !== null,
    detailsOpen: selection.details !== null,
    overlayOpen:
      drawerOpen ||
      filtersDrawerOpen ||
      createFor !== undefined ||
      manageOpen ||
      settingsFor !== null ||
      adding !== null ||
      lentOpen ||
      borrowedOpen ||
      lending !== null,
  });
  const staleness = useStaleCollection({
    userId,
    galleryRevision: gallery.ownerRevision,
    // A quiet re-read keeps the old tiles "ready"; their revision is not settled until the answer lands.
    galleryStatus: gallery.refreshing ? "loading" : gallery.status,
    byKey: gallery.byKey,
    galleryKey,
    reloadGallery: gallery.reload,
    treeRevision: ownerRevision,
    treeReady: treeState === "ready",
    reloadTree: loadTree,
    selected: selection.selected,
    clearSelection: actions.clearSelection,
    busy: actions.busy,
    active,
    idle,
    refreshGallery: gallery.refresh,
    refreshTree: readTree,
  });
  // Inspector totals are cached per owner revision ("<revision>:<edition>"). Older revisions' entries can't be
  // asked for again, so drop them whenever the gallery reads a new revision.
  useEffect(() => {
    const revision = gallery.ownerRevision;
    if (revision === null) return;
    const prefix = `${revision}:`;
    for (const key of ownedTotals.keys())
      if (!key.startsWith(prefix)) ownedTotals.delete(key);
  }, [gallery.ownerRevision, ownedTotals]);
  // Add cards opened from a Storage Leaf or Deck adds to it. When that Location is gone or became a folder (another
  // tab), Add cards stays open with its queue and asks for another Location, and never goes back to the old one by
  // itself if it becomes a leaf again.
  useEffect(() => {
    if (adding?.fixed && current?.id !== adding.fixed)
      setAdding({ fixed: null });
  }, [adding, current]);
  // Add cards is disabled while its Location link is unresolved, and a disabled button can't hold focus. Closing Add
  // cards into a Location the tree hasn't shown yet (one the dialog's own picker found, made in another tab), or a
  // tree read that disables Add cards while it has focus, would leave focus on the page itself; it goes to the
  // heading instead. An enabled Add cards gets focus back from the dialog as usual.
  const addingOpen = active && adding !== null;
  const addingWasOpen = useRef(false);
  const addOpenerFocused = useRef(false);
  useLayoutEffect(() => {
    const closed = addingWasOpen.current && !addingOpen;
    addingWasOpen.current = addingOpen;
    const opener = addOpener.current;
    if (active && !addingOpen) {
      const focus = document.activeElement;
      const lost =
        !focus ||
        focus === document.body ||
        (focus === opener && opener.disabled);
      if (lost && (closed || (addOpenerFocused.current && opener?.disabled)))
        focusWorkspaceHeading();
    }
    // React dispatches no focus events during a commit, so a focus the dialog gave back as it closed is read here.
    addOpenerFocused.current = !!opener && document.activeElement === opener;
  }, [active, addingOpen, locationUnresolved]);
  const locationPath = useCallback(
    (id: string) => (index.byId.has(id) ? index.path(id) : undefined),
    [index]
  );
  const locationName = useCallback(
    (id: string) => index.byId.get(id)?.name,
    [index]
  );
  // Add N cards closes Add cards and leaves the collector in the Location the cards went to, with its folders open,
  // and Collection's toast offers Undo. The popup's Add N inside it leaves it open.
  const popupAddToast = useAddToast({
    shown: active,
    onUndone: () => {
      gallery.reload();
      void loadTree();
    },
  });
  const addedCards = (added: AddedCards) => {
    if (added.from === "bar") {
      setAdding(null);
      setExpanded(
        (previous) =>
          new Set([...previous, ...index.ancestors(added.locationId)])
      );
      setView(added.locationId);
    }
    return actions.added(
      added,
      added.from === "popup" ? popupAddToast : undefined
    );
  };
  // The Location whose miss is being confirmed by a second tree read. It is kept through a failed read, so Retry
  // finishes the same check, and cleared once that Location shows or the address moves to another view, so every
  // later miss is confirmed again before the address falls back to All owned.
  const linkReloaded = useRef<string | null>(null);
  // Expand ancestors after a deep link loads; an unavailable Location stays safe and explains the fallback.
  useEffect(() => {
    if (linkReloaded.current !== view) linkReloaded.current = null;
    if (!active || treeState !== "ready" || view === "all") return;
    const node = index.byId.get(view);
    if (!node && linkReloaded.current !== view) {
      linkReloaded.current = view;
      void loadTree();
      return;
    }
    if (!node || isFolder(node)) {
      setLocationNotice("This Location is unavailable. Showing All owned.");
      onNavigate(collectionHref("all", query), { replace: true });
      return;
    }
    linkReloaded.current = null;
    setExpanded((previous) => new Set([...previous, ...index.ancestors(view)]));
  }, [active, index, treeState, view]);

  function toggleFolder(id: string) {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }
  function choose(next: WorkspaceView) {
    setLocationNotice("");
    setView(next);
    setDrawerOpen(false);
  }
  function openCreate(parentId: string | null) {
    setDrawerOpen(false);
    setCreateFor(parentId);
  }
  function openManage() {
    setDrawerOpen(false);
    setManageOpen(true);
  }
  // Select the new Location with its ancestor path expanded. The parent was a leaf or a folder
  // before, so its own ancestors are already in the index; the reload adds the new node.
  async function created(location: TreeNode) {
    const parentId = location.parent_id;
    if (parentId)
      setExpanded(
        (previous) =>
          new Set([...previous, parentId, ...index.ancestors(parentId)])
      );
    await loadTree();
    setView(location.id);
    setCreateFor(undefined);
  }

  // The drawer only exists on mobile; widening the window closes it.
  useEffect(() => {
    if (!drawerOpen) return;
    const media = window.matchMedia(MOBILE_QUERY);
    const onChange = () => {
      if (!media.matches) {
        setDrawerOpen(false);
        // Settings opened over the drawer close in the same commit, so the scroll lock is restored in order.
        setSettingsFor((open) => (open?.idPrefix === "drawer" ? null : open));
      }
    };
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, [drawerOpen]);

  // A Location's settings (#292). The drawer stays open behind them on a phone.
  function openSettings(id: string, opener: HTMLElement, idPrefix: string) {
    settingsOpener.current = opener;
    setAnnouncement("");
    setDrawerAnnouncement("");
    setSettingsFor({
      id,
      idPrefix,
      path: index.path(id),
      parentId: index.byId.get(id)?.parent_id ?? null,
    });
  }
  function closeSettings() {
    if (settingsFor)
      setFocusAfter({
        id: settingsFor.id,
        parentId: settingsFor.parentId,
        idPrefix: settingsFor.idPrefix,
      });
    setSettingsFor(null);
  }
  function settingsDeleted(deleted: {
    id: string;
    parentId: string | null;
    path: string;
  }) {
    const idPrefix = settingsFor?.idPrefix ?? "sidebar";
    const text = `Deleted ${deleted.path}.`;
    setAnnouncement(idPrefix === "drawer" ? "" : text);
    setDrawerAnnouncement(idPrefix === "drawer" ? text : "");
    setAfterDelete({
      id: deleted.id,
      parentId: deleted.parentId,
      idPrefix,
    });
    setSettingsFor(null);
  }
  // While the settings are open, the Location's row stays revealed, even after a Move into a collapsed folder.
  useEffect(() => {
    if (!settingsFor || !index.byId.has(settingsFor.id)) return;
    const ancestors = index.ancestors(settingsFor.id);
    setExpanded((previous) =>
      ancestors.every((id) => previous.has(id))
        ? previous
        : new Set([...previous, ...ancestors])
    );
  }, [settingsFor, index]);
  // After a delete (the tree is already read again): the open Location's parent opens, unless it is a folder,
  // and then Collection shows All owned. The parent's ancestors stay expanded so its row shows.
  useEffect(() => {
    if (!afterDelete) return;
    const { id, parentId, idPrefix } = afterDelete;
    setAfterDelete(null);
    const parent = parentId ? index.byId.get(parentId) : undefined;
    if (view === id) setView(parent && !isFolder(parent) ? parent.id : "all");
    if (parent) {
      const ancestors = index.ancestors(parent.id);
      setExpanded((previous) => new Set([...previous, ...ancestors]));
    }
    setFocusAfter({ id, parentId, idPrefix });
  }, [afterDelete, index, view]);
  // Focus after the settings close: the Location's gear, or when it is gone the nearest shown ancestor row, or
  // else the tree's All owned row. Lookups are by the tree they were opened from; the other tree is hidden.
  useEffect(() => {
    if (!focusAfter) return;
    const { id, idPrefix } = focusAfter;
    setFocusAfter(null);
    const shown = (elementId: string) => {
      const element = document.getElementById(elementId);
      return element && element.getClientRects().length > 0 ? element : null;
    };
    const parentId = index.byId.get(id)?.parent_id ?? focusAfter.parentId;
    const rows =
      parentId && index.byId.has(parentId)
        ? [parentId, ...index.ancestors(parentId)]
        : [];
    (
      shown(`${idPrefix}-settings-${id}`) ??
      rows.map((row) => shown(`${idPrefix}-row-${row}`)).find(Boolean) ??
      shown(`${idPrefix}-all`) ??
      shown(`${idPrefix === "drawer" ? "sidebar" : "drawer"}-all`)
    )?.focus();
  }, [focusAfter, index]);

  const search = (
    <SearchField
      label="Search cards"
      placeholder={mobile ? "Search cards" : "Search your cards…"}
      autoComplete="off"
      maxLength={120}
      value={query}
      onChange={(event) => setQuery(event.target.value)}
    />
  );
  // The + beside the Locations heading (sidebar) or atop the drawer, then the Manage locations gear.
  const locationTools = (
    <>
      <Button
        variant="quiet"
        icon={Plus}
        label="Add location"
        title="Add top-level location"
        onClick={() => openCreate(null)}
      />
      <ManageLocationsButton onClick={openManage} />
    </>
  );

  const tree = (idPrefix: string, drop?: DropTargets | null) =>
    treeState === "error" ? (
      <div
        className="mx-3 flex flex-col items-start gap-2 text-meta text-text-muted"
        role="alert"
      >
        <p className="m-0">Locations are temporarily unavailable.</p>
        <Button onClick={() => void loadTree()}>Retry</Button>
      </div>
    ) : treeState === "loading" && ownerRevision === null ? (
      <p className="mx-3 my-0 text-meta text-text-muted" role="status">
        Loading locations…
      </p>
    ) : (
      <LocationNav
        index={index}
        view={galleryView}
        expanded={expanded}
        onToggle={toggleFolder}
        hrefFor={(next) => collectionHref(next, query)}
        onChoose={choose}
        idPrefix={idPrefix}
        onAddChild={openCreate}
        onOpenSettings={(id, opener) => openSettings(id, opener, idPrefix)}
        drop={drop}
        touch={idPrefix === "drawer"}
        lent={{
          copies: lentCopies,
          onOpen: () => {
            setDrawerOpen(false);
            setLentOpen(true);
          },
        }}
        borrowed={{
          copies: borrowedCopies,
          onOpen: () => {
            setDrawerOpen(false);
            onNavigate(collectionHref(view, query, undefined, 0, true), {
              overlay: true,
              preserveScroll: true,
            });
          },
        }}
      />
    );

  // Ticket 107's toast on the kit's toast host (#165). It shows only while Collection is the shown page;
  // kit dialogs, the Filters & display drawer among them, make it inert themselves (#166).
  const undoToast = useUndoToast({
    hostNotice: actions.hostNotice,
    onSuperseded: actions.superseded,
    toast: actions.toast,
    busy: actions.busy,
    shown: active,
    onUndo: actions.undo,
    onDismiss: actions.dismiss,
    onClose: actions.closeToast,
  });

  // The skip link past the cards: focus the toast's first usable button (Undo), or else the selection
  // bar's first visible control. #107 sends focus to the heading after a Move, which is otherwise a Tab
  // through every tile away.
  function focusDock() {
    if (undoToast.focus()) return;
    const target = Array.from(
      dockRef.current?.querySelectorAll<HTMLElement>(FOCUSABLE) ?? []
    ).find((element) => element.getClientRects().length > 0);
    target?.focus();
  }
  const dockHasControls =
    active && (undoToast.shown || selection.summary.copies > 0);

  return (
    // Collection's own root (#166 retired the workspace CSS root and the old .legacy wrapper): the kit's body type
    // (14 px at the tokens' line height) on the theme background, and border-box sizing for everything inside,
    // as the workspace CSS gave it (Preflight does the same since #184).
    <div
      data-collection-page=""
      data-phone-search-header={active ? "" : undefined}
      className="box-border min-h-[calc(100dvh-var(--layout-header-height))] bg-bg font-sans text-body leading-(--line-height) text-text scheme-dark [&_*]:box-border"
    >
      {cardNotice && !(active && selection.details) && (
        <p role="status" className="px-4 py-2">
          {cardNotice}
        </p>
      )}
      {locationNotice && (
        <p role="status" className="px-4 py-2">
          {locationNotice}
        </p>
      )}
      <p className="sr-only" role="status" data-testid="location-announcement">
        {announcement}
      </p>
      {/* Reserve two rows from the first render: the phone controls stay reachable and Search never competes
          with them for width. The fixed height also keeps the gallery stable while its data arrives. */}
      <header className="box-border hidden h-[calc(2*var(--layout-header-height))] grid-rows-2 items-center border-b border-border phone:grid collection-pinned:sticky collection-pinned:top-0 collection-pinned:z-(--layer-sticky) collection-pinned:bg-bg">
        <div className="flex min-w-0 items-center">
          <Button
            ref={drawerOpener}
            variant="quiet"
            icon={MenuIcon}
            label="Open locations"
            className="shrink-0"
            aria-haspopup="dialog"
            aria-expanded={drawerOpen}
            onClick={() => setDrawerOpen(true)}
          />
          <span className="sr-only">Collection</span>
          <FiltersDrawerButton
            ref={filtersOpener}
            filters={prefs.filters}
            open={filtersDrawerOpen}
            onOpen={() => setFiltersDrawerOpen(true)}
          />
          <div className="ml-auto flex shrink-0 items-center gap-0 [&>div]:gap-0">
            <Button
              variant="quiet"
              icon={CameraIcon}
              label="Scan cards"
              onClick={openScanner}
            />
            <PhoneHeaderActions />
          </div>
        </div>
        <div className="min-w-0 px-4">{search}</div>
      </header>
      <div className="grid min-h-[calc(100dvh-var(--layout-header-height))] grid-cols-[var(--layout-sidebar-width)_minmax(0,1fr)] phone:block phone:min-h-[calc(100dvh-2*var(--layout-header-height))]">
        <aside
          className="box-border min-w-0 border-r border-border px-4 py-7 phone:hidden"
          aria-label="Sidebar"
        >
          <div className="mr-2 mb-4 ml-3 flex items-center justify-between gap-2">
            <h2 className="m-0 text-micro font-semibold tracking-[1.7px] text-text-subtle uppercase">
              Locations
            </h2>
            <span className="flex items-center gap-1">{locationTools}</span>
          </div>
          {tree("sidebar", drag.drop)}
        </aside>
        {/* The gallery area takes the remaining height (ticket 105: empty space below it starts a
            marquee). The bottom padding on a phone keeps the selection strip off the last row. */}
        <main
          ref={marqueeArea}
          className="box-border flex min-w-0 flex-col select-none px-(--layout-gutter) pt-7 pb-[max(calc(12*var(--spacing)),calc(var(--ws-toast-clearance)+var(--space-6)+var(--space-4)))] phone:pt-5 phone:pb-24"
          style={
            { "--ws-toast-clearance": `${toastClearance}px` } as CSSProperties
          }
          aria-labelledby="ws-heading"
        >
          <div
            data-no-marquee
            className="mb-5 flex items-baseline gap-4 phone:flex-wrap phone:gap-y-2"
          >
            <h1
              id="ws-heading"
              className="m-0 text-display font-[550] tracking-[-0.5px] wrap-anywhere"
            >
              {heading}
            </h1>
            {gallery.totals && (
              <p className="m-0 text-meta text-text-subtle tabular-nums">
                {plural(
                  gallery.totals.copies,
                  narrowed ? "matching copy" : "copy",
                  narrowed ? "matching copies" : "copies"
                )}{" "}
                ·{" "}
                {plural(
                  gallery.totals.editions,
                  narrowed ? "matching edition" : "edition",
                  narrowed ? "matching editions" : "editions"
                )}
                {gallery.totals.lent > 0 &&
                  ` · ${gallery.totals.lent} lent out`}
                {gallery.totals.borrowed > 0 &&
                  ` · ${gallery.totals.borrowed} borrowed`}
              </p>
            )}
            {/* The actions wrap as one group, and on a phone they always take their own row, so the totals
                arriving after each listing loads never move a button under a finger. */}
            <div className="ml-auto flex items-center gap-4 self-center phone:basis-full phone:flex-wrap phone:justify-start phone:gap-2">
              <Button
                ref={addOpener}
                aria-haspopup="dialog"
                disabled={locationUnresolved}
                onFocus={() => {
                  addOpenerFocused.current = true;
                }}
                onBlur={(event) => {
                  // A blur from being disabled still counts as holding focus; the effect above moves it on.
                  if (!event.currentTarget.disabled)
                    addOpenerFocused.current = false;
                }}
                onClick={() => setAdding({ fixed: current?.id ?? null })}
              >
                Add cards
              </Button>
              <Button onClick={openScanner}>Scan cards</Button>
              <Button onClick={onImport}>Import…</Button>
              {/* Mobile Select mode's toggle, on a phone only. */}
              <span className="hidden phone:flex">
                <Button
                  aria-pressed={selection.selectMode}
                  onClick={() => selection.setSelectMode(!selection.selectMode)}
                >
                  Select
                </Button>
              </span>
            </div>
          </div>
          {current?.kind === "deck" && (
            <DeckHeading
              key={current.id}
              deckId={current.id}
              inventoryRevision={gallery.ownerRevision}
              onOpenDeck={onOpenDeck}
            />
          )}
          {/* Desktop toolbar: Search and Filters on the left; Sort, Card size, Names and Prices pushed
              right, all at the kit's control height. Narrow desktop widths wrap the right group. */}
          <div
            data-no-marquee
            className="flex flex-wrap items-center gap-2 phone:hidden"
          >
            <div className="max-w-105 min-w-0 flex-[1_1_180px]">{search}</div>
            <FiltersToggle
              filters={prefs.filters}
              open={filtersOpen}
              onToggle={() => setFiltersOpen((open) => !open)}
            />
            <div className="ml-auto flex items-center gap-2">
              <SortControl
                sort={prefs.sort}
                onChange={(sort) => changePrefs({ ...prefs, sort })}
              />
              <DisplayControls display={display} onChange={setDisplay} />
            </div>
          </div>
          {filtersOpen && (
            <section
              id="ws-filter-panel"
              className="mt-3 box-border rounded-panel border border-border bg-surface px-4 py-3 phone:hidden"
              aria-label="Card filters"
            >
              <FilterControls
                filters={prefs.filters}
                sets={sets}
                onChange={setFilters}
              />
            </section>
          )}
          <StaleBanner
            active={active}
            stale={staleness.stale}
            note={staleness.note}
            busy={actions.busy}
            onReload={staleness.reload}
            onDismissNote={staleness.dismissNote}
          />
          <CorrectionsNotice
            holdings={gallery.holdings}
            status={gallery.status}
            galleryKey={galleryKey}
            ownerRevision={gallery.ownerRevision}
            catalogRevision={gallery.catalogRevision}
            onChanged={async () => {
              gallery.reload();
              await loadTree();
            }}
          />
          {dockHasControls && (
            // Ticket 114: hidden above the viewport until focused, like the shell's skip link.
            <a
              className="fixed top-2 left-2 z-(--layer-modal) box-border inline-flex min-h-tap -translate-y-[calc(100%+var(--space-4))] items-center rounded-control border border-control-outline bg-surface-raised px-3 py-2 text-body font-semibold text-text no-underline focus:translate-y-0"
              href={selection.summary.copies > 0 ? "#ws-dock" : "#app-toasts"}
              onClick={(event) => {
                event.preventDefault();
                focusDock();
              }}
            >
              Skip to selection actions and Undo
            </a>
          )}
          {/* The gallery and the inspector column, which keeps its width while idle. */}
          <div className="grid flex-[1_0_auto] grid-cols-[minmax(0,1fr)_var(--layout-inspector-width)] gap-7 compact:grid-cols-[minmax(0,1fr)_var(--layout-inspector-width-compact)] compact:gap-5 phone:block">
            <Gallery
              marqueeArea={marqueeArea}
              data={gallery}
              display={display}
              caption={galleryView === "all"}
              locationName={locationName}
              emptyMessage={
                narrowed
                  ? "No copies match your search or filters."
                  : galleryView === "all"
                    ? "Your Collection has no cards yet."
                    : "This Location has no cards."
              }
              emptyAction={
                narrowed ? (
                  <Button
                    onClick={() => {
                      setQuery("");
                      setFilters(NO_FILTERS);
                    }}
                  >
                    Clear search and filters
                  </Button>
                ) : galleryView === "all" ? (
                  <Button onClick={onImport}>
                    Import from another tracker
                  </Button>
                ) : undefined
              }
              onRetry={gallery.reload}
              onSelectionActions={() => actions.actionsButton.current?.focus()}
              selected={selection.selected}
              selectMode={selection.selectMode}
              onTile={selection.activate}
              onMarquee={selection.marquee}
              onTilePointerDown={drag.start}
            />
            <div data-no-marquee>
              <Inspector
                card={selection.inspected}
                locationPath={locationPath}
                ownerRevision={gallery.ownerRevision}
                ownedTotals={ownedTotals}
                onMove={(opener) => openSheetAction("move", opener)}
                onRemove={(opener) => openSheetAction("remove", opener)}
                actionsDisabled={actions.busy}
                actionsHidden={selection.summary.copies > 1}
              />
            </div>
          </div>
        </main>
      </div>
      {active && actions.pending && (
        <PendingMoveNotice
          key={actions.pending.id}
          text={actions.pending.text}
          blocked={actions.pending.blocked}
          otherTab={actions.pending.otherTab}
          onRefresh={() => void actions.refreshPending()}
          busy={actions.busy}
          onCheck={actions.checkPending}
          onDismiss={actions.dismissPending}
        />
      )}
      {/* The selection bar (the Actions strip). It and the dialogs below draw outside the page
          (KitLayer, #165), so they are drawn only while Collection is the shown page; their state
          stays, and they show again when it does. */}
      {active && selection.summary.copies > 0 && (
        <SelectionBar
          summary={selection.summary}
          onClear={actions.clearSelection}
          onDetails={selection.openDetails}
          onMove={actions.openMove}
          onRemove={actions.openRemoval}
          onLend={() => setLending(actions.lendRows())}
          busy={actions.busy}
          status={actions.dialog ? "" : actions.progress}
          error={actions.barError}
          actionsRef={actions.actionsButton}
          barRef={dockRef}
        />
      )}
      {/* A Location's settings, before the drawer so that when both close in one commit this one unmounts first and
          the body's scroll lock is restored in order. It is a sibling of the drawer, never inside it. */}
      {active && settingsFor && (
        <LocationSettings
          key={settingsFor.id}
          nodes={nodes}
          id={settingsFor.id}
          openedPath={settingsFor.path}
          returnFocus={settingsOpener}
          onClose={closeSettings}
          onChanged={async () => {
            gallery.reload();
            await loadTree();
          }}
          onDeleted={settingsDeleted}
          onOpenDeck={(deckId) => {
            setSettingsFor(null);
            setDrawerOpen(false);
            onOpenDeck(deckId);
          }}
        />
      )}
      {/* The phone Location drawer: the kit Dialog along the left edge. Its close button is the first
          focus stop; focus returns to ☰ when it closes. */}
      <Dialog
        open={drawerOpen}
        onClose={() => setDrawerOpen(false)}
        returnFocus={drawerOpener}
        title="Locations"
        closeLabel="Close locations"
        side="left"
        history
      >
        <div className="flex flex-col gap-4">
          <p
            className="sr-only"
            role="status"
            data-testid="drawer-location-announcement"
          >
            {drawerAnnouncement}
          </p>
          <div className="flex items-center justify-end gap-1">
            {locationTools}
          </div>
          {tree("drawer")}
        </div>
      </Dialog>
      {filtersDrawerOpen && (
        <FiltersDrawer
          opener={filtersOpener}
          prefs={prefs}
          sets={sets}
          onChange={(update) => changePrefs(update(prefs))}
          onClose={closeFiltersDrawer}
        />
      )}
      {active && createFor !== undefined && (
        <CreateLocationDialog
          index={index}
          initialParentId={createFor}
          onCreated={created}
          onCancel={() => setCreateFor(undefined)}
          onTreeChanged={loadTree}
        />
      )}
      <AddCardsGallery
        open={active && adding !== null}
        target={
          adding?.fixed && index.byId.has(adding.fixed)
            ? { id: adding.fixed, label: index.path(adding.fixed) }
            : null
        }
        onClose={() => setAdding(null)}
        onAdded={addedCards}
        onTargetGone={() => void loadTree()}
        returnFocus={addOpener}
      />
      {manageOpen && (
        <ManageLocations
          onClose={() => setManageOpen(false)}
          onChanged={() => {
            void loadTree();
            gallery.reload();
          }}
        />
      )}
      <LentOutDialog
        open={active && lentOpen}
        onClose={() => setLentOpen(false)}
        onOpenLoan={onOpenLoan}
        returnFocus={mobile ? drawerOpener : undefined}
      />
      <LendOfferDialog
        open={lendingOpen}
        rows={lending ?? []}
        onClose={() => setLending(null)}
        onSent={actions.clearSelection}
        onLoansChanged={() => {
          void loadTree();
          gallery.reload();
        }}
        onOpenLoan={(id) => {
          setLending(null);
          onOpenLoan(id);
        }}
        returnFocus={actions.actionsButton}
      />
      <BorrowedDialog
        open={borrowedOpen}
        onClose={() => onCloseCard(collectionHref(view, query))}
        index={index}
        onMoved={() => void loadTree()}
        returnFocus={mobile ? drawerOpener : undefined}
      />
      {active && sheetCard && (
        <DetailsSheet
          card={sheetCard}
          notice={cardNotice}
          onMove={(opener) => openSheetAction("move", opener)}
          onRemove={(opener) => openSheetAction("remove", opener)}
          actionsDisabled={actions.busy}
          locationPath={locationPath}
          ownerRevision={gallery.ownerRevision}
          ownedTotals={ownedTotals}
          onClose={selection.closeDetails}
        />
      )}
      {active && actions.dialog === "move" && (
        <MoveDialog
          index={index}
          initialExpanded={expanded}
          groups={selectedGroups(selection.selected)}
          borrowed={selectedBorrowed(selection.selected)}
          copies={selection.summary.copies}
          busy={actions.busy}
          progress={actions.progress}
          error={actions.dialogError}
          onConfirm={confirmMove}
          onCancel={cancelInventoryDialog}
          returnFocus={sheetAction.current ? sheetActionOpener : undefined}
        />
      )}
      {active && actions.dialog === "remove" && (
        <RemovalDialog
          rows={actions.removalRows}
          copies={selection.summary.copies}
          busy={actions.busy}
          progress={actions.progress}
          error={actions.dialogError}
          onConfirm={actions.confirmRemoval}
          onCancel={cancelInventoryDialog}
          returnFocus={sheetAction.current ? sheetActionOpener : undefined}
        />
      )}
      <DragBadge badge={drag.badge} />
    </div>
  );
}
