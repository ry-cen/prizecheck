import { DecksView } from "./DecksView";
import type { DeckReader, DeckWants, DeckWriter } from "./decks";
import type { DeckLists } from "./decklist";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BookOpen, LayoutGrid, Layers } from "lucide-react";
import { Button } from "../../ui/Button";
import { SearchField } from "../../ui/SearchField";
import {
  FoldedFilters,
  showFilter,
  type FoldedFilter,
} from "../../ui/FoldedFilters";
import { Dialog } from "../../ui/Dialog";
import { CardArt, CardPopup } from "../../ui/CardPopup";
import { Icon } from "../../ui/Icon";
import { ROOT, LINE } from "../../ui/CopyTile";
import { GameSwitch } from "../../shell/GameSwitch";
import { PageHeader } from "../../shell/PageHeader";
import { AccountControls, type Account } from "./AccountControls";
import { PRIMARY } from "../../public/controls";
import { SIGN_IN_PATH } from "../../public/publicRoutes";
import {
  clearFailureFromAddress,
  failureInAddress,
} from "../../signInMessages";
import { useCardFilters } from "./cardFilters";
import {
  emptyQuery,
  failureKind,
  listKey,
  place,
  type CatalogReader,
  type Query,
} from "./catalog";
import {
  parseView,
  supportedView,
  viewHash,
  withoutMode,
  type View,
} from "./navigation";
import { CollectionView } from "./CollectionView";
import { Art } from "./DeckListViews";
import { emptyCollectionQuery, type CollectionReader } from "./collection";
import { ToastProvider } from "../../ui/Toast";
import {
  CollectionWriteDialog,
  useCollectionFeedback,
} from "./CollectionWrites";
import type { CollectionWriter } from "./collection";
import { useRead } from "./read";
import { AddQueueAccount } from "../../catalog/useStoredAddQueue";
import { useCatalogAdd } from "./CatalogAdd";
import { PINNED_CLEARANCE, PinnedControls } from "../../catalog/PinnedControls";
import { CollectionImport } from "../../collectionImport/CollectionImport";
import type { CollectionImportPort } from "../../collectionImport/importPort";
import type { PreferencesPort } from "../../workspace/accountPreferences";
import type { WantListCountingPort } from "../../settings/WantListCountingSection";
import { SettingsPage } from "./SettingsPage";

/** An entry reached without navigate() (first load, a native link, Back to it) carries no game; never replace another game's state.
 * A link's old Catalog `mode` is dropped from it first. */
function stampGame(game: string) {
  const bare = withoutMode(location.hash);
  if (bare) history.replaceState(history.state, "", bare);
  const state = history.state;
  if (state && typeof state === "object" && "game" in state) return;
  history.replaceState(
    { ...(state && typeof state === "object" ? state : {}), game },
    ""
  );
}

export function RiftboundApp(props: {
  reader: CatalogReader;
  collection?: CollectionReader;
  writer?: CollectionWriter;
  decks?: DeckReader & DeckWriter;
  /** The Want List, Pick Lists and Gather; offered only beside the Decks and a Collection writer, whose Undo they use. */
  wants?: DeckWants;
  /** Decklist Import and export; offered only beside the Decks. */
  decklists?: DeckLists;
  /** Collection Import, for an entry whose Collection the import routes serve. */
  imports?: CollectionImportPort;
  /** The collector's account preferences, for an entry signed in to the Riftbound API. */
  preferences?: PreferencesPort;
  /** The collector's account settings, for the Settings page of an entry signed in to the Riftbound API. */
  settings?: WantListCountingPort;
  /** The signed-in collector, for the header's account menu. */
  account?: Account;
}) {
  // Keyed by game and owner: the game-scoped hooks inside (the stored Add queue) serve one game for their life.
  const key = `riftbound:${props.collection?.owner ?? "catalog"}`;
  return (
    <AddQueueAccount.Provider value={props.collection?.owner ?? null}>
      <ToastProvider key={key}>
        <RiftboundComposition key={key} {...props} />
      </ToastProvider>
    </AddQueueAccount.Provider>
  );
}
function RiftboundComposition({
  reader,
  collection,
  writer,
  decks,
  wants,
  decklists,
  imports,
  preferences,
  settings,
  account,
}: {
  reader: CatalogReader;
  collection?: CollectionReader;
  writer?: CollectionWriter;
  decks?: DeckReader & DeckWriter;
  wants?: DeckWants;
  decklists?: DeckLists;
  imports?: CollectionImportPort;
  preferences?: PreferencesPort;
  settings?: WantListCountingPort;
  account?: Account;
}) {
  // The Decks view needs the Collection beside it: the controls, the view and the route all follow this one adapter.
  const decksAdapter = collection && decks ? { collection, decks } : undefined;
  const wantsAdapter = decksAdapter && writer ? wants : undefined;
  // Collection Import adds to the collector's Collection, so it needs one beside it.
  const importer = collection && writer ? imports : undefined;
  const supports = useMemo(
    () => ({
      collection: !!collection,
      imports: !!importer,
      decks: !!decksAdapter,
      wants: !!wantsAdapter,
      settings: !!settings,
    }),
    [collection, importer, decksAdapter, wantsAdapter, settings]
  );
  const [view, setView] = useState(() =>
    supportedView(parseView(location.hash), supports)
  );
  const [revision, setRevision] = useState(1);
  const [reloads, setReloads] = useState(0);
  // The views read again whenever this changes: a write confirmed here raises `revision`, a Reload after a change
  // made elsewhere raises `reloads`. Neither ever falls, so their sum changes whenever either does.
  const reads = revision + reloads;
  const reload = useCallback(() => setReloads((n) => n + 1), []);
  const [adding, setAdding] = useState<string | null>(null);
  const feedback = useCollectionFeedback(writer, collection, (next) =>
    setRevision((previous) => Math.max(previous, next))
  );
  const addOpener = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    setAdding(null);
  }, [view]);
  const [picking, setPicking] = useState(false);
  const picker = useRef<HTMLButtonElement>(null);
  const catalogHeading = useRef<HTMLHeadingElement>(null);
  const homeHeading = useRef<HTMLHeadingElement>(null);
  const opener = useRef<HTMLElement | null>(null);
  const stepped = useRef(false);
  const pendingDismissal = useRef(false);
  const tiles = useRef<HTMLUListElement>(null);

  useEffect(() => {
    if (!view.edition) pendingDismissal.current = false;
    if (view.edition || !stepped.current) return;
    stepped.current = false;
    if (opener.current?.isConnected) opener.current.focus();
  }, [view.edition]);

  useEffect(() => {
    stampGame(reader.scope);
    const update = () => {
      pendingDismissal.current = false;
      stampGame(reader.scope);
      setView(supportedView(parseView(location.hash), supports));
    };
    window.addEventListener("popstate", update);
    window.addEventListener("hashchange", update);
    return () => {
      window.removeEventListener("popstate", update);
      window.removeEventListener("hashchange", update);
    };
  }, [reader.scope, supports]);
  function navigate(next: View, replace = false, detail = false) {
    if (viewHash(next) === viewHash(view)) return;
    history[replace ? "replaceState" : "pushState"](
      { game: reader.scope, ...(detail ? { detail: true } : {}) },
      "",
      viewHash(next)
    );
    setView(next);
  }
  const active = !view.home && (view.section ?? "catalog") === "catalog";
  // Collection Import shows in Collection's place, so Collection stays the current tab.
  const inCollection =
    !view.home && (view.section === "collection" || view.section === "import");
  const inSettings = !view.home && view.section === "settings";
  // A failed Connect's code in the address belongs to Settings, whose Sign-Ins section reads and removes it. Anywhere
  // else it is never shown, only removed, so a later visit to Settings doesn't show an old failure.
  useEffect(() => {
    if (!inSettings && failureInAddress()) clearFailureFromAddress();
  }, [view, inSettings]);
  const settingsAt = (section?: View["settings"]): View => ({
    ...view,
    home: false,
    section: "settings",
    settings: section,
    edition: "",
  });
  useEffect(() => {
    const root = document.documentElement;
    const previous = root.style.scrollPaddingBottom;
    root.style.scrollPaddingBottom =
      "calc(var(--layout-tabbar-height) + var(--target-touch))";
    return () => {
      root.style.scrollPaddingBottom = previous;
    };
  }, []);
  const sets = useRead(
    "riftbound:sets",
    useCallback((signal) => reader.sets(signal), [reader]),
    active
  );
  const cards = useCardFilters({
    catalog: reader,
    value: view.query,
    onChange: filter,
    active,
  });
  const query = useMemo(
    () => ({ ...view.query, ...cards.value }),
    [view.query, cards.value]
  );
  const listing = useRead(
    listKey(query),
    useCallback((signal) => reader.list(query, signal), [reader, query]),
    active
  );
  const detail = useRead(
    "riftbound:edition:" + view.edition,
    useCallback(
      (signal) => reader.detail(view.edition, signal),
      [reader, view.edition]
    ),
    active && !!view.edition
  );
  const rows = listing.value?.editions ?? [];
  const shown = listing.value?.page ?? view.query.page;
  const index = rows.findIndex((e) => e.id === view.edition);
  function filter(patch: Partial<Query>) {
    navigate(
      { ...view, query: { ...view.query, ...patch, page: 1 }, edition: "" },
      true
    );
  }
  function open(id: string, element?: HTMLElement) {
    if (element) opener.current = element;
    navigate({ ...view, edition: id }, false, true);
  }
  function step(id: string) {
    const tile = tiles.current?.querySelector<HTMLElement>(
      `[data-edition-id="${CSS.escape(id)}"] button`
    );
    if (tile) opener.current = tile;
    stepped.current = true;
    navigate(
      { ...view, edition: id },
      true,
      history.state?.game === reader.scope && history.state?.detail === true
    );
  }
  function close() {
    if (pendingDismissal.current) return;
    if (
      history.state?.game === reader.scope &&
      history.state?.detail === true
    ) {
      pendingDismissal.current = true;
      history.back();
    } else {
      navigate({ ...view, edition: "" }, true);
    }
  }
  // The set's name once the sets are read; a chosen set that can't be named yet is not called "Any Set".
  const chosenSet =
    sets.value?.find((s) => s.id === view.query.set)?.name ??
    (view.query.set ? "Chosen Set" : "Any Set");
  // Show only for a collector who has a Collection.
  const catalogFilters: FoldedFilter[] = [
    ...(collection
      ? [showFilter(view.query.owned, (owned) => filter({ owned }))]
      : []),
    ...cards.filters,
    {
      label: "Set",
      value: view.query.set,
      off: "",
      chosen: chosenSet,
      // A chip's × is the only change made here; the picker chooses a set.
      onChange: () => filter({ set: "" }),
      pick: () => setPicking(true),
      pickerRef: picker,
    },
  ];
  const edition = detail.value;
  const add = useCatalogAdd({
    catalog: reader,
    collection,
    writer,
    active,
    onAdded: feedback,
  });
  return (
    <div className="min-h-dvh bg-bg font-sans text-text phone:pb-[calc(var(--layout-tabbar-height)+var(--target-touch))]">
      <a
        href="#content"
        onClick={(event) => {
          event.preventDefault();
          if (view.section === "decks" && !view.home)
            document
              .querySelector<HTMLElement>("[data-decks-content] h1")
              ?.focus();
          else if (view.section === "collection" && !view.home)
            document
              .querySelector<HTMLElement>("[data-collection-content] h1")
              ?.focus();
          else if (view.section === "import" && !view.home)
            document
              .querySelector<HTMLElement>("[data-import-content] h1")
              ?.focus();
          else if (inSettings)
            document
              .querySelector<HTMLElement>("[data-settings-content] h1")
              ?.focus();
          else (view.home ? homeHeading : catalogHeading).current?.focus();
        }}
        className="fixed left-2 top-2 z-(--layer-modal) inline-flex min-h-tap -translate-y-[calc(100%+var(--space-4))] items-center rounded-control border border-control-outline bg-surface-raised px-3 text-body font-semibold text-text no-underline focus:translate-y-0"
      >
        Skip to Content
      </a>
      <header className="sticky top-0 z-(--layer-header) box-border flex h-header items-center gap-6 border-b border-border bg-bg px-7 compact:gap-3 compact:px-4 phone:px-3">
        <Button
          variant="quiet"
          className="min-w-0 phone:-mx-3"
          onClick={() => {
            navigate({ ...view, home: true, edition: "" });
          }}
        >
          <span className="min-w-0 truncate text-meta font-bold uppercase tracking-[2px]">
            <span aria-hidden="true" className="mr-2 text-accent">
              ✦
            </span>
            PrizeCheck
          </span>
        </Button>
        <nav aria-label="Main navigation" className="phone:hidden">
          {collection && (
            <Button
              icon={LayoutGrid}
              variant="quiet"
              aria-current={inCollection ? "page" : undefined}
              onClick={() =>
                navigate({
                  ...view,
                  home: false,
                  section: "collection",
                  edition: "",
                  collection: view.collection ?? emptyCollectionQuery,
                })
              }
            >
              Collection
            </Button>
          )}
          {decksAdapter && (
            <Button
              icon={Layers}
              variant="quiet"
              aria-current={
                !view.home && view.section === "decks" ? "page" : undefined
              }
              onClick={() =>
                navigate({
                  ...view,
                  home: false,
                  section: "decks",
                  deck: "",
                  want: undefined,
                  edition: "",
                })
              }
            >
              Decks
            </Button>
          )}
          <Button
            icon={BookOpen}
            variant="quiet"
            aria-current={active ? "page" : undefined}
            onClick={() =>
              navigate({
                ...view,
                home: false,
                section: view.section ? "catalog" : undefined,
              })
            }
          >
            Catalog
          </Button>
        </nav>
        <div className="ml-auto flex shrink-0 items-center gap-2 phone:gap-1">
          <GameSwitch game="riftbound" look="name" />
          {account && (
            <AccountControls
              {...account}
              settings={
                settings && {
                  current: inSettings,
                  onSelect: () => navigate(settingsAt()),
                }
              }
            />
          )}
        </div>
      </header>
      {view.home && (
        <main className="px-7 py-7 phone:px-4">
          <PageHeader title="Riftbound" headingRef={homeHeading} />
          <Button
            onClick={() =>
              navigate({
                ...view,
                home: false,
                section: view.section ? "catalog" : undefined,
              })
            }
          >
            Browse Catalog
          </Button>
        </main>
      )}
      <main
        id="content"
        hidden={!active}
        className="mx-auto box-border w-full max-w-7xl min-w-0 px-7 py-7 phone:px-4 phone:py-5 phone:[&_h1]:text-heading"
      >
        <PageHeader title="Catalog" headingRef={catalogHeading} />
        {/* Riftbound's header sticks at every width, so the pinned controls and the tiles' clearance sit under it. */}
        <div className="flex min-w-0 flex-col gap-4 [--layout-sticky-top:var(--spacing-header)]">
          {add.notices}
          <PinnedControls stick="page" bar={add.bar}>
            <FoldedFilters
              filters={catalogFilters}
              notice={cards.notice}
              search={
                <SearchField
                  label="Search cards"
                  placeholder="Search by name or collector number"
                  value={view.query.search}
                  onChange={(e) => filter({ search: e.target.value })}
                />
              }
            />
          </PinnedControls>
          <p className="m-0 text-meta text-text-muted">
            Search by card name or collector number.
          </p>
          {listing.failed ? (
            failureKind(listing.error) === "denied" ? (
              <SignedOut>Sign in to see the Catalog.</SignedOut>
            ) : failureKind(listing.error) === "invalid" ? (
              <Failure
                label="Clear Search"
                retry={() => filter({ search: "" })}
              >
                That search is too long. Try a shorter one.
              </Failure>
            ) : (
              <Failure retry={listing.retry}>Cards couldn't be loaded.</Failure>
            )
          ) : !listing.value ? (
            <p role="status">Loading cards…</p>
          ) : listing.value.catalogEmpty ? (
            <p role="status">No cards in this catalog yet.</p>
          ) : !rows.length ? (
            <div role="status">
              <p>
                {view.query.owned
                  ? "No cards you own match."
                  : "No cards match your search."}
              </p>
              <Button onClick={() => filter(emptyQuery)}>Clear Filters</Button>
            </div>
          ) : (
            <section
              aria-label="Catalog results"
              className="flex flex-col gap-3"
            >
              <p className="m-0 text-meta text-text-subtle">
                {listing.value.total} Editions · Page {shown} of{" "}
                {listing.value.pages}
              </p>
              <ul
                ref={tiles}
                className={`m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(var(--tile-medium),1fr))] gap-x-(--tile-gap-column) gap-y-(--tile-gap-row) p-0 ${PINNED_CLEARANCE.page}`}
              >
                {rows.map((e) => (
                  <li
                    key={`riftbound:edition:${e.id}`}
                    data-edition-id={e.id}
                    className="relative min-w-0"
                  >
                    <button
                      type="button"
                      className={`${ROOT} w-full`}
                      aria-label={`${e.name}, ${place(e)}, ${e.finish}${add.count(e) ? `, ${add.count(e)} to add` : ""}`}
                      onClick={(event) => open(e.id, event.currentTarget)}
                    >
                      <span aria-hidden="true">
                        <Art edition={e} />
                      </span>
                      <span
                        aria-hidden="true"
                        className="box-border block h-(--tile-names-height) overflow-hidden pt-1"
                      >
                        <span className={`${LINE} text-caption leading-4`}>
                          {e.name}
                        </span>
                        <span
                          className={`${LINE} text-micro leading-3.5 text-text-subtle`}
                        >
                          {place(e)} · {e.finish}
                        </span>
                      </span>
                    </button>
                    {add.quick(e)}
                  </li>
                ))}
              </ul>
              <div className="flex items-center gap-3">
                <Button
                  disabled={shown <= 1}
                  onClick={() =>
                    navigate({
                      ...view,
                      query: { ...view.query, page: shown - 1 },
                    })
                  }
                >
                  Previous Page
                </Button>
                <Button
                  disabled={shown >= listing.value.pages}
                  onClick={() =>
                    navigate({
                      ...view,
                      query: { ...view.query, page: shown + 1 },
                    })
                  }
                >
                  Next Page
                </Button>
              </div>
            </section>
          )}
        </div>
      </main>
      {collection && (
        <CollectionView
          key={collection.owner}
          reader={collection}
          writer={writer}
          preferences={preferences}
          revision={reads}
          onConfirmed={feedback}
          onReload={reload}
          active={!view.home && view.section === "collection"}
          query={view.collection ?? emptyCollectionQuery}
          onQuery={(query, replace) =>
            navigate({ ...view, collection: query }, replace)
          }
          hrefFor={(query) => viewHash({ ...view, collection: query })}
          onCatalog={() =>
            navigate({ ...view, section: "catalog", home: false })
          }
          onImport={
            importer
              ? () => navigate({ ...view, section: "import", edition: "" })
              : undefined
          }
        />
      )}
      {importer && !view.home && view.section === "import" && (
        <div data-import-content>
          <CollectionImport
            port={importer}
            onCancel={() => navigate({ ...view, section: "collection" })}
            onLanded={(location, ownerRevision) => {
              setRevision((previous) => Math.max(previous, ownerRevision));
              navigate(
                {
                  ...view,
                  section: "collection",
                  collection: {
                    ...(view.collection ?? emptyCollectionQuery),
                    location,
                    search: "",
                    page: 1,
                  },
                },
                true
              );
            }}
          />
        </div>
      )}
      {decksAdapter && !view.home && view.section === "decks" && (
        <DecksView
          reader={decksAdapter.decks}
          writer={decksAdapter.decks}
          inventoryRevision={reads}
          catalog={reader}
          collection={decksAdapter.collection}
          id={view.deck ?? ""}
          tab={view.deckTab ?? "deck"}
          layout={view.deckLayout ?? "rows"}
          onLayout={(deckLayout) => navigate({ ...view, deckLayout }, true)}
          navigate={(deck, deckTab = "deck", replace = false) =>
            navigate({ ...view, deck, deckTab, want: undefined }, replace)
          }
          confirmed={(next) => setRevision((n) => Math.max(n, next))}
          wants={wantsAdapter}
          want={view.want}
          onWantList={(scope, replace = false) =>
            navigate({ ...view, deck: "", want: scope ?? "" }, replace)
          }
          deckHref={(deck) =>
            viewHash({ ...view, deck, deckTab: "deck", want: undefined })
          }
          gathered={(result, message) => feedback(result, message, result.undo)}
          decklists={decklists}
          settings={
            settings && {
              href: viewHash(settingsAt("decks")),
              open: () => navigate(settingsAt("decks")),
            }
          }
          onReload={reload}
        />
      )}
      {settings && inSettings && (
        <SettingsPage
          key={view.settings ?? ""}
          settings={settings}
          email={account?.email ?? null}
          section={view.settings}
        />
      )}
      <nav
        aria-label="Mobile navigation"
        className="fixed inset-x-0 bottom-0 z-(--layer-sticky) hidden h-tabbar border-t border-border bg-surface phone:flex"
      >
        {collection && (
          <button
            className="flex min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-transparent p-0 text-caption font-medium text-text-muted aria-[current=page]:text-accent-strong"
            aria-current={inCollection ? "page" : undefined}
            onClick={() =>
              navigate({
                ...view,
                home: false,
                section: "collection",
                edition: "",
                collection: view.collection ?? emptyCollectionQuery,
              })
            }
          >
            <Icon icon={LayoutGrid} />
            Collection
          </button>
        )}
        {decksAdapter && (
          <button
            className="flex min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-transparent p-0 text-caption font-medium text-text-muted aria-[current=page]:text-accent-strong"
            aria-current={
              !view.home && view.section === "decks" ? "page" : undefined
            }
            onClick={() =>
              navigate({
                ...view,
                home: false,
                section: "decks",
                deck: "",
                want: undefined,
                edition: "",
              })
            }
          >
            <Icon icon={Layers} />
            Decks
          </button>
        )}
        <button
          className="flex min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-1 border-0 bg-transparent p-0 text-caption font-medium text-text-muted aria-[current=page]:text-accent-strong"
          aria-current={active ? "page" : undefined}
          onClick={() =>
            navigate({
              ...view,
              home: false,
              section: view.section ? "catalog" : undefined,
            })
          }
        >
          <Icon icon={BookOpen} />
          Catalog
        </button>
      </nav>
      <Dialog
        open={picking && active}
        title="Choose a Set"
        onClose={() => setPicking(false)}
        returnFocus={picker}
      >
        {sets.failed ? (
          failureKind(sets.error) === "denied" ? (
            <SignedOut>Sign in to see sets.</SignedOut>
          ) : (
            <Failure retry={sets.retry}>Sets couldn't be loaded.</Failure>
          )
        ) : !sets.value ? (
          <p role="status">Loading sets…</p>
        ) : (
          <div className="flex flex-col gap-2">
            <Button
              onClick={() => {
                filter({ set: "" });
                setPicking(false);
              }}
            >
              Any Set
            </Button>
            {sets.value.map((s) => (
              <Button
                key={s.id}
                aria-pressed={view.query.set === s.id}
                onClick={() => {
                  filter({ set: s.id });
                  setPicking(false);
                }}
              >
                {s.name}
              </Button>
            ))}
          </div>
        )}
      </Dialog>
      <CardPopup
        open={active && !!view.edition && !adding && !pendingDismissal.current}
        title={edition?.name ?? "Card Details"}
        onClose={close}
        returnFocus={opener}
        cardKey={`riftbound:${view.edition}`}
        position={index >= 0 ? { index, total: rows.length } : null}
        canPrevious={index > 0}
        canNext={index >= 0 && index < rows.length - 1}
        onPrevious={() => step(rows[index - 1].id)}
        onNext={() => step(rows[index + 1].id)}
        footer={
          writer && edition ? (
            <Button ref={addOpener} onClick={() => setAdding(viewHash(view))}>
              Add to Collection
            </Button>
          ) : undefined
        }
        art={
          edition ? (
            <CardArt
              url={edition.art}
              name={edition.name}
              landscape={edition.orientation === "landscape"}
            />
          ) : null
        }
      >
        {detail.failed ? (
          failureKind(detail.error) === "denied" ? (
            <SignedOut>Sign in to see this card.</SignedOut>
          ) : (
            <Failure retry={detail.retry}>
              Card details couldn't be loaded.
            </Failure>
          )
        ) : detail.value === undefined ? (
          <p role="status">Loading card details…</p>
        ) : !edition ? (
          <p role="status">This Edition isn't available.</p>
        ) : (
          <div className="flex flex-col gap-3 text-body">
            <p>
              {edition.set.name} · {edition.number}
            </p>
            {edition.domains.length + edition.types.length > 0 && (
              <p>{[...edition.domains, ...edition.types].join(" · ")}</p>
            )}
            <p>{edition.finish}</p>
          </div>
        )}
      </CardPopup>
      {writer &&
        collection &&
        edition &&
        active &&
        adding === viewHash(view) && (
          <CollectionWriteDialog
            key={adding}
            mode="add"
            writer={writer}
            reader={collection}
            edition={edition}
            onClose={() => setAdding(null)}
            onConfirmed={(result, message, undo) => {
              feedback(result, message, undo);
              close();
            }}
            returnFocus={opener}
          />
        )}
    </div>
  );
}
function Failure({
  children,
  retry,
  label = "Retry",
}: {
  children: React.ReactNode;
  retry: () => void;
  label?: string;
}) {
  return (
    <div role="alert" className="flex items-center gap-3 text-body">
      <p>{children}</p>
      <Button onClick={retry}>{label}</Button>
    </div>
  );
}
/** A read the gateway refused because nobody is signed in. Signing in comes back to this address. */
function SignedOut({ children }: { children: React.ReactNode }) {
  const here = `${location.pathname}${location.search}${location.hash}`;
  return (
    <div role="alert" className="flex items-center gap-3 text-body">
      <p>{children}</p>
      <a
        href={`${SIGN_IN_PATH}?next=${encodeURIComponent(here)}`}
        className={PRIMARY}
      >
        Sign In
      </a>
    </div>
  );
}
