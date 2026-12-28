import { Segmented, segmentId } from "../../ui/Segmented";
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import { Ellipsis, Plus } from "lucide-react";
import { Button } from "../../ui/Button";
import {
  CompleteDeckButton,
  CompleteDeckPanel,
  CompleteDeckWay,
  DeckNeedStatus,
  WAY_ITEM,
  WAY_LIST,
} from "../../ui/CompleteDeck";
import { Icon } from "../../ui/Icon";
import { HeadingField, useRename } from "../../ui/HeadingField";
import { MORE_BUTTON, Menu, type MenuItem } from "../../ui/Menu";
import { DRAFT, SAVED, SaveStatus, combineSaves } from "../../ui/SaveStatus";
import { flaggedLines } from "../../ui/formatResult";
import { useNewDeck, type CreateOutcome } from "../../ui/useNewDeck";
import { PageHeader } from "../../shell/PageHeader";
import { MOBILE_QUERY, useMediaQuery } from "../../workspace/media";
import { TextField } from "../../ui/TextField";
import { SearchField } from "../../ui/SearchField";
import {
  FoldedFilters,
  showFilter,
  type FoldedFilter,
} from "../../ui/FoldedFilters";
import { DeckCostLine } from "../../prices/DeckCostLine";
import { HEADING } from "../../catalog/cardDetails";
import { PINNED_CLEARANCE, PinnedControls } from "../../catalog/PinnedControls";
import { Dialog } from "../../ui/Dialog";
import { useToast, type ToastInput } from "../../ui/Toast";
import { CopyArt, ROOT } from "../../ui/CopyTile";
import { DeckCoverControl } from "../../ui/DeckCoverControl";
import {
  useDeckCover,
  type CoverChange,
  type CoverOutcome,
} from "../../ui/useDeckCover";
import { DeckListStepper } from "../../ui/DeckListStepper";
import { CardDetailsPopup, useShownCard } from "./CardDetailsPopup";
import { useCardFilters } from "./cardFilters";
import { SetPicker } from "./SetPicker";
import {
  type CatalogReader,
  type CatalogSet,
  type Edition,
  type LibraryFilters,
  place,
} from "./catalog";
import { useCatalogListing } from "./catalogListing";
import type { ListingCache } from "./listing";
import { ListingEnd, ListingNotice, showing, toStartOf } from "./ListingParts";
import { useScrollAhead } from "../../ui/scrollAhead";
import { Art, DeckListBody } from "./DeckListViews";
import { TilePrice } from "./EditionPrice";
import { deckGroups, reorderGroup } from "./deckGroups";
import { MoveButtons, useLineReorder } from "../../ui/useLineReorder";
import type { DeckLayout } from "./navigation";
import type { CollectionReader } from "./collection";
import {
  DeckError,
  deckKey,
  type DeckDetail,
  type DeckReader,
  type DeckSummary,
  type DeckWants,
  type DeckWriter,
  type GatherResult,
} from "./decks";
import type { DeckChecks } from "./deckCheck";
import { useCostsToComplete, useEditorCost } from "./deckCost";
import { DeckEdits, type DeckListFeedback } from "./deckEdits";
import type { DeckLists } from "./decklist";
import { BuyTheRest } from "./BuyTheRest";
import { DecklistImportDialog } from "./DecklistDialogs";
import { useDeckNeeds } from "./deckNeeds";
import { ExportDialog, type ExportKind } from "./ExportDialog";
import { GatherDialog } from "./GatherDialog";
import { copiesText, locationsText } from "./gather";
import { add, sum, ZERO } from "./quantity";
import { useRead } from "./read";
import { StandardResult } from "./StandardResult";
import { SwitchVersions } from "./SwitchVersions";
import { useDeckCheck } from "./useDeckCheck";
import { usePutAway, type SayPutAway } from "./usePutAway";
import { WantListView, type SettingsLink } from "./WantListView";
import { StaleNotice } from "./StaleNotice";
/** The `deck` a new Deck opens at (#874): the editor on a Deck that doesn't exist until it gets a name or a card. Deck
 * ids are UUIDs, so no Deck has this id. */
export const NEW_DECK = "new";
/** A new Deck before it exists: no Location yet, and the empty Deck List a new Deck gets, at revision 1. */
const NEW_DECK_DETAIL: DeckDetail = {
  location: {
    id: "",
    name: "",
    kind: "deck",
    parent_id: null,
    version: 0,
    depth: 1,
  },
  listRevision: 1,
  lines: [],
  coverId: null,
  ownerRevision: 0,
};
const LAYOUTS = [
  { value: "rows", label: "Rows" },
  { value: "spread", label: "Spread" },
  { value: "piles", label: "Piles" },
] as const satisfies readonly { value: DeckLayout; label: string }[];
/** The Library's next cards load while its last one is still this far below the window. */
const SCROLL_AHEAD = "0px 0px 600px 0px";
export function DecksView({
  reader,
  writer,
  catalog,
  listings,
  library,
  onLibrary,
  collection,
  inventoryRevision,
  id,
  tab,
  layout,
  onLayout,
  navigate,
  confirmed,
  wants,
  checks,
  want,
  onWantList,
  deckHref,
  gathered,
  onPutAway,
  decklists,
  settings,
  onReload,
}: {
  reader: DeckReader;
  writer: DeckWriter;
  catalog: CatalogReader;
  /** The listings this visit has read. */
  listings?: ListingCache;
  /** The Library's search and filters, kept with the page's history entry. */
  library: LibraryFilters;
  onLibrary: (library: LibraryFilters) => void;
  collection: CollectionReader;
  inventoryRevision: number;
  id: string;
  tab: string;
  /** The Deck List view: Rows, Spread or Piles (#878). */
  layout: DeckLayout;
  /** Picks a Deck List view, replacing the address's. */
  onLayout: (layout: DeckLayout) => void;
  navigate: (id: string, tab?: string, replace?: boolean) => void;
  confirmed: (revision: number) => void;
  /** The Want List, Pick Lists and Gather, when the entry offers them. */
  wants?: DeckWants;
  /** The Deck's check against Standard, when the entry offers it. */
  checks?: DeckChecks;
  /** On the Want List: "" for All Decks or the Deck it is scoped to; undefined on My Decks or a Deck. */
  want?: string;
  onWantList: (scope: string | null, replace?: boolean) => void;
  deckHref: (id: string) => string;
  /** A Gather was confirmed: say what moved, with its inventory Undo. */
  gathered: (result: GatherResult, message: string) => void;
  onPutAway: SayPutAway;
  /** Import a list, Replace list… and Export, when the entry offers them. */
  decklists?: DeckLists;
  settings?: SettingsLink;
  /** Reads every view again, after a change made elsewhere. */
  onReload: () => void;
}) {
  const [epoch, bump] = useState(0);
  // A refused Gather, or a cover saved during a read, reads again, keeping the Deck on screen while it does.
  const [stamp, restamp] = useState(0);
  const onWantPage = !id && !!wants && want !== undefined;
  const [importing, setImporting] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  // Where the import dialog returns focus: the control that opened it, the ⋯ trigger or the empty list's button.
  const importList = useRef<HTMLElement | null>(null);
  const openImportList = (opener: Element | null) => {
    importList.current = opener as HTMLElement | null;
    setImporting(true);
  };
  // New Deck (#874): each one gets an editor of its own, which goes on under the created Deck's id until its first
  // read, so the Library keeps its search and the steps on their way.
  const [drafts, setDrafts] = useState(0);
  const [made, setMade] = useState<{
    id: string;
    draft: number;
    detail: DeckDetail;
  } | null>(null);
  const isNew = id === NEW_DECK;
  // It covers only the created Deck's first read on this editor: opening anything else ends it.
  if (made && id !== made.id && !isNew) setMade(null);
  const adopted = made && made.id === id ? made : null;
  const listing = useRead(
    deckKey(reader.owner) + epoch,
    useCallback(
      (s) => reader.decks(s),
      [reader, epoch, inventoryRevision, stamp]
    ),
    !id && !onWantPage
  );
  const detailKey = deckKey(reader.owner, id) + epoch;
  const detail = useRead(
    detailKey,
    useCallback(
      (s) => reader.deck(id, s),
      [reader, id, epoch, inventoryRevision, stamp]
    ),
    !!id && !isNew
  );
  const costToComplete = useCostsToComplete(
    !id && !onWantPage && !listing.refreshing ? listing.value : undefined
  );
  const shownDetail = isNew
    ? NEW_DECK_DETAIL
    : detail.value === undefined && adopted
      ? adopted.detail
      : detail.value;
  const current = id ? detail : listing;
  // A read of the Deck on its way may have left before a cover was saved, so it is asked again; so is My Decks, when the
  // collector went back to it first.
  const outdated = useRef(false);
  outdated.current =
    !id ||
    (!detail.failed && (detail.value === undefined || detail.refreshing));
  // The Want List reads its own answer and says which revision it was read at, null while it reads.
  const [wantRevision, setWantRevision] = useState<number | null>(null);
  const shown = onWantPage
    ? wantRevision
    : current.value && !current.refreshing
      ? current.value.ownerRevision
      : null;
  // A new Deck's name field has focus instead, and its editor going on under the Deck's id is no new page.
  const page = isNew || adopted ? `new-${adopted?.draft ?? drafts}` : id;
  useEffect(() => {
    // Without scrolling: Back puts the page where it was.
    if (!isNew) heading.current?.focus({ preventScroll: true });
  }, [page, tab, shownDetail !== undefined]);
  return (
    <main
      data-decks-content
      className="mx-auto box-border w-full max-w-7xl px-7 pt-7 pb-24 phone:px-4"
    >
      {collection.revision && (
        <StaleNotice
          owner={reader.owner}
          readRevision={collection.revision}
          shown={shown}
          viewKey={JSON.stringify([id, onWantPage, want])}
          onReload={onReload}
          heading={heading}
        />
      )}
      {id ? (
        <>
          <Button variant="quiet" onClick={() => navigate("")}>
            ‹ All Decks
          </Button>
          {detail.failed && !shownDetail ? (
            <Failure retry={detail.retry} />
          ) : shownDetail === null ? (
            <>
              <h1 ref={heading} tabIndex={-1}>
                This Deck isn't available
              </h1>
              <a
                href="#riftbound:section=decks"
                onClick={(event) => {
                  event.preventDefault();
                  navigate("");
                }}
              >
                All Decks
              </a>
            </>
          ) : !shownDetail ? (
            <p role="status" data-page-loading="">
              Loading Deck…
            </p>
          ) : (
            <Editor
              key={page}
              initial={shownDetail}
              reader={reader}
              writer={writer}
              catalog={catalog}
              listings={listings}
              library={library}
              onLibrary={onLibrary}
              inventoryRevision={inventoryRevision}
              collection={collection}
              tab={tab}
              // A new Deck's tabs replace its entry: once created, no entry is left at NEW_DECK for Back to find.
              onTab={(t) => navigate(id, t, isNew)}
              layout={layout}
              onLayout={onLayout}
              heading={heading}
              wants={wants}
              checks={checks}
              onWantList={() => onWantList(id)}
              gathered={gathered}
              onPutAway={onPutAway}
              decklists={decklists}
              onStale={() => restamp((n) => n + 1)}
              onLeft={(left) =>
                // A Deck read as gone stays gone.
                detail.amend(detailKey, (kept) => kept && left)
              }
              onCoverSettled={() => {
                if (outdated.current) restamp((n) => n + 1);
              }}
              onChanged={(revision) => {
                confirmed(revision);
              }}
              onCreated={(location, revision) => {
                setMade({
                  id: location.id,
                  draft: drafts,
                  detail: {
                    ...NEW_DECK_DETAIL,
                    location,
                    ownerRevision: revision,
                  },
                });
                confirmed(revision);
                navigate(location.id, tab, true);
              }}
              onDeleted={(revision) => {
                confirmed(revision);
                navigate("");
                bump((n) => n + 1);
              }}
            />
          )}
        </>
      ) : (
        <>
          <h1
            ref={heading}
            tabIndex={-1}
            className="m-0 mb-6 text-display font-semibold"
          >
            Decks
          </h1>
          {wants && (
            <div className="mb-5 border-b border-border pb-3">
              <Segmented
                label="Decks view"
                idBase="riftbound-decks"
                panelId="riftbound-decks-panel"
                value={onWantPage ? "want-list" : "decks"}
                onChange={(next) =>
                  next === "want-list" ? onWantList(null) : navigate("")
                }
                options={[
                  { value: "decks", label: "My Decks" },
                  { value: "want-list", label: "Want List" },
                ]}
              />
            </div>
          )}
          {wants && onWantPage ? (
            <div
              role="tabpanel"
              id="riftbound-decks-panel"
              aria-labelledby={segmentId("riftbound-decks", "want-list")}
            >
              <WantListView
                wants={wants}
                scope={want || null}
                revision={inventoryRevision}
                onRead={setWantRevision}
                onScope={(scope) => onWantList(scope, true)}
                onOpenDeck={(deck) => navigate(deck, "deck")}
                deckHref={deckHref}
                settings={settings}
              />
            </div>
          ) : (
            <div
              {...(wants
                ? {
                    role: "tabpanel",
                    id: "riftbound-decks-panel",
                    "aria-labelledby": segmentId("riftbound-decks", "decks"),
                  }
                : {})}
            >
              <div className="mb-5 flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
                <h2 className="m-0 text-heading font-semibold">Your Decks</h2>
                <div className="flex flex-wrap gap-2">
                  <Button
                    variant="primary"
                    icon={Plus}
                    onClick={() => {
                      setDrafts((n) => n + 1);
                      navigate(NEW_DECK, "library");
                    }}
                  >
                    New Deck
                  </Button>
                  {decklists && (
                    <Menu
                      label="More Ways to Add a Deck"
                      trigger={<Icon icon={Ellipsis} />}
                      triggerClassName={MORE_BUTTON}
                      items={[
                        {
                          label: "Import a List",
                          // The menu has put focus back on its trigger.
                          onSelect: () =>
                            openImportList(document.activeElement),
                        },
                      ]}
                    />
                  )}
                </div>
              </div>
              {listing.failed ? (
                <Failure retry={listing.retry} />
              ) : !listing.value ? (
                <p role="status" data-page-loading="">
                  Loading Decks…
                </p>
              ) : !listing.value.decks.length ? (
                <div className="flex flex-col items-start gap-3">
                  <p className="m-0">No Decks yet. Create your first Deck.</p>
                  {decklists && (
                    <Button
                      onClick={(event) => openImportList(event.currentTarget)}
                    >
                      Import a List
                    </Button>
                  )}
                </div>
              ) : (
                <ul className="m-0 grid list-none grid-cols-[repeat(auto-fill,232px)] gap-4 p-0 phone:grid-cols-2">
                  {listing.value.decks.map((deck) => (
                    <DeckTile
                      key={deck.id}
                      deck={deck}
                      cost={costToComplete(deck)}
                      onOpen={() => navigate(deck.id, "deck")}
                    />
                  ))}
                </ul>
              )}
              {decklists && (
                <DecklistImportDialog
                  key={`import-${epoch}`}
                  open={importing}
                  decklists={decklists}
                  returnFocus={importList}
                  onClose={() => setImporting(false)}
                  onCreated={(result) => {
                    setImporting(false);
                    confirmed(result.ownerRevision);
                    bump((n) => n + 1);
                    navigate(result.location.id, "deck");
                  }}
                />
              )}
            </div>
          )}
        </>
      )}
    </main>
  );
}
/** One Deck of the Decks list. Its cost to complete is the tile's description, so the tile keeps its name while the cost
 * is read. */
function DeckTile({
  deck,
  cost,
  onOpen,
}: {
  deck: DeckSummary;
  cost: string | null;
  onOpen: () => void;
}) {
  const costId = useId();
  return (
    <li>
      <button
        className="flex w-full cursor-pointer gap-3 overflow-hidden rounded-card border border-border bg-surface p-3 text-left text-text phone:flex-col"
        aria-describedby={cost === null ? undefined : costId}
        onClick={onOpen}
      >
        {/* A Battlefield's picture is landscape: it shows whole, on the artwork's plain surface. */}
        <CopyArt
          name={deck.cover?.name ?? ""}
          imageUrl={deck.cover?.art ?? null}
          className="w-16 shrink-0 self-start phone:w-full [&_img]:object-contain"
        />
        <span className="block min-w-0">
          <strong className="block text-body">{deck.name}</strong>
          <span className="text-meta text-text-muted">
            {deck.cardCount} cards in this Deck
          </span>
          {/* As tall as its longest usual words, so the tiles below stay put as it is read. */}
          {cost !== null && (
            <span
              id={costId}
              aria-hidden="true"
              className="block min-h-[2lh] text-meta tabular-nums text-text-muted wrap-anywhere"
            >
              {cost}
            </span>
          )}
        </span>
      </button>
    </li>
  );
}
function Failure({ retry }: { retry: () => void }) {
  return (
    <div role="alert">
      <p>Decks couldn't be loaded.</p>
      <Button onClick={retry}>Retry</Button>
    </div>
  );
}
function Editor({
  initial,
  reader,
  writer,
  catalog,
  listings,
  library,
  onLibrary,
  inventoryRevision,
  collection,
  tab,
  onTab,
  layout,
  onLayout,
  heading,
  wants,
  checks,
  onWantList,
  gathered,
  onPutAway,
  decklists,
  onStale,
  onLeft,
  onCoverSettled,
  onChanged,
  onCreated,
  onDeleted,
}: {
  /** The Deck as read; for a new Deck (#874), NEW_DECK_DETAIL until it is created. */
  initial: DeckDetail;
  reader: DeckReader;
  writer: DeckWriter;
  catalog: CatalogReader;
  listings?: ListingCache;
  library: LibraryFilters;
  onLibrary: (library: LibraryFilters) => void;
  inventoryRevision: number;
  collection: CollectionReader;
  tab: string;
  onTab: (tab: string) => void;
  layout: DeckLayout;
  onLayout: (layout: DeckLayout) => void;
  heading: React.RefObject<HTMLHeadingElement | null>;
  wants?: DeckWants;
  checks?: DeckChecks;
  onWantList: () => void;
  gathered: (result: GatherResult, message: string) => void;
  onPutAway: SayPutAway;
  decklists?: DeckLists;
  onStale: () => void;
  /** The collector left the Deck as given, or undefined when a change on its way or unanswered, or a deletion, leaves it
   * unknown. */
  onLeft: (detail: DeckDetail | undefined) => void;
  /** A cover change was answered, so a Deck read on its way may be out of date. */
  onCoverSettled: () => void;
  onChanged: (revision: number) => void;
  /** A new Deck was created: its id replaces NEW_DECK in the address, and this editor goes on. */
  onCreated: (location: DeckDetail["location"], revision: number) => void;
  onDeleted: (revision: number) => void;
}) {
  const [, render] = useState(0);
  // Opened as New Deck: nothing exists until a name is committed or a first card added (useNewDeck).
  const [startedNew] = useState(!initial.location.id);
  const [edits] = useState(
    () => new DeckEdits(initial, writer, () => render((n) => n + 1), startedNew)
  );
  useEffect(() => {
    edits.acceptRead(initial);
  }, [edits, initial]);
  const leave = useRef(() => {});
  useEffect(() => {
    // The Deck's id as it is now: a new Deck gets one when it is created.
    edits.reload = (s) => reader.deck(edits.detail.location.id, s);
    return () => {
      leave.current();
      edits.dispose();
    };
  }, [edits, reader]);
  const detail = edits.detail;
  const created = !!detail.location.id;
  const creation = useNewDeck({
    create: async (name, key): Promise<CreateOutcome<CreatedDeck>> => {
      try {
        const deck = await writer.createDeck(
          { name },
          { signal: new AbortController().signal, idempotencyKey: key }
        );
        return { kind: "created", deck };
      } catch (e) {
        const code = e instanceof DeckError ? e.code : null;
        return code === "LOCATION_NAME_CONFLICT"
          ? { kind: "conflict" }
          : code === "INVALID_LOCATION_NAME"
            ? { kind: "invalid" }
            : { kind: "unknown" };
      }
    },
    onCreated: (deck) => {
      edits.adopt(deck.location);
      onCreated(deck.location, deck.ownerRevision);
    },
  });
  /** A step on the Deck List; a new Deck's first one creates it. */
  const adjust = (id: string, delta: bigint) => {
    if (!created) creation.unnamed();
    edits.adjust(id, delta);
  };
  // Delete Deck…, with the tab it was asked from: switching tabs closes it.
  const [deleting, setDeleting] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  useEffect(() => {
    setSelected(null);
    setDeleting(null);
    setPicking(false);
    setCard("");
  }, [tab]);
  const opener = useRef<HTMLElement | null>(null);
  // The Library's open card, by Edition; "" while the popup is closed.
  const [card, setCard] = useState("");
  const librarySection = useRef<HTMLElement>(null);
  const libraryTiles = useRef<HTMLUListElement>(null);
  const priceId = useId();
  // The dialog gives focus back to the card it was opened from; after ‹ or › it belongs on the card shown last.
  const steppedCard = useRef(false);
  useEffect(() => {
    if (card || !steppedCard.current) return;
    steppedCard.current = false;
    if (opener.current?.isConnected) opener.current.focus();
  }, [card]);
  const shownCard = useShownCard(
    catalog,
    card,
    tab === "library",
    // Nothing on this page changes copies owned; opening a card reads them.
    0
  );
  // While the popup shows the Deck List steps, what goes wrong is said there: the page behind it can't be reached.
  const stepsInPopup = !!card && !!shownCard.edition;
  // The Pick List dialog: open with the copy sheet's card (edition), or with none from Complete deck's Gather All.
  const [gathering, setGathering] = useState<{ edition: string | null } | null>(
    null
  );
  const gatherOpener = useRef<HTMLElement | null>(null);
  // Complete deck (#877): its panel, and its button, which the panel and its Pick List give focus back to.
  const [completing, setCompleting] = useState(false);
  const completeButton = useRef<HTMLButtonElement>(null);
  const [replacing, setReplacing] = useState(false);
  const [exporting, setExporting] = useState<ExportKind | null>(null);
  // A saved Replace starts the next one empty.
  const [replaces, replaced] = useState(0);
  const replaceOpener = useRef<HTMLElement | null>(null);
  const exportOpener = useRef<HTMLElement | null>(null);
  const phone = useMediaQuery(MOBILE_QUERY);
  const { search, owned, set } = library;
  const filterLibrary = (patch: Partial<LibraryFilters>) => {
    toStartOf(librarySection.current);
    onLibrary({ ...library, ...patch });
  };
  const [picking, setPicking] = useState(false);
  const picker = useRef<HTMLButtonElement>(null);
  const cards = useCardFilters({
    catalog,
    value: library,
    onChange: filterLibrary,
    active: tab === "library",
  });
  const listing = useCatalogListing({
    name: "library",
    reader: catalog,
    query: { ...library, ...cards.value, set: set?.id ?? "" },
    active: tab === "library",
    reads: inventoryRevision,
    cache: listings,
  });
  const ahead = useScrollAhead({
    canLoad: listing.canLoad,
    loadMore: listing.loadMore,
    loading: listing.loadingMore,
    count: listing.rows.length,
    margin: SCROLL_AHEAD,
    active: tab === "library",
  });
  // Read only while the set picker is open: the chip names the chosen set from state, not from this list.
  const sets = useRead(
    "riftbound:library-sets",
    useCallback((s) => catalog.sets(s), [catalog]),
    picking && tab === "library"
  );
  const chooseSet = (next: CatalogSet | null) => {
    filterLibrary({ set: next });
    setPicking(false);
  };
  const filters: FoldedFilter[] = [
    showFilter(owned, (next) => filterLibrary({ owned: next })),
    ...cards.filters,
    {
      label: "Set",
      value: set?.id ?? "",
      off: "",
      chosen: set?.name ?? "Any Set",
      // A chip's × is the only change made here; the picker chooses a set.
      onChange: () => chooseSet(null),
      pick: () => setPicking(true),
      pickerRef: picker,
    },
  ];
  const holdings = useRead(
    JSON.stringify(["riftbound", reader.owner, "deck-copies", selected]),
    useCallback(
      (s) => collection.holdings(selected!, s),
      [collection, selected]
    ),
    !!selected
  );
  const places = useRead(
    JSON.stringify(["riftbound", reader.owner, "deck-locations"]),
    useCallback((s) => collection.locations(s), [collection])
  );
  const line =
    tab === "library"
      ? undefined
      : detail.lines.find((l) => l.edition.id === selected);
  useEffect(() => {
    if (
      selected &&
      !detail.lines.some((line) => line.edition.id === selected)
    ) {
      setSelected(null);
      heading.current?.focus();
    }
  }, [selected, detail.lines, heading]);
  const groups = deckGroups(edits.lines);
  const count = detail.lines.reduce(
    (n, l) => n + edits.quantity(l.edition.id),
    0n
  );
  const inDeck = sum(detail.lines.map((l) => l.inDeck));
  const elsewhere = sum(detail.lines.map((l) => l.elsewhere));
  const notOwned = sum(detail.lines.map((l) => l.notOwned));
  const toGo = BigInt(add(elsewhere, notOwned));
  // Where Complete deck's Gather finds each card: the Pick List's Locations, read while the panel is open.
  const sources = useRead(
    JSON.stringify([
      "riftbound",
      reader.owner,
      "complete-deck-sources",
      detail.location.id,
      detail.listRevision,
      detail.ownerRevision,
    ]),
    useCallback(
      (s) => wants!.pickList(detail.location.id, s),
      [wants, detail.location.id]
    ),
    completing && !!wants && elsewhere !== ZERO
  );
  const sourcesOf = (editionId: string) =>
    sources.value?.rows
      .find((row) => row.editionId === editionId)
      ?.sources.map((source) => source.path)
      .join(", ") ?? "";
  // One event closes the panel and opens the export on Buy Missing, so the read goes on.
  const needs = useDeckNeeds(
    wants,
    detail,
    (completing || exporting !== null) && toGo > 0n
  );
  const toGet =
    edits.busy || edits.gone
      ? null
      : toGo === 0n
        ? ZERO
        : needs.refreshing
          ? null
          : (needs.section?.toGet ?? null);
  const checking = useDeckCheck({
    checks,
    reader,
    edits,
    shown: tab !== "library",
  });
  const cost = useEditorCost({
    edits,
    reader,
    shown: tab !== "library",
    counting: needs.list?.settingsRevision,
  });
  const putAway = usePutAway({
    wants,
    collection,
    detail,
    ownerRevision: initial.ownerRevision,
    shown: tab !== "library",
    layout,
    unsaved: edits.busy,
    onStale,
    onPutAway,
  });
  const flagged = flaggedLines(
    checking.state.kind === "ready" ? checking.state.check.result : null
  );
  const focusUndo = useDeckListToast(edits);
  // Reordering a line by hand (#880), saved with the next batch, with the Undo toast.
  const reorder = useLineReorder((line, move) =>
    edits.move(line.id, move.side, move.anchor)
  );
  const cover = useDeckCover({
    coverId: detail.coverId,
    save: async (change) => {
      const outcome = await saveCover(writer, detail.location.id, change);
      if (outcome.kind === "unknown") edits.unsure = true;
      return outcome;
    },
    beginCommand: () => onCoverSettled,
    onCover: (id) => {
      // Answered after the collector left: the Deck may be open again, with a newer pick, so it is read again.
      if (!edits.acceptCover(id)) onStale();
    },
    reread: async () => {
      const fresh = await reader
        .deck(detail.location.id, new AbortController().signal)
        .catch(() => undefined);
      if (fresh === null) edits.missing();
      if (fresh) edits.acceptRead(fresh);
      onCoverSettled();
      return fresh;
    },
    onMissing: () => edits.missing(),
  });
  // As last drawn: a new Deck's id comes after the effect that calls this has run.
  leave.current = () =>
    onLeft(
      edits.busy || cover.busy || edits.unsure || edits.gone
        ? undefined
        : edits.detail
    );
  // A step that takes its line off the list moves focus to the toast's Undo, which brings it back.
  const stepped = useFocusWhenPressedLeaves(() => {
    if (!focusUndo()) heading.current?.focus();
  }, !edits.busy);
  const rename = useRename({
    name: detail.location.name,
    version: detail.location.version,
    send: async ({ name, version, key }) => {
      if (!created) return creation.named({ name, version, key });
      const signal = new AbortController().signal;
      try {
        const r = await writer.renameDeck(
          { id: detail.location.id, name, version },
          { signal, idempotencyKey: key }
        );
        edits.acceptLocation(r.location);
        onChanged(r.ownerRevision);
        return { kind: "saved" };
      } catch (e) {
        if (!definitive(e))
          return {
            kind: "unknown",
            message:
              "The Deck couldn't be renamed. Check your connection and try again.",
          };
        const code = (e as DeckError).code;
        if (code === "STALE_LOCATION") {
          let fresh = false;
          try {
            const read = await reader.deck(detail.location.id, signal);
            if (read) edits.acceptLocation(read.location);
            fresh = !!read;
          } catch {
            // Said below: the Deck isn't called up to date.
          }
          return {
            kind: "refused",
            final: false,
            message: fresh
              ? "This Deck changed somewhere else, so it wasn't renamed. It's up to date now: try again."
              : "This Deck changed somewhere else, so it wasn't renamed.",
          };
        }
        return {
          kind: "refused",
          final: true,
          message:
            code === "LOCATION_NAME_CONFLICT"
              ? "Choose a different Deck name."
              : code === "INVALID_LOCATION_NAME"
                ? "Choose a name between 1 and 120 characters."
                : code === "DECK_NOT_FOUND"
                  ? "This Deck isn't available any more."
                  : "This Deck couldn't be renamed.",
        };
      }
    },
  });
  // A save on its way would land over an Import; one waiting for Retry is replaced by it.
  const importBlocked = edits.gone || (edits.busy && !edits.canRetry);
  const openImport = (opener: HTMLElement | null) => {
    replaceOpener.current = opener;
    setReplacing(true);
  };
  const openExport = (opener: HTMLElement | null, kind: ExportKind) => {
    exportOpener.current = opener;
    setExporting(kind);
  };
  // Menu items run with focus back on the ⋯ trigger, which their dialogs return to.
  const menuItems: MenuItem[] = [
    ...(phone && decklists
      ? [
          {
            label: "Import",
            disabled: importBlocked,
            onSelect: () => openImport(document.activeElement as HTMLElement),
          },
          {
            label: "Export",
            onSelect: () =>
              openExport(document.activeElement as HTMLElement, "text"),
          },
        ]
      : []),
    ...(wants ? [{ label: "Open in Want List", onSelect: onWantList }] : []),
    {
      label: "Delete Deck…",
      tone: "danger" as const,
      onSelect: () => setDeleting(tab),
    },
  ];
  return (
    <>
      <div className="mt-4">
        <PageHeader
          titleField={
            <HeadingField
              label="Deck name"
              editLabel="Rename Deck"
              maxLength={120}
              headingRef={heading}
              placeholder="Name this deck"
              autoFocus={startedNew}
              {...rename.field}
              busy={rename.field.busy || creation.pending}
              // A new Deck's create still on its way, or waiting for Try again, keeps its name: Esc can't drop it.
              onRevert={creation.pending ? () => {} : rename.field.onRevert}
            >
              <SaveStatus
                state={
                  // Until anything is sent, a new Deck says when it saves.
                  !created && !creation.pending
                    ? DRAFT
                    : combineSaves([
                        // A Deck List change waiting for Retry is explained, with its Retry, by the banner below.
                        edits.gone || edits.canRetry
                          ? { kind: "failed", retry: null }
                          : edits.busy
                            ? { kind: "saving" }
                            : SAVED,
                        rename.save,
                        creation.save,
                      ])
                }
              />
            </HeadingField>
          }
          actions={
            <>
              {/* A new Deck that isn't saved yet lists nothing: its Complete deck reads "Complete", disabled. */}
              {wants && (
                <CompleteDeckButton
                  ref={completeButton}
                  toGo={toGo}
                  onOpen={() => setCompleting(true)}
                />
              )}
              {created && (
                <>
                  {decklists && (
                    <>
                      <Button
                        className="phone:hidden"
                        disabled={importBlocked}
                        onClick={(event) => openImport(event.currentTarget)}
                      >
                        Import
                      </Button>
                      <Button
                        className="phone:hidden"
                        onClick={(event) =>
                          openExport(event.currentTarget, "text")
                        }
                      >
                        Export
                      </Button>
                    </>
                  )}
                  <Menu
                    label="More Deck actions"
                    trigger={<Icon icon={Ellipsis} />}
                    triggerClassName={MORE_BUTTON}
                    items={menuItems}
                  />
                </>
              )}
            </>
          }
        />
      </div>
      <div className="mb-5 border-b border-border pb-3">
        <Segmented
          label="Deck editor"
          idBase="riftbound-editor"
          panelId="riftbound-editor-panel"
          value={tab === "library" ? "library" : "deck"}
          onChange={onTab}
          options={[
            { value: "library", label: "Library" },
            { value: "deck", label: "Deck", count },
          ]}
        />
      </div>
      {creation.notice && !stepsInPopup && (
        <div role="alert" className="mb-4">
          <p>{creation.notice}</p>
          <Button onClick={creation.retry}>Retry</Button>
        </div>
      )}
      {edits.error && !line && !stepsInPopup && (
        <div role="alert" className="mb-4">
          <p>{edits.error}</p>
          {edits.canRetry && (
            <Button onClick={() => edits.retry()}>Retry</Button>
          )}
        </div>
      )}
      {tab === "library" ? (
        <section
          role="tabpanel"
          id="riftbound-editor-panel"
          aria-labelledby={segmentId("riftbound-editor", "library")}
          // Riftbound's header sticks at every width, so the Library's top pins under it.
          ref={librarySection}
          className="flex scroll-mt-header flex-col gap-3 rounded-card border border-border bg-surface p-4 [--layout-sticky-top:var(--spacing-header)]"
        >
          <PinnedControls stick="panel">
            <h2 className="m-0 text-heading font-semibold">Library</h2>
            <FoldedFilters
              filters={filters}
              notice={cards.notice}
              open={library.panel}
              onOpen={(panel) => onLibrary({ ...library, panel })}
              search={
                <SearchField
                  label="Search the library"
                  placeholder="Card name or collector number"
                  value={search}
                  onChange={(e) => filterLibrary({ search: e.target.value })}
                />
              }
            />
          </PinnedControls>
          <SetPicker
            open={picking}
            sets={sets}
            chosen={set?.id ?? ""}
            onChoose={chooseSet}
            onClose={() => setPicking(false)}
            returnFocus={picker}
          />
          {listing.failed ? (
            <Failure retry={listing.retry} />
          ) : !listing.head ? (
            <p role="status" data-page-loading="">
              Loading cards…
            </p>
          ) : (
            <>
              {!!listing.rows.length && (
                <>
                  <ListingNotice listing={listing} />
                  <p className="m-0 text-meta text-text-subtle">
                    {showing(listing.rows.length, listing.head.total)}
                  </p>
                </>
              )}
              <ul
                ref={libraryTiles}
                aria-busy={listing.busy}
                data-page-loading={listing.busy ? "" : undefined}
                className={`m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(var(--tile-small),1fr))] gap-3 p-0 ${PINNED_CLEARANCE.panel}`}
              >
                {listing.rows.map((e, index) => (
                  <li
                    key={e.id}
                    data-edition-id={e.id}
                    // Names wrap here, so each row's prices and + Add line up at its foot.
                    className="flex min-w-0 flex-col items-start"
                    onFocus={ahead.onTileFocus(index)}
                  >
                    <button
                      type="button"
                      className={`${ROOT} flex! w-full flex-1 flex-col`}
                      aria-label={`${e.name}, ${place(e)}, ${e.finish}`}
                      aria-describedby={`${priceId}-${index}`}
                      onClick={(event) => {
                        opener.current = event.currentTarget;
                        setCard(e.id);
                      }}
                    >
                      <span aria-hidden="true" className="flex-1">
                        <Art edition={e} />
                        <strong className="block text-caption">{e.name}</strong>
                        <span className="block text-micro text-text-muted">
                          {place(e)} · {e.finish}
                        </span>
                      </span>
                      <TilePrice
                        id={`${priceId}-${index}`}
                        editionId={e.id}
                        wraps
                      />
                    </button>
                    <Button
                      className="mt-1"
                      aria-label={`Add ${e.name} ${e.finish}`}
                      disabled={edits.gone}
                      onClick={() => adjust(e.id, 1n)}
                    >
                      + Add
                    </Button>
                  </li>
                ))}
              </ul>
              {!listing.rows.length && (
                <p className="m-0">
                  {owned ? "No cards you own match." : "No cards match."}
                </p>
              )}
              <ListingEnd
                listing={listing}
                sentinel={ahead.sentinel}
                all={`All ${listing.head.total.toLocaleString()} cards shown`}
              />
              <CardDetailsPopup
                {...shownCard}
                open={!!card}
                id={card}
                rows={listing.rows}
                total={listing.head.total}
                listing={listing}
                onStep={(id) => {
                  opener.current =
                    libraryTiles.current?.querySelector<HTMLElement>(
                      `[data-edition-id="${CSS.escape(id)}"] button`
                    ) ?? opener.current;
                  steppedCard.current = true;
                  setCard(id);
                }}
                onPick={setCard}
                onClose={() => setCard("")}
                returnFocus={opener}
                collection={collection}
                revision={0}
                actions={
                  shownCard.edition && (
                    <LibraryDeckList
                      edits={edits}
                      creation={creation}
                      edition={shownCard.edition}
                      onChange={adjust}
                    />
                  )
                }
              />
            </>
          )}
        </section>
      ) : (
        <section
          role="tabpanel"
          id="riftbound-editor-panel"
          aria-labelledby={segmentId("riftbound-editor", "deck")}
        >
          <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-panel border border-border bg-surface px-3 py-2">
            <p className="m-0 text-heading tabular-nums">{count} cards</p>
            {/* On its own row on a phone, so the Deck List stays put as the words change with each check. */}
            <div className="flex max-w-full phone:basis-full empty:hidden">
              <StandardResult checking={checking} lines={detail.lines} />
            </div>
            <p className="m-0 text-meta tabular-nums text-text-muted">
              In This Deck {inDeck} · Owned Elsewhere {elsewhere} · Not Owned{" "}
              {notOwned}
            </p>
            {/* Its own row wherever its longest words wouldn't fit beside the counts, and as tall as them on a phone, so
                the Deck List stays put. */}
            {cost !== undefined && (
              <div className="compact:basis-full phone:min-h-[2lh] text-meta">
                <DeckCostLine settled={cost} />
              </div>
            )}
          </div>
          <div className="mb-3 mt-6 flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 text-heading font-semibold">Deck List</h2>
            <Segmented
              mode="choice"
              label="Deck List view"
              options={LAYOUTS}
              value={layout}
              onChange={onLayout}
            />
          </div>
          <p className="mb-4 text-meta text-text-muted">
            Solid ✓: in this Deck · Dashed ↻: owned elsewhere · Faded ○: not
            owned
            {checking.state.kind !== "none" && " · !: format issue"}
          </p>
          {!detail.lines.length ? (
            <p>This Deck is empty. Add cards from the Library.</p>
          ) : (
            <DeckListBody
              view={layout}
              groups={groups}
              flagged={flagged}
              reorder={reorder}
              quantity={(editionId) => edits.quantity(editionId)}
              onOpen={(l, control) => {
                opener.current = control;
                cover.reset();
                setSelected(l.edition.id);
              }}
              onStep={(l, delta, control) => {
                stepped.current = control;
                edits.adjust(l.edition.id, delta);
              }}
            />
          )}
          {putAway.group}
          {reorder.announcer}
        </section>
      )}
      {putAway.dialog}
      {line && (
        <Dialog
          open
          title={line.edition.name}
          onClose={() => setSelected(null)}
          returnFocus={opener}
          size="steady"
        >
          <div className="mb-4 flex gap-4">
            <div className="w-24 shrink-0">
              <Art edition={line.edition} />
            </div>
            <p>
              {line.edition.set.name} · {line.edition.number} ·{" "}
              {line.edition.finish}
            </p>
          </div>
          {/* The controls come before the counts: the Location rows load after the sheet opens, and would move
              them. */}
          <div className="mb-4 flex flex-col gap-2">
            <div className="flex items-center gap-3">
              <Button
                aria-label="Decrease quantity"
                disabled={edits.gone || !edits.quantity(line.edition.id)}
                onClick={() => edits.adjust(line.edition.id, -1n)}
              >
                −1
              </Button>
              <span className="tabular-nums">
                {edits.quantity(line.edition.id)} on Deck List
              </span>
              <Button
                aria-label="Increase quantity"
                disabled={edits.gone}
                onClick={() => edits.adjust(line.edition.id, 1n)}
              >
                +1
              </Button>
            </div>
            <EditOutcome edits={edits} />
            <MoveButtons
              reorder={reorder}
              group={reorderGroup(
                groups.find((group) => group.lines.includes(line))!
              )}
              id={line.edition.id}
              disabled={edits.gone || !edits.quantity(line.edition.id)}
            />
            {wants && line.elsewhere !== ZERO && (
              <Button
                variant="primary"
                className="self-start"
                disabled={edits.gone}
                onClick={() => {
                  // The sheet closes and the Pick List opens on its card; closing that returns focus to the card's row.
                  gatherOpener.current = opener.current;
                  setSelected(null);
                  setGathering({ edition: line.edition.id });
                }}
              >
                Gather
              </Button>
            )}
            <DeckCoverControl
              isCover={line.edition.id === detail.coverId}
              busy={cover.busy || edits.gone}
              message={cover.messageFor(line.edition.id)}
              onToggle={() => {
                if (!edits.gone) void cover.toggle(line.edition.id);
              }}
            />
          </div>
          <strong>{edits.quantity(line.edition.id)} on the Deck List</strong>
          <p>{line.inDeck} in this Deck</p>
          <p>{line.elsewhere} owned elsewhere</p>
          {holdings.failed || places.failed ? (
            <p>Locations couldn't be loaded.</p>
          ) : !holdings.value || !places.value ? (
            <p>Loading Locations…</p>
          ) : (
            holdings.value.map((r) => (
              <p key={r.locationId} className="ml-4 text-meta text-text-muted">
                {r.quantity} in{" "}
                {places.value?.nodes.find((n) => n.id === r.locationId)?.name}
              </p>
            ))
          )}
          <p>{line.notOwned} not owned</p>
        </Dialog>
      )}
      {wants && (
        <CompleteDeckPanel
          open={completing}
          onClose={() => setCompleting(false)}
          returnFocus={completeButton}
          toGo={toGo}
          onWantList={onWantList}
        >
          {elsewhere !== ZERO && (
            <CompleteDeckWay
              title="Gather from Your Collection"
              count={BigInt(elsewhere)}
              summary="Already yours, in another Location"
              action={
                <Button
                  variant="primary"
                  disabled={edits.gone}
                  onClick={() => {
                    // The panel closes first, so the Pick List's toast and Undo can be reached.
                    setCompleting(false);
                    gatherOpener.current = completeButton.current;
                    setGathering({ edition: null });
                  }}
                >
                  Gather All
                </Button>
              }
            >
              <ul aria-label="Cards to gather" className={WAY_LIST}>
                {detail.lines
                  .filter((l) => l.elsewhere !== ZERO)
                  .map((l) => (
                    <li key={l.edition.id} className={WAY_ITEM}>
                      <span className="min-w-0 wrap-anywhere">
                        <span className="tabular-nums">{l.elsewhere}×</span>{" "}
                        {l.edition.name}
                        <span className="block text-meta text-text-muted">
                          {l.edition.set.code} {l.edition.number} ·{" "}
                          {l.edition.finish}
                        </span>
                      </span>
                      {sourcesOf(l.edition.id) && (
                        <span className="text-meta text-text-muted wrap-anywhere">
                          {sourcesOf(l.edition.id)}
                        </span>
                      )}
                    </li>
                  ))}
              </ul>
            </CompleteDeckWay>
          )}
          {(needs.loading || needs.failed) && (
            <DeckNeedStatus failed={needs.failed} onRetry={needs.retry} />
          )}
          {needs.list && needs.section && (
            <>
              <SwitchVersions
                section={needs.section}
                disabled={!edits.canSwitch}
                onSwitch={(offer) => {
                  // The panel closes first, so the toast and its Undo can take the focus.
                  setCompleting(false);
                  edits.switchVersion(offer);
                }}
              />
              <BuyTheRest
                wants={wants}
                list={needs.list}
                section={needs.section}
                needs={needs}
                open={completing}
                ready={toGet !== null}
                onBuy={() => {
                  setCompleting(false);
                  openExport(completeButton.current, "mass");
                }}
              />
            </>
          )}
        </CompleteDeckPanel>
      )}
      {wants && (
        <GatherDialog
          open={gathering !== null}
          wants={wants}
          deckId={detail.location.id}
          lines={detail.lines}
          focusEdition={gathering?.edition ?? null}
          returnFocus={gatherOpener}
          onClose={() => setGathering(null)}
          onConfirmed={(result) => {
            setGathering(null);
            gathered(
              result,
              `Moved ${copiesText(result.copies)} from ${locationsText(result.sources)} into ${detail.location.name}.`
            );
          }}
          onChanged={onStale}
        />
      )}
      {decklists && (
        <DecklistImportDialog
          key={replaces}
          open={replacing}
          decklists={decklists}
          target={{ deckId: detail.location.id, name: detail.location.name }}
          replace={(input, options) => {
            // The dialog has its answer, not the edits, and leaving the Deck drops it.
            edits.unsure = true;
            return writer.changeDeckList(input, options);
          }}
          returnFocus={replaceOpener}
          onClose={() => setReplacing(false)}
          onReplaced={(input, before, result) => {
            setReplacing(false);
            replaced((n) => n + 1);
            edits.replaced(input, before, result, detail.location.name);
          }}
          onStale={onStale}
        />
      )}
      <ExportDialog
        start={exporting}
        onClose={() => setExporting(null)}
        returnFocus={exportOpener}
        detail={detail}
        decklists={decklists}
        wants={wants}
        needs={needs}
        toGet={toGet}
        onStale={() => {
          needs.retry();
          onStale();
        }}
      />
      {deleting === tab && (
        <DeckCommand
          version={detail.location.version}
          currentName={detail.location.name}
          reload={async () => {
            const fresh = await reader.deck(
              detail.location.id,
              new AbortController().signal
            );
            if (fresh) edits.acceptLocation(fresh.location);
          }}
          title="Delete Deck"
          initialName=""
          confirmName={detail.location.name}
          close={() => setDeleting(null)}
          send={(name, { version, ...options }) =>
            writer.deleteDeck(
              {
                id: detail.location.id,
                confirmName: name,
                version: version ?? detail.location.version,
              },
              options
            )
          }
          done={(r) => {
            setDeleting(null);
            onDeleted(r.ownerRevision);
          }}
        />
      )}
    </>
  );
}
/** Calls `refocus` once the control last pressed (set `.current` to it) has left the page with the focus. Forgets
 * the control once `settled` while it is still there, so a later removal never moves focus. */
function useFocusWhenPressedLeaves(refocus: () => void, settled: boolean) {
  const pressed = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const control = pressed.current;
    if (!control) return;
    if (control.isConnected) {
      if (settled) pressed.current = null;
      return;
    }
    pressed.current = null;
    if (document.activeElement === document.body) refocus();
  });
  return pressed;
}
/** Says each Deck List outcome on the toast host with its Undo, as Pokémon's Deck builder does, so a newer toast
 * replaces the older one. Returns a function that focuses the toast's Undo (false when it isn't on screen). */
function useDeckListToast(edits: DeckEdits) {
  const kit = useToast();
  const shown = useRef<{ id: number; input: ToastInput } | null>(null);
  useEffect(() => {
    edits.onSay = (feedback: DeckListFeedback | null) => {
      if (!feedback) {
        if (shown.current) kit.dismiss(shown.current.id);
        shown.current = null;
        return;
      }
      const input: ToastInput = {
        message: feedback.message,
        // An open copy sheet says it beside its −1/+1, and the toast host is inert behind the modal: the toast stays up
        // without announcing. So does a reorder, which the Deck List said as it was made.
        announce:
          !feedback.quiet &&
          !document.querySelector("dialog[open] [data-edit-feedback]"),
        sticky: feedback.sticky,
        focus: feedback.focus,
        action: feedback.undo
          ? { label: "Undo", keepOpen: true, onAction: () => edits.undo() }
          : undefined,
      };
      shown.current = { id: kit.show(input), input };
    };
    return () => {
      edits.onSay = undefined;
      if (shown.current) kit.dismiss(shown.current.id);
      shown.current = null;
    };
  }, [edits, kit]);
  const busy = edits.undoBusy;
  useEffect(() => {
    const action = shown.current?.input.action;
    if (shown.current && action)
      kit.update(shown.current.id, {
        ...shown.current.input,
        action: { ...action, busy },
      });
  }, [busy, kit]);
  return () => (shown.current ? kit.focus(shown.current.id) : false);
}
/** The last outcome's words and its Undo inside the open copy sheet, where the toast host is inert behind the modal:
 * the sheet repeats the toast, as Pokémon's EditFeedbackLine does. Only outcomes since the sheet opened show. */
function FeedbackLine({ edits }: { edits: DeckEdits }) {
  const [since] = useState(() => edits.feedback?.id ?? 0);
  const feedback = edits.feedback;
  const shown =
    !edits.error && !edits.savingEdits && feedback && feedback.id > since
      ? feedback
      : null;
  const words = useRef<HTMLParagraphElement>(null);
  const pressed = useFocusWhenPressedLeaves(
    () => shown && words.current?.focus(),
    !edits.undoBusy
  );
  return (
    <>
      {/* React leaves identical text untouched, so a screen reader would not repeat it: the keyed span remounts. A reorder's
          words, already said where it was made, show outside the live region. */}
      {shown?.quiet && (
        <p key={shown.id} className="m-0">
          {shown.message}
        </p>
      )}
      <p
        ref={words}
        tabIndex={-1}
        aria-live="polite"
        data-edit-feedback
        className="m-0"
      >
        {shown && !shown.quiet && <span key={shown.id}>{shown.message}</span>}
      </p>
      {shown?.undo && (
        <Button
          variant="quiet"
          aria-disabled={edits.undoBusy || undefined}
          onClick={(event) => {
            pressed.current = event.currentTarget;
            edits.undo();
          }}
        >
          Undo
        </Button>
      )}
    </>
  );
}
/** The Library popup's −1 / N on Deck List / +1 for the Edition shown, as in Pokémon's, with what came of each step. */
function LibraryDeckList({
  edits,
  creation,
  edition,
  onChange,
}: {
  edits: DeckEdits;
  /** A new Deck that couldn't be created holds every step back. */
  creation: { notice: string; retry: () => void };
  edition: Edition;
  onChange: (id: string, delta: bigint) => void;
}) {
  const headingId = useId();
  return (
    <section
      aria-labelledby={headingId}
      className="flex flex-col items-start gap-1.5"
    >
      <h3 id={headingId} className={HEADING}>
        Deck List
      </h3>
      <DeckListStepper
        cardName={`${edition.name} ${edition.finish}`}
        quantity={edits.quantity(edition.id)}
        disabled={edits.gone}
        onChange={(delta) => onChange(edition.id, delta)}
      />
      {creation.notice ? (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="m-0">{creation.notice}</p>
          <Button onClick={creation.retry}>Retry</Button>
        </div>
      ) : (
        <EditOutcome edits={edits} />
      )}
    </section>
  );
}
/** What came of the last step, inside an open dialog: it comes after the steps, so its words and Undo never move them. */
function EditOutcome({ edits }: { edits: DeckEdits }) {
  return (
    <>
      <div className="flex min-h-control flex-wrap items-center gap-2 phone:min-h-control-phone">
        {edits.savingEdits && !edits.error && (
          <p role="status" className="m-0">
            Saving changes…
          </p>
        )}
        <FeedbackLine edits={edits} />
      </div>
      {edits.error && (
        <div role="alert" className="flex flex-col items-start gap-2">
          <p className="m-0">{edits.error}</p>
          {edits.canRetry && (
            <Button onClick={() => edits.retry()}>Retry</Button>
          )}
        </div>
      )}
    </>
  );
}
/** Sends a cover change, with the server's refusals as outcomes. */
async function saveCover(
  writer: DeckWriter,
  deckId: string,
  { editionId, expectedEditionId, idempotencyKey }: CoverChange
): Promise<CoverOutcome> {
  try {
    const { coverId } = await writer.setDeckCover(
      { deckId, editionId, expectedEditionId },
      { signal: new AbortController().signal, idempotencyKey }
    );
    return { kind: "saved", coverId };
  } catch (e) {
    switch (e instanceof DeckError ? e.code : null) {
      case "STALE_DECK_COVER":
      case "IDEMPOTENCY_KEY_REUSED":
        return { kind: "changed" };
      case "COVER_NOT_ON_DECK_LIST":
        return { kind: "unlisted" };
      case "DECK_NOT_FOUND":
        return { kind: "missing" };
      default:
        return { kind: "unknown" };
    }
  }
}
/** Refusals the server returns without applying anything. Any other failure leaves the outcome unknown. */
function definitive(e: unknown) {
  return (
    e instanceof DeckError &&
    [
      "STALE_LOCATION",
      "INVALID_LOCATION_NAME",
      "LOCATION_NAME_CONFLICT",
      "LOCATION_NAME_CONFIRMATION_MISMATCH",
      "DECK_NOT_FOUND",
      "IDEMPOTENCY_KEY_REUSED",
      // Deleting: raised inside the rolled-back transaction, after the replay
      // check (api/app/core/decks/deck_deletion.py:59, :106; replay at :74).
      "UNSORTED_UNAVAILABLE",
      "QUANTITY_OVERFLOW",
    ].includes(e.code)
  );
}
type CreatedDeck = { location: DeckDetail["location"]; ownerRevision: number };
export function DeckCommand({
  open = true,
  returnFocus,
  title,
  action = title,
  initialName,
  confirmName,
  version,
  currentName,
  reload,
  send,
  close,
  done,
}: {
  open?: boolean;
  returnFocus?: React.RefObject<HTMLElement | null>;
  title: string;
  /** The submit button's label, when it differs from the title. */
  action?: string;
  initialName: string;
  confirmName?: string;
  version?: number;
  /** The Deck's name now, so a version change can be told apart from a rename. */
  currentName?: string;
  reload?: () => Promise<void>;
  send: (
    name: string,
    options: {
      signal: AbortSignal;
      idempotencyKey: string;
      /** The version this attempt was first submitted against; a retry replays it. */
      version?: number;
    }
  ) => Promise<{ ownerRevision: number; location?: DeckDetail["location"] }>;
  close: () => void;
  done: (r: {
    ownerRevision: number;
    location?: DeckDetail["location"];
  }) => void;
}) {
  const [name, setName] = useState(initialName),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const lifetime = useRef({ alive: true, controller: new AbortController() });
  /** The exact first attempt. It outlives an uncertain failure so a retry replays the same payload, version and key. */
  const attempt = useRef<{
    name: string;
    key: string;
    version?: number;
    uncertain: boolean;
  } | null>(null);
  const [changedMeanwhile, setChangedMeanwhile] = useState(false);
  const guard = useRef(false);
  const currentVersion = useRef(version);
  const [changed, setChanged] = useState(false);
  /** The name the collector last saw; a different current name that their own request did not set is a rename. */
  const seenName = useRef(currentName);
  const sentName = useRef<string | undefined>(undefined);
  const nameField = useRef<HTMLInputElement>(null);
  const [focusName, requestNameFocus] = useState(0);
  const form = useRef<HTMLFormElement>(null);
  const [focusRetry, requestRetryFocus] = useState(0);
  useEffect(() => {
    if (focusRetry && !busy)
      form.current
        ?.querySelector<HTMLButtonElement>('button[type="submit"]')
        ?.focus();
  }, [focusRetry, busy]);
  useEffect(() => {
    if (currentVersion.current === version) return;
    currentVersion.current = version;
    // A request in flight is the collector's own: its result decides whether
    // this change came from it or from elsewhere.
    if (guard.current) return;
    if (attempt.current?.uncertain) {
      // The first attempt may have applied: only its replay can say, so the note names no source for the change.
      setChangedMeanwhile(true);
      return;
    }
    setChanged(true);
    attempt.current = null;
    setError("");
    requestNameFocus((n) => n + 1);
  }, [version]);
  useEffect(() => {
    if (focusName && !busy) {
      nameField.current?.focus();
      nameField.current?.select();
    }
  }, [focusName, busy]);
  useEffect(() => {
    const run = lifetime.current;
    return () => {
      run.alive = false;
      run.controller.abort();
    };
  }, []);
  async function save() {
    if (guard.current) return;
    guard.current = true;
    setBusy(true);
    setError("");
    if (!attempt.current) {
      // A new attempt starts without the last one's notes.
      setChanged(false);
      setChangedMeanwhile(false);
      seenName.current = currentName;
      sentName.current = name;
    }
    attempt.current ??= {
      name,
      key: crypto.randomUUID(),
      version,
      uncertain: false,
    };
    const sent = attempt.current;
    const submittedVersion = sent.version;
    const controller = lifetime.current.controller;
    try {
      const r = await send(sent.name, {
        signal: lifetime.current.controller.signal,
        idempotencyKey: sent.key,
        version: sent.version,
      });
      if (lifetime.current.alive && !controller.signal.aborted) {
        if (
          !r.location ||
          sent.uncertain ||
          currentVersion.current === submittedVersion ||
          r.location.version === currentVersion.current
        )
          done(r);
        else {
          // The version moved on past what this request produced.
          attempt.current = null;
          setChanged(true);
          requestNameFocus((n) => n + 1);
        }
      }
    } catch (e) {
      if (lifetime.current.alive && !controller.signal.aborted) {
        if (!definitive(e)) {
          // Applied or not, unknown: keep the exact attempt and key so a
          // retry replays it instead of applying it a second time.
          sent.uncertain = true;
          if (currentVersion.current !== submittedVersion)
            setChangedMeanwhile(true);
          requestRetryFocus((n) => n + 1);
          setError(
            "Your last change may not have been saved. Try again to check safely."
          );
          return;
        }
        if (currentVersion.current !== submittedVersion) {
          // The Deck changed while this request was in flight and it did not
          // succeed, so the change cannot be attributed to it.
          attempt.current = null;
          setChanged(true);
          setError("");
          requestNameFocus((n) => n + 1);
          return;
        }
        if (e instanceof DeckError && e.code === "STALE_LOCATION") {
          attempt.current = null;
          setChanged(true);
          try {
            await reload?.();
          } catch {
            setError("Unable to reload this Deck. Try again.");
          }
          requestNameFocus((n) => n + 1);
          return;
        }
        attempt.current = null;
        requestNameFocus((n) => n + 1);
        setError(
          e instanceof DeckError
            ? ((
                {
                  INVALID_LOCATION_NAME:
                    "Choose a name between 1 and 120 characters.",
                  LOCATION_NAME_CONFLICT:
                    "A Location with this name already exists.",
                  STALE_LOCATION:
                    "This Deck changed. Close this dialog and reload before trying again.",
                  LOCATION_NAME_CONFIRMATION_MISMATCH:
                    "Type the Deck name exactly.",
                  UNSORTED_UNAVAILABLE:
                    "Nothing was deleted: your top-level Unsorted can't hold cards. Make it a Storage Leaf in Collection, then try again.",
                  QUANTITY_OVERFLOW:
                    "This Deck can't be deleted: its cards would exceed the most copies one Location can hold.",
                } as Partial<Record<string, string>>
              )[e.code] ?? "Unable to save this change. Retry.")
            : "Unable to save this change. Retry."
        );
      }
    } finally {
      guard.current = false;
      if (lifetime.current.alive) setBusy(false);
    }
  }
  // Named only when the Deck's name is now different from what the collector saw and their own request did not set it.
  const renamed =
    changed &&
    currentName !== undefined &&
    currentName !== seenName.current &&
    currentName.trim() !== sentName.current?.trim();
  const locked = busy || !!attempt.current;
  return (
    <Dialog
      open={open}
      title={title}
      onClose={close}
      returnFocus={returnFocus}
      history
    >
      <form
        ref={form}
        onSubmit={(e) => {
          e.preventDefault();
          void save();
        }}
        className="flex flex-col gap-4"
      >
        {changed && (
          <p>{renamed ? "This Deck was renamed." : "This Deck changed."}</p>
        )}
        {changedMeanwhile && attempt.current && (
          <p>This Deck changed. Retry checks your last change first.</p>
        )}
        {confirmName && (
          <p>
            Its cards return to Unsorted. Type {confirmName} exactly to delete
            this Deck.
          </p>
        )}
        <TextField
          label="Deck Name"
          value={name}
          disabled={locked}
          ref={nameField}
          data-autofocus={locked ? undefined : ""}
          onChange={(e) => {
            setName(e.target.value);
            setError("");
          }}
        />
        {error && <p role="alert">{error}</p>}
        <div className="flex justify-end gap-2">
          <Button onClick={close}>Cancel</Button>
          <Button
            variant={confirmName ? "danger" : "primary"}
            type="submit"
            data-autofocus={locked ? "" : undefined}
            disabled={
              busy ||
              (!attempt.current &&
                (!name.trim() ||
                  (confirmName !== undefined && name !== confirmName)))
            }
          >
            {busy ? "Saving…" : error && attempt.current ? "Retry" : action}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
