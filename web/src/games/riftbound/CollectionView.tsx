import { Ellipsis, Plus, Settings } from "lucide-react";
import { LocationWriteDialog, type LocationAction } from "./LocationWrites";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { PageHeader } from "../../shell/PageHeader";
import { Button } from "../../ui/Button";
import { ScrollArea } from "../../ui/ScrollArea";
import { SearchField } from "../../ui/SearchField";
import { Dialog } from "../../ui/Dialog";
import { CopyTile } from "../../ui/CopyTile";
import { LocationNav } from "../../workspace/LocationNav";
import { indexLocations } from "../../workspace/locationTree";
import { MOBILE_QUERY, useMediaQuery } from "../../workspace/media";
import {
  collectionKey,
  pageTiles,
  plural,
  selectedCopies,
  type CollectionQuery,
  type CollectionReader,
  type HoldingRow,
  type PageHolding,
  type SelectedCopies,
} from "./collection";
import { isTileSelected } from "../../workspace/selectionModel";
import type { SelectionSummary } from "../../workspace/selectionModel";
import { useSelection, type TileGesture } from "../../workspace/useSelection";
import { useTileMarquee } from "./tileMarquee";
import { Menu, MORE_BUTTON } from "../../ui/Menu";
import { Icon } from "../../ui/Icon";
import { useLift, useToast } from "../../ui/Toast";
import { CollectionWriteDialog } from "./CollectionWrites";
import { StaleNotice } from "./StaleNotice";
import type { CollectionWriter, WriteResult, UndoRecord } from "./collection";
import { useRead } from "./read";
import { place } from "./catalog";
import { scopedPrefix } from "../../gameScope";
import { ViewButton } from "../../workspace/GalleryControls";
import {
  DEFAULT_DISPLAY,
  type DisplayPrefs,
} from "../../workspace/galleryModel";
import {
  CARD_SIZE,
  ON_OFF,
  accountPreferencesKey,
  useAccountPreferences,
  type PreferenceRules,
  type PreferencesPort,
} from "../../workspace/accountPreferences";

/** Card size and Names, Riftbound's Collection preferences on the account (#793), as Pokémon keeps its display
 * choices. This browser keeps the last ones under a Riftbound key, written when they change, so the page draws them at
 * once; signed in to the Riftbound API, they follow the account once Collection is first shown. Riftbound has no
 * prices, so Prices stays off. */
const DISPLAY_RULES: PreferenceRules = { card_size: CARD_SIZE, names: ON_OFF };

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
        return { card_size: stored?.size, names: stored?.names };
      } catch {
        return {};
      }
    },
    active
  );
  const [first] = useState(fields);
  const display: DisplayPrefs = {
    ...DEFAULT_DISPLAY,
    size: fields.card_size as DisplayPrefs["size"],
    names: fields.names as boolean,
  };
  useEffect(() => {
    if (fields === first) return;
    try {
      localStorage.setItem(
        key,
        JSON.stringify({ size: fields.card_size, names: fields.names })
      );
    } catch {
      /* The choice lasts for this visit. */
    }
  }, [key, fields, first]);
  return [
    display,
    (next: DisplayPrefs) => change({ card_size: next.size, names: next.names }),
  ] as const;
}
export function CollectionView({
  reader,
  writer,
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
}: {
  reader: CollectionReader;
  writer?: CollectionWriter;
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
}) {
  const clickedLocationTool = useRef<HTMLButtonElement | null>(null);
  const locationOpener = useRef<HTMLElement | null>(null);
  const pendingLocationFocus = useRef<{
    viewKey: string;
    id?: string;
    label?: string;
  } | null>(null);
  const [locationAction, setLocationAction] = useState<LocationAction | null>(
    null
  );
  const actionsRef = useRef<HTMLElement | null>(null);
  const [detailsOpen, setDetailsOpen] = useState(true);
  const [action, setAction] = useState<{
    mode: "move" | "remove";
    copies: SelectedCopies[];
  } | null>(null);
  const phone = useMediaQuery(MOBILE_QUERY);
  const selectionLift = useLift("selection");
  const [drawer, setDrawer] = useState(false);
  const [expanded, setExpanded] = useState<Set<string>>(new Set());
  const opener = useRef<HTMLButtonElement>(null);
  const selectedOpener = useRef<HTMLElement | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const focusAfterWrite = useRef(false);
  const [display, setDisplay] = useDisplay(reader.owner, preferences, active);
  const viewKey = collectionKey(reader.owner, query);
  const key = JSON.stringify([viewKey, revision]);
  const trees = useRead(
    JSON.stringify(["riftbound", "locations", reader.owner, revision]),
    useCallback((s) => reader.locations(s), [reader]),
    active
  );
  const listing = useRead(
    key,
    useCallback(
      (s) => reader.list(query, s),
      [reader, query.location, query.search, query.page, query.sort]
    ),
    active
  );
  const nodes = trees.value?.nodes;
  const pageOutOfRange =
    !!listing.value && query.page > Math.max(1, listing.value.pages);
  useEffect(() => {
    if (
      active &&
      listing.value &&
      query.page > Math.max(1, listing.value.pages)
    ) {
      skipHeadingFocus.current = true;
      onQuery({ ...query, page: Math.max(1, listing.value.pages) }, true);
    }
  }, [active, listing.value, query, onQuery]);
  const page = listing.value && !pageOutOfRange ? listing.value : null;
  const tiles = useMemo(() => {
    const holdings = pageTiles(page?.rows ?? []);
    return { holdings, byKey: new Map(holdings.map((h) => [h.key, h])) };
  }, [page]);
  // Riftbound's phone keeps its own tap: it selects the copy and shows its details. So the shared hook runs its
  // desktop gestures at every width, and a Select mode tap is sent as a toggle (`gesture`).
  const selection = useSelection<PageHolding>({
    holdings: tiles.holdings,
    byKey: tiles.byKey,
    status: page ? "ready" : listing.failed ? "error" : "loading",
    scope: viewKey,
    mobile: false,
    active,
  });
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
  const band = useTileMarquee(marqueeArea, grid, selection.marquee);
  const inspected = active ? selection.inspected : null;
  const selected = inspected?.holding.row ?? null;
  const anySelected = active && selection.summary.copies > 0;
  const inspector = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (inspector.current) inspector.current.scrollTop = 0;
  }, [inspected?.holding.key]);
  useEffect(() => {
    if (focusAfterWrite.current && !anySelected) {
      focusAfterWrite.current = false;
      heading.current?.focus();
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
  const index = useMemo(() => indexLocations(nodes ?? []), [nodes]);
  useEffect(() => {
    const pending = pendingLocationFocus.current;
    if (!pending || !nodes) return;
    pendingLocationFocus.current = null;
    if (!active || pending.viewKey !== viewKey) return;
    const target = pending.id
      ? document.getElementById(pending.id)
      : [...document.querySelectorAll<HTMLElement>("button")].find(
          (button) =>
            button.getAttribute("aria-label") === pending.label &&
            button.getClientRects().length > 0
        );
    if (target?.getClientRects().length) target.focus();
    else heading.current?.focus();
  }, [nodes, active, viewKey]);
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
        onQuery({ ...query, location: "all", page: 1 }, true);
        // The view-key effect focuses the heading after the drawer has closed.
      }
    }
  }, [active, nodes, query, onQuery]);
  const skipHeadingFocus = useRef(false);
  const lastKey = useRef(viewKey);
  useEffect(() => {
    if (viewKey !== lastKey.current) {
      lastKey.current = viewKey;
      if (
        active &&
        !skipHeadingFocus.current &&
        document.activeElement?.tagName !== "INPUT"
      )
        heading.current?.focus();
      skipHeadingFocus.current = false;
    }
  }, [viewKey, active]);
  useEffect(() => {
    if (!active) {
      selection.clear();
      setDrawer(false);
      setAction(null);
      setLocationAction(null);
    }
  }, [active, selection.clear]);
  useEffect(() => {
    setAction(null);
    setLocationAction(null);
  }, [viewKey]);
  function choose(location: string) {
    skipHeadingFocus.current =
      phone && (location !== query.location || query.page !== 1);
    selection.clear();
    onQuery({ ...query, location, page: 1 });
    setDrawer(false);
  }
  function beginAction(mode: "move" | "remove") {
    const copies = selectedCopies(selection.selected, tiles.byKey);
    if (!copies.length) return;
    setDetailsOpen(false);
    setAction({ mode, copies });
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
      <Button
        variant="quiet"
        icon={Settings}
        label="Manage Locations"
        onClick={(e) =>
          openLocation("manage", undefined, undefined, e.currentTarget)
        }
      />
    </div>
  );
  const nav = (touch = false) =>
    trees.failed ? (
      <Failure retry={trees.retry}>Locations couldn't be loaded.</Failure>
    ) : !nodes ? (
      <p role="status">Loading Locations…</p>
    ) : (
      <div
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
          hrefFor={(location) => hrefFor({ ...query, location, page: 1 })}
          onChoose={choose}
          idPrefix={touch ? "riftbound-drawer" : "riftbound-sidebar"}
          touch={touch}
          onAddChild={
            writer
              ? (id) => {
                  const n = index.byId.get(id);
                  if (n?.name === "Unsorted" && n.parent_id === null)
                    openLocation(
                      "restricted",
                      id,
                      undefined,
                      clickedLocationTool.current ?? undefined
                    );
                  else
                    openLocation(
                      "create",
                      undefined,
                      id,
                      clickedLocationTool.current ?? undefined
                    );
                }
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
  const details = selected && (
    <div className="flex min-w-0 flex-col gap-2 [&_p]:m-0 [&_p]:text-meta">
      <Art key={selected.edition.id} row={selected} />
      <h2 className="m-0 text-heading font-semibold">
        {selected.edition.name}
      </h2>
      <p>{place(selected.edition, " · ")}</p>
      <p>
        <span className="text-text-muted">Variant</span>{" "}
        <span className="font-medium">{selected.edition.finish}</span>
      </p>
      <p>
        {[selected.edition.domain, selected.edition.type]
          .filter(Boolean)
          .join(" · ")}
      </p>
      <div role="separator" className="my-2 border-t border-border" />
      {holdings.failed ? (
        <Failure retry={holdings.retry}>Locations couldn't be loaded.</Failure>
      ) : !holdings.value ? (
        <p role="status">Loading quantities…</p>
      ) : (
        holdings.value.map((row) => (
          <p key={row.locationId}>
            {index.path(row.locationId)} · {row.quantity}
          </p>
        ))
      )}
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
        </aside>
        <main
          data-collection-content
          className="min-w-0 flex-1 p-7 phone:p-4 phone:[&_h1]:text-heading"
        >
          <div className="mb-4 hidden gap-2 phone:flex">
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
          </div>
          <div className="mb-5 flex items-baseline gap-4 phone:flex-wrap phone:gap-y-2 [&>div]:mb-0">
            <PageHeader
              headingRef={heading}
              title={
                query.location === "all"
                  ? "All Owned"
                  : (index.byId.get(query.location)?.name ?? "Location")
              }
            />
            {listing.value && (
              <p className="m-0 text-meta text-text-subtle tabular-nums">
                {plural(listing.value.totals.copies, "copy", "copies")} ·{" "}
                {plural(listing.value.totals.editions, "edition", "editions")}
              </p>
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="max-w-105 min-w-0 flex-[1_1_180px]">
              <SearchField
                label="Search your cards"
                placeholder="Search your cards…"
                value={query.search}
                onChange={(e) => {
                  onQuery({ ...query, search: e.target.value, page: 1 }, true);
                }}
              />
            </div>
            <div className="ml-auto flex items-center gap-2">
              <ViewButton
                sort={query.sort}
                onSortChange={(sort) => {
                  // Focus stays on the control, so the collector can try the next order.
                  skipHeadingFocus.current = true;
                  onQuery({ ...query, sort, page: 1 });
                }}
                display={display}
                onDisplayChange={setDisplay}
                prices={false}
              />
              {onImport && (
                <Menu
                  label="More Collection Actions"
                  trigger={<Icon icon={Ellipsis} />}
                  triggerClassName={MORE_BUTTON}
                  items={[{ label: "Import…", onSelect: onImport }]}
                />
              )}
            </div>
          </div>
          {reader.revision && (
            <StaleNotice
              owner={reader.owner}
              readRevision={reader.revision}
              shown={page && !listing.refreshing ? page.ownerRevision : null}
              tree={
                trees.value && !trees.refreshing
                  ? trees.value.ownerRevision
                  : null
              }
              viewKey={viewKey}
              onReload={onReload}
              heading={heading}
              active={active}
              busy={action !== null}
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
              {listing.failed ? (
                <Failure
                  retry={() => {
                    selection.clear();
                    listing.retry();
                  }}
                >
                  Cards couldn't be loaded.
                </Failure>
              ) : !listing.value || pageOutOfRange ? (
                <p role="status">Loading Collection…</p>
              ) : listing.value.collectionEmpty ? (
                <div role="status">
                  <p>No cards in your Collection yet.</p>
                  <div className="flex flex-wrap gap-2">
                    <Button onClick={onCatalog}>Browse Catalog</Button>
                    {onImport && (
                      <Button onClick={onImport}>
                        Import from Another Tracker
                      </Button>
                    )}
                  </div>
                </div>
              ) : !listing.value.rows.length ? (
                <div role="status">
                  <p>
                    {query.search
                      ? "No cards match your search."
                      : "No cards in this Location."}
                  </p>
                  {query.search && (
                    <Button
                      onClick={() =>
                        onQuery({ ...query, search: "", page: 1 }, true)
                      }
                    >
                      Clear Search
                    </Button>
                  )}
                </div>
              ) : (
                <>
                  <ul
                    ref={grid}
                    className={`m-0 grid list-none ${display.size === "medium" ? "grid-cols-[repeat(auto-fill,minmax(var(--tile-medium),1fr))]" : "grid-cols-[repeat(auto-fill,minmax(var(--tile-small),1fr))]"} gap-x-(--tile-gap-column) gap-y-(--tile-gap-row) p-0`}
                  >
                    {tiles.holdings.flatMap((holding) =>
                      Array.from({ length: holding.copies }, (_, ordinal) => {
                        const { row } = holding;
                        const tile = {
                          holding,
                          ordinal,
                          index: holding.start + ordinal,
                        };
                        return (
                          <li
                            key={JSON.stringify([
                              row.locationId,
                              row.edition.id,
                              row.copies.first + ordinal,
                            ])}
                            className="min-w-0"
                          >
                            <CopyTile
                              className="w-full [&_img]:object-contain"
                              label={`${row.edition.name}, ${place(row.edition)}, ${row.edition.finish}, ${index.byId.get(row.locationId)?.name ?? "Location"}`}
                              title={row.edition.name}
                              name={row.edition.name}
                              setName={row.edition.set.name}
                              // A set with no printed code shows its name on the Names line.
                              setCode={row.edition.set.code || undefined}
                              collectorNumber={row.edition.number}
                              variant={row.edition.finish}
                              imageUrl={row.edition.art}
                              names={display.names}
                              caption={index.byId.get(row.locationId)?.name}
                              selected={isTileSelected(
                                selection.selected,
                                holding.key,
                                ordinal
                              )}
                              onClick={(e) => {
                                selectedOpener.current = e.currentTarget;
                                setDetailsOpen(
                                  !(phone && selection.selectMode)
                                );
                                selection.activate(tile, gesture(e));
                              }}
                              onKeyDown={(event) => {
                                // Space toggles this copy; Enter selects only it.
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
                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    <Button
                      disabled={query.page <= 1}
                      onClick={() =>
                        onQuery({ ...query, page: query.page - 1 })
                      }
                    >
                      Previous Page
                    </Button>
                    <span>
                      Page {query.page} of {listing.value.pages}
                    </span>
                    <Button
                      disabled={query.page >= listing.value.pages}
                      onClick={() =>
                        onQuery({ ...query, page: query.page + 1 })
                      }
                    >
                      Next Page
                    </Button>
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
                  {details ?? (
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
      <Dialog
        open={active && drawer && phone}
        title="Locations"
        side="left"
        onClose={() => setDrawer(false)}
        returnFocus={opener}
      >
        <div className="mb-4 flex justify-end">{locationTools}</div>
        {nav(true)}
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
              onQuery({ ...query, location: "all", page: 1 }, true);
              locationOpener.current = phone ? opener.current : heading.current;
            }
            onConfirmed?.(result, message);
          }}
        />
      )}
      <Dialog
        open={!!selected && phone && !action && detailsOpen}
        title={selected?.edition.name ?? "Card Details"}
        onClose={() =>
          selection.selectMode ? setDetailsOpen(false) : selection.clear()
        }
        returnFocus={selectedOpener}
      >
        {details}
        {/* Many selected copies move together from the selection bar's Actions. */}
        {writer && selection.summary.copies === 1 && (
          <div className="mt-4 flex gap-2">
            <Button onClick={() => beginAction("move")}>Move…</Button>
            <Button onClick={() => beginAction("remove")}>Remove…</Button>
          </div>
        )}
      </Dialog>
      {anySelected && writer && (
        <SelectionActions
          summary={selection.summary}
          actionsRef={actionsRef}
          onMove={() => beginAction("move")}
          onRemove={() => beginAction("remove")}
          onDetails={() => setDetailsOpen(true)}
          onClear={() => {
            selection.clear();
            heading.current?.focus();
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
          returnFocus={actionsRef}
          onClose={() => setAction(null)}
          onConfirmed={(result, message, undo) => {
            focusAfterWrite.current = true;
            onConfirmed?.(result, message, undo);
            selection.clear();
          }}
        />
      )}
    </div>
  );
}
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
function Art({ row }: { row: HoldingRow }) {
  const [broken, setBroken] = useState(false);
  return row.edition.art && !broken ? (
    <img
      src={row.edition.art}
      onError={() => setBroken(true)}
      alt={`${row.edition.name} card art`}
      className={`w-full rounded-card object-contain ${row.edition.orientation === "landscape" ? "aspect-[7/5]" : "aspect-(--tile-aspect)"}`}
    />
  ) : (
    <div
      role="img"
      aria-label={`Artwork unavailable for ${row.edition.name}`}
      className="flex aspect-(--tile-aspect) items-center justify-center rounded-card bg-surface-raised text-meta"
    >
      Artwork unavailable
    </div>
  );
}

function SelectionActions({
  summary,
  onMove,
  onRemove,
  onClear,
  onDetails,
  actionsRef,
}: {
  summary: SelectionSummary;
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
          { label: "Move…", onSelect: onMove },
          { label: "Remove…", onSelect: onRemove },
          { label: "Clear Selection", onSelect: onClear },
        ]}
      />
    </div>
  );
}
