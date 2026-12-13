import {
  useEffect,
  useId,
  useState,
  type MouseEvent,
  type ReactNode,
} from "react";
import { ChevronRight } from "lucide-react";
import { COUNTING_OPTIONS } from "../../../settings/wantListCounting";
import type { FriendCopy } from "../social_generated";
import { useBorrowMatches } from "./useBorrowMatches";
import { FriendChips, GetFromFriends } from "../social/WantListFriends";
import {
  AskChip,
  AskControl,
  copyCard,
  useBorrowDrafts,
} from "../loans/BorrowDrafts";
import { lendableText } from "../social/friendCards";
import { Button } from "../../../ui/Button";
import { Chip } from "../../../ui/Chip";
import { Icon } from "../../../ui/Icon";
import { ScrollArea } from "../../../ui/ScrollArea";
import { Segmented } from "../../../ui/Segmented";
import { MOBILE_QUERY, useMediaQuery } from "../../../workspace/media";
import {
  getWantList,
  WantListError,
  type CombinedRow,
  type WantList,
  type WantListLine,
  type WantListSection,
} from "../want_list_generated";
import {
  cards,
  countedText,
  editionText,
  scopeInAddress,
  wantListPath,
} from "./wantListModel";
import { WantListBuy } from "./WantListBuy";
import {
  CostSummary,
  LineCost,
  RowCost,
  SectionCheaper,
  SectionCost,
  TotalCheaper,
  useTotalCostSuffix,
  useWantListCost,
  WantListCostContext,
} from "./WantListCost";
import { SwapHint } from "./SwapHint";
import { useWantListSwap, type WantListSwap } from "./useWantListSwap";
import { CopyArt } from "../../../ui/CopyTile";
import {
  TradeWantsPanel,
  TradeWantsShortcut,
  WillAcceptSelect,
  WillAcceptRadios,
} from "./TradeWantsPanel";
import { useTradeWants, type TradeWantsApi } from "./useTradeWants";
import {
  borrowOffer,
  pendingText,
  rowCoverage,
  type PendingState,
} from "./pendingLoans";
import type { PendingApi } from "./useBorrowMatches";

type Props = {
  /** Opens a Deck in the deck builder (/decks/<id>). */
  onOpenDeck: (id: string) => void;
  /** Goes to another address in the app: Settings, or the scoped Want List's own address (replaced, not pushed). */
  onNavigate: (to: string, options?: { replace?: boolean }) => void;
};

type Load =
  { kind: "loading" } | { kind: "ready"; list: WantList } | { kind: "failed" };

/** The summary's switch (#251): the Want List as a shopping list, or as what Friends can lend. */
type View = "buy" | "friends";
const VIEWS = [
  { value: "buy", label: "Buy" },
  { value: "friends", label: "Get from Friends" },
] as const;
const NO_COPIES = new Map<string, FriendCopy[]>();

const LINK =
  "inline-flex h-control items-center gap-1 rounded-control px-2 text-control font-medium text-accent-strong no-underline hover:bg-surface-raised phone:h-control-phone";

/** Follows an in-app link without a page load, unless a modifier asks for a new tab or window. */
function follow(event: MouseEvent, go: () => void) {
  if (event.metaKey || event.ctrlKey || event.shiftKey) return;
  event.preventDefault();
  go();
}

/**
 * The Want List view inside Decks (decklist import #209; spec "The Want List page"): what every Deck still needs from
 * outside the Collection under the account's counting setting (GET /api/want-list).
 *
 * - **Summary:** the cards to get, and the counting as text with a link to Settings.
 * - **Deck chips:** All Decks or one Deck. The scope is `?deck=<id>` in the address, replaced rather than pushed, so a
 *   reload keeps it; the address bar's path doesn't change, so the scope lives in this view's state.
 * - **Sections:** one per Deck, oldest first, listing the lines that still need copies with "N of M" and where the
 *   counted copies are; a Deck that needs nothing collapses to "Nothing to get". Open Deck goes to the builder.
 * - **Combined total:** each card once with the Decks that need it. A sticky right column on desktop and a collapsed
 *   row under the summary on a phone; hidden when the view is scoped to one Deck.
 * - **Cost (#210):** the estimated cost and cards priced in the summary, and each section's, line's and combined row's
 *   cost, from one price access per answer (WantListCost) read after the page draws; **Buy on TCGplayer** exports what
 *   the page shows (WantListBuy).
 * - **Swap (#211):** a line that can use copies of another Edition the collector owns says so, and Swap changes that many
 *   copies of the line to it in one Deck List batch, with Undo in a toast (`useWantListSwap`). The Want List is read
 *   again after it, and the new answer's `deck_lists_digest` makes the cost re-pair.
 * - **Friends' cards (#251):** a line a Friend can lend shows Friend chips, and the summary's **Buy / Get from Friends**
 *   switch shows one panel per card instead of the sections (`WantListFriends`). Both read Friends' cards apart from
 *   the Want List (`useBorrowMatches`), so nothing above waits on them; without Friends there is no switch.
 * - **Trading (#275):** each line has a Will accept select (this exact card, any finish, or any card with the same
 *   name), which reads the Want List again because the Swap hints follow it; and All Decks ends with the Trade Wants
 *   panel (`useTradeWants`), shown even without Decks. Neither changes a figure on the page.
 */
export function WantListView({ onOpenDeck, onNavigate }: Props) {
  const idBase = useId();
  const phone = useMediaQuery(MOBILE_QUERY);
  const [scope, setScope] = useState<string | null>(scopeInAddress);
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const [notice, setNotice] = useState("");
  const reload = () => setAttempt((n) => n + 1);
  // #210: the cost of the answer on the page, read once it has drawn.
  const cost = useWantListCost(
    load.kind === "ready" ? load.list : null,
    reload,
    true
  );
  const swap = useWantListSwap({
    scope: scope,
    list: load.kind === "ready" ? load.list : null,
    failed: load.kind === "failed",
    reload,
    notify: setNotice,
  });
  const { friends, pending: friendRequests } = useBorrowMatches(
    load.kind === "ready" ? load.list : null,
    attempt
  );
  const drafts = useBorrowDrafts();
  const trade = useTradeWants(reload);
  const [view, setView] = useState<View>("buy");

  function choose(deckId: string | null) {
    setNotice("");
    setScope(deckId);
    onNavigate(wantListPath(deckId), { replace: true });
  }

  // An address whose Deck isn't an id reads as All Decks; the address says so too.
  useEffect(() => {
    if (scope === null && window.location.search.includes("deck="))
      onNavigate(wantListPath(null), { replace: true });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    setLoad((previous) =>
      previous.kind === "ready" ? previous : { kind: "loading" }
    );
    getWantList(scope, controller.signal)
      .then((list) => setLoad({ kind: "ready", list }))
      .catch((cause) => {
        if (controller.signal.aborted) return;
        if (
          scope &&
          cause instanceof WantListError &&
          (cause.code === "DECK_NOT_FOUND" || cause.status === 422)
        ) {
          choose(null);
          setNotice("That Deck wasn't found. Showing All Decks.");
        } else setLoad({ kind: "failed" });
      });
    return () => controller.abort();
  }, [scope, attempt]);

  if (load.kind === "loading")
    return (
      <p
        role="status"
        data-page-loading=""
        className="m-0 text-body text-text-muted"
      >
        Loading the Want List…
      </p>
    );
  if (load.kind === "failed")
    return (
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="m-0 text-body text-text-muted">
          The Want List couldn't be loaded.
        </p>
        <Button
          onClick={() => {
            setLoad({ kind: "loading" });
            setAttempt((n) => n + 1);
          }}
        >
          Retry
        </Button>
      </div>
    );

  const { list } = load;
  // The answer on screen can belong to the previous scope for a moment after a chip is pressed, so what it is
  // labelled and laid out as follows the scope it answers (`shownScope`), never the pressed chip.
  const shownScope = list.deck_id;
  const current = shownScope === scope;
  const names = new Map(list.decks.map((deck) => [deck.id, deck.name]));
  const deckName = (id: string) => names.get(id) ?? "another Deck";
  const scoped = shownScope ? (names.get(shownScope) ?? null) : null;
  const counting = COUNTING_OPTIONS.find(
    (option) => option.value === list.want_list_counting
  )!;
  const hasFriends = friends.kind === "ready" && friends.hasFriends;
  const byCard = friends.kind === "ready" ? friends.byCard : NO_COPIES;
  const pending = friends.kind === "ready" && friends.pending;
  const shownView: View = hasFriends ? view : "buy";

  // Prices, Friends' cards and Trade Wants arrive after the Want List draws and change the page's height. Saying so
  // keeps a history position being restored (restorePageScroll) until they are in, however long that takes. The
  // Friends' read is loading from mount until its first answer or failure, and again while a refresh is in flight; a
  // failure (`notice`) settles it.
  const friendsReading =
    friendRequests.notice === null &&
    (friends.kind === "none" || friends.pending);
  const settling =
    cost.kind === "checking" ||
    trade.state.kind === "loading" ||
    friendsReading;

  if (list.decks.length === 0)
    return (
      <div
        data-page-loading={settling ? "" : undefined}
        className="flex min-w-0 flex-col gap-4"
      >
        <p className="m-0 text-body text-text-muted">
          No Decks yet. Create one on My Decks, and the Want List shows what it
          still needs.
        </p>
        <TradeWantsShortcut api={trade} />
        <TradeWantsPanel api={trade} />
      </div>
    );

  const countingRow = (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-meta text-text-muted">
      <span>
        Counting:{" "}
        <strong className="font-semibold text-text">{counting.label}</strong>.
      </span>
      <a
        href="/settings"
        onClick={(event) => follow(event, () => onNavigate("/settings"))}
        className="inline-flex min-h-control max-w-full items-center rounded-control px-2 text-accent-strong underline phone:min-h-tap"
      >
        Change it in Settings
      </a>
      <details className="min-w-0 max-w-full">
        <summary className="min-h-control cursor-pointer rounded-control px-2 py-1 text-accent-strong phone:min-h-tap phone:py-3">
          How it counts
        </summary>
        <p className="m-0 max-w-2xl pb-2 text-meta wrap-anywhere">
          {counting.explainer}
        </p>
      </details>
    </div>
  );

  const viewSwitch = hasFriends ? (
    <Segmented
      mode="choice"
      label="Show the Want List as"
      options={VIEWS}
      value={view}
      onChange={setView}
    />
  ) : null;

  const page = (
    <div
      data-page-loading={settling ? "" : undefined}
      className={`flex min-w-0 flex-col gap-4 ${shownScope ? "phone:gap-3" : ""} ${shownScope || shownView === "friends" ? "w-full max-w-[960px] self-center" : ""}`}
      aria-busy={!current}
    >
      <section
        aria-labelledby={`${idBase}-summary`}
        className={`flex min-w-0 flex-col gap-3 ${shownScope ? "phone:gap-2" : ""}`}
      >
        {shownScope ? (
          <>
            <h2
              id={`${idBase}-summary`}
              className="m-0 text-heading font-semibold wrap-anywhere"
            >
              {scoped ? `Want List · ${scoped}` : "Want List"}
            </h2>
            <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-2">
              <dl
                className={`m-0 flex min-w-0 max-w-full flex-col ${scoped ? "phone:flex-row phone:items-baseline phone:gap-2" : ""}`}
              >
                <dt className="text-meta text-text-muted wrap-anywhere">
                  {scoped ? "Needs" : "To get"}
                </dt>
                <dd
                  className={`m-0 text-display font-semibold tabular-nums wrap-anywhere ${scoped ? "phone:text-heading" : ""}`}
                >
                  {cards(list.to_get)}
                </dd>
              </dl>
              <WantListBuy list={list} onChanged={reload} />
            </div>
            <CostSummary compact />
            <SectionCheaper section={list.sections[0]} swap={swap} />
            <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-2">
              {viewSwitch && (
                <div className="min-w-0 max-w-full">{viewSwitch}</div>
              )}
              <a
                href={`/decks/${encodeURIComponent(list.sections[0].deck_id)}`}
                onClick={(event) =>
                  follow(event, () => onOpenDeck(list.sections[0].deck_id))
                }
                aria-label={`Open Deck ${list.sections[0].name}`}
                className={LINK}
              >
                Open Deck
                <Icon icon={ChevronRight} />
              </a>
            </div>
          </>
        ) : (
          <>
            <h2
              id={`${idBase}-summary`}
              className="m-0 text-heading font-semibold wrap-anywhere"
            >
              {scoped ? `Want List · ${scoped}` : "Want List"}
            </h2>
            <div className="flex min-w-0 flex-wrap items-start gap-x-8 gap-y-3">
              <dl
                className={`m-0 flex min-w-0 max-w-full flex-col ${scoped ? "phone:flex-row phone:items-baseline phone:gap-2" : ""}`}
              >
                <dt className="text-meta text-text-muted wrap-anywhere">
                  {scoped ? "Needs" : "To get"}
                </dt>
                <dd
                  className={`m-0 text-display font-semibold tabular-nums wrap-anywhere ${scoped ? "phone:text-heading" : ""}`}
                >
                  {cards(list.to_get)}
                </dd>
              </dl>
              <div className="flex min-w-0 max-w-full flex-wrap items-center gap-x-4 gap-y-2">
                <CostSummary />
                <WantListBuy list={list} onChanged={reload} />
              </div>
            </div>
            <TotalCheaper />
            {viewSwitch && (
              <div className="min-w-0 max-w-full self-start">{viewSwitch}</div>
            )}
          </>
        )}
        {!shownScope && countingRow}
        {!shownScope && shownView === "buy" && (
          <TradeWantsShortcut api={trade} />
        )}
      </section>
      <ScrollArea
        orientation="x"
        scroll={phone}
        viewportProps={{ role: "group", "aria-label": "Show Decks" }}
        viewportClassName="flex flex-wrap items-center gap-1 border-b border-border pb-3 phone:pb-2 phone:flex-nowrap [&>button]:shrink-0 [&>button]:max-w-full [&>button>span]:min-w-0 [&>button>span]:max-w-full"
      >
        <Chip selected={scope === null} onChange={() => choose(null)}>
          All Decks
        </Chip>
        {list.decks.map((deck) => (
          <Chip
            key={deck.id}
            selected={scope === deck.id}
            onChange={() => choose(deck.id)}
          >
            <span className="truncate" title={deck.name}>
              {deck.name}
            </span>
          </Chip>
        ))}
      </ScrollArea>
      <p role="status" className="m-0 text-body text-warning empty:sr-only">
        {notice}
      </p>
      {shownView === "friends" ? (
        <GetFromFriends
          rows={list.combined}
          byCard={byCard}
          deckName={deckName}
          scoped={scoped}
          pending={pending}
          note={
            shownScope
              ? undefined
              : (row) =>
                  pendingText(
                    rowCoverage(
                      row.decks,
                      row.edition_id,
                      friendRequests.forDeck
                    )
                  )
          }
          action={(row, copy) => {
            const lines =
              friendRequests.state.kind === "ready"
                ? friendRequests.state.lines
                : undefined;
            // All Decks: the card's coverage pools every Deck that needs it (each up to its own need).
            const coverage = shownScope
              ? lines?.get(row.edition_id)
              : rowCoverage(row.decks, row.edition_id, friendRequests.forDeck);
            const offered = shownScope
              ? lines?.get(copy.edition_id)
              : copy.edition_id === row.edition_id
                ? coverage
                : rowCoverage(
                    row.decks,
                    copy.edition_id,
                    friendRequests.forDeck
                  );
            const offer = borrowOffer(
              Number(row.need),
              copy,
              coverage,
              offered
            );
            const known = shownScope
              ? !pending &&
                friendRequests.state.kind === "ready" &&
                !friendRequests.state.stale
              : !pending && friendRequests.ready;
            // The card's own Deck when exactly one needs it, else No Deck for the collector to choose.
            const deckId = shownScope
              ? shownScope
              : row.decks.length === 1
                ? row.decks[0].deck_id
                : null;
            return (
              <AskControl
                text="Ask to borrow"
                friend={copy}
                card={copyCard(
                  copy,
                  copy.edition_id === row.edition_id ? row.image_url : null
                )}
                cap={offer.cap}
                limit={offer.limit}
                current={known}
                initialQuantity={offer.quantity}
                lendable={lendableText(copy)}
                deckId={deckId}
              />
            );
          }}
          asked={
            drafts
              ? (_row, copies) =>
                  copies.reduce(
                    (total, copy) =>
                      total +
                      drafts.quantity(copy.collector_id, copy.edition_id),
                    0
                  )
              : undefined
          }
        />
      ) : (
        <div
          className={
            shownScope
              ? "flex min-w-0 flex-col gap-4"
              : "grid grid-cols-[minmax(0,1fr)_22rem] items-start gap-6 phone:grid-cols-1 phone:gap-4"
          }
        >
          {!shownScope && (
            <CombinedTotal
              rows={list.combined}
              toGet={list.to_get}
              phone={phone}
              deckName={deckName}
            />
          )}
          <div className="col-start-1 row-start-1 flex min-w-0 flex-col gap-4 phone:row-start-2">
            {!shownScope && hasFriends && friendRequests.notice && (
              <PendingReadNotice
                notice={friendRequests.notice}
                retry={friendRequests.retry}
                panel
              />
            )}
            {list.sections.map((section) => (
              <DeckSection
                key={section.deck_id}
                section={section}
                scopedView={!!shownScope}
                deckName={deckName}
                onOpenDeck={onOpenDeck}
                swap={swap}
                byCard={byCard}
                trade={trade}
                pending={friendRequests}
                pendingNotice={!!shownScope}
                borrowReady={friends.kind === "ready" && !friends.pending}
              />
            ))}
            {!shownScope && <TradeWantsPanel api={trade} />}
          </div>
        </div>
      )}
      {shownScope && countingRow}
    </div>
  );
  return (
    <WantListCostContext.Provider value={cost}>
      {page}
    </WantListCostContext.Provider>
  );
}

function DeckSection({
  section,
  scopedView,
  deckName,
  onOpenDeck,
  swap,
  byCard,
  trade,
  pending,
  pendingNotice,
  borrowReady,
}: {
  section: WantListSection;
  scopedView: boolean;
  deckName: (id: string) => string;
  onOpenDeck: (id: string) => void;
  swap: WantListSwap;
  /** Friends' copies by the card they match (#251). */
  byCard: Map<string, FriendCopy[]>;
  /** The collector's Will accept choices (#275). */
  trade: TradeWantsApi;
  /** What each Deck is waiting on from Friends. */
  pending: PendingApi;
  /** Whether this section shows the page read's failed or stale notice itself (a scoped Deck); All Decks shows one. */
  pendingNotice: boolean;
  borrowReady: boolean;
}) {
  const idBase = useId();
  return (
    <section
      aria-labelledby={`${idBase}-deck`}
      className={`rounded-panel border border-border bg-surface ${scopedView ? "[&>h3+ul]:border-t-0" : ""}`}
    >
      {scopedView ? (
        <h3 id={`${idBase}-deck`} className="sr-only">
          {section.name}
        </h3>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2">
          <h3
            id={`${idBase}-deck`}
            className="m-0 min-w-0 flex-1 text-body font-semibold wrap-anywhere phone:basis-full"
          >
            {section.name}
          </h3>
          {section.to_get !== "0" && (
            <span className="text-meta tabular-nums text-text-muted">
              {cards(section.to_get)} to get
            </span>
          )}
          <SectionCost deckId={section.deck_id} />
          <div className="order-last basis-full">
            <SectionCheaper section={section} swap={swap} named />
          </div>
          <a
            href={`/decks/${encodeURIComponent(section.deck_id)}`}
            onClick={(event) =>
              follow(event, () => onOpenDeck(section.deck_id))
            }
            aria-label={`Open Deck ${section.name}`}
            className={LINK}
          >
            Open Deck
            <Icon icon={ChevronRight} />
          </a>
        </div>
      )}
      {section.lines.length === 0 ? (
        <p className="m-0 border-t border-border px-4 py-3 text-body text-text-muted">
          <span aria-hidden="true">✓ </span>Nothing to get
        </p>
      ) : (
        <>
          {!scopedView && (
            <p className="m-0 px-4 py-2 text-meta text-text-muted">
              Choose which versions you would accept in a Swap or Trade. This
              does not change how many cards your Deck needs.
            </p>
          )}
          <NeededLines
            layout="tiles"
            acceptCaption={scopedView}
            section={section}
            deckName={deckName}
            swap={swap}
            byCard={byCard}
            trade={trade}
            borrowFor={section.deck_id}
            pending={pending}
            pendingNotice={pendingNotice}
            borrowReady={borrowReady}
          />
          {scopedView && (
            <p className="m-0 border-t border-border px-4 py-2 text-meta text-text-muted">
              Choose which versions you would accept in a Swap or Trade. This
              does not change how many cards your Deck needs.
            </p>
          )}
        </>
      )}
    </section>
  );
}

/**
 * A section's lines that still need copies (#209), each with its Will accept select (#275), Swap hint (#211) and Friend
 * chips with Ask (#251). The Want List's Deck sections draw them.
 * A chip counts `borrowFor`, the section's Deck, as its card's one Deck toward the draft's For Deck, on All Decks too.
 */
export function NeededLines({
  layout = "rows",
  acceptCaption = false,
  section,
  deckName,
  swap,
  byCard,
  trade,
  borrowFor,
  pending,
  pendingNotice = true,
  borrowReady = true,
}: {
  layout?: "rows" | "tiles";
  acceptCaption?: boolean;
  section: WantListSection;
  deckName: (id: string) => string;
  swap: WantListSwap;
  /** Friends' copies by the card they match (#251). */
  byCard: Map<string, FriendCopy[]>;
  /** The collector's Will accept choices (#275). */
  trade: TradeWantsApi;
  /** The Deck a new Borrow Request draft is For, or null for none. */
  borrowFor: string | null;
  /** What this Deck is waiting on from Friends: shown beside each line's counts and never taken off them. */
  pending?: PendingApi;
  /** Show the read's failed or stale notice here; All Decks shows one for the page instead. */
  pendingNotice?: boolean;
  borrowReady?: boolean;
}) {
  const state = pending?.forDeck(section.deck_id);
  const waiting = state && state.kind !== "idle" ? state : null;
  return (
    <>
      {pendingNotice && pending?.notice && (
        <PendingReadNotice notice={pending.notice} retry={pending.retry} />
      )}
      <ul
        aria-label={`What ${section.name} needs`}
        className={
          layout === "tiles"
            ? "m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(200px,1fr))] gap-4 border-t border-border p-4 phone:grid-cols-1 phone:gap-3 phone:p-3"
            : "m-0 list-none border-t border-border p-0"
        }
      >
        {section.lines.map((line) => (
          <NeededLine
            layout={layout}
            key={line.edition_id}
            deckId={section.deck_id}
            line={line}
            deckName={deckName}
            accept={
              layout === "tiles" ? (
                <WillAcceptRadios
                  line={line}
                  api={trade}
                  caption={
                    acceptCaption ? "Will accept in a Swap or Trade" : undefined
                  }
                />
              ) : (
                <WillAcceptSelect line={line} api={trade} />
              )
            }
            pendingNote={
              waiting?.kind === "ready"
                ? pendingText(waiting.lines.get(line.edition_id))
                : ""
            }
          >
            <SwapHint
              compact={layout === "tiles"}
              section={section}
              line={line}
              swap={swap}
              rule={
                trade.state.kind === "ready"
                  ? trade.state.rules.get(line.edition_id)
                  : undefined
              }
            />
            <BorrowChips
              line={line}
              copies={byCard.get(line.edition_id)}
              waiting={waiting}
              borrowFor={borrowFor}
              borrowReady={borrowReady}
            />
          </NeededLine>
        ))}
      </ul>
    </>
  );
}

/**
 * A Want List line's Friend chips with Ask (#251): each Friend's copies of the card, capped by what the line still needs
 * less what this Deck already asked them for. A new Borrow Request draft is For `borrowFor`.
 */
export function BorrowChips({
  line,
  copies,
  waiting,
  borrowFor,
  borrowReady,
}: {
  line: WantListLine;
  copies: FriendCopy[] | undefined;
  /** What the line's Deck is waiting on from Friends, or null when no read covers it. */
  waiting: Exclude<PendingState, { kind: "idle" }> | null;
  /** The Deck a new Borrow Request draft is For, or null for none. */
  borrowFor: string | null;
  borrowReady: boolean;
}) {
  return (
    <FriendChips
      name={line.name}
      edition={editionText(line)}
      wanted={line.edition_id}
      copies={copies}
      chip={(copy, text) => {
        const pendingLine =
          waiting?.kind === "ready"
            ? waiting.lines.get(line.edition_id)
            : undefined;
        const offer = borrowOffer(
          Number(line.need),
          copy,
          pendingLine,
          waiting?.kind === "ready"
            ? waiting.lines.get(copy.edition_id)
            : undefined
        );
        const known =
          borrowReady &&
          (!borrowFor || (waiting?.kind === "ready" && !waiting.stale));
        return (
          <AskChip
            friend={copy}
            card={copyCard(
              copy,
              copy.edition_id === line.edition_id ? line.image_url : null
            )}
            cap={offer.cap}
            current={known}
            initialQuantity={offer.quantity}
            more={!!pendingLine}
            limit={offer.limit}
            lendable={lendableText(copy)}
            text={text}
            deckId={borrowFor}
          />
        );
      }}
    />
  );
}

/** The one notice for a failed or stale requests read, with Retry. */
export function PendingReadNotice({
  notice,
  retry,
  panel = false,
}: {
  notice: "failed" | "stale";
  retry: () => void;
  panel?: boolean;
}) {
  return (
    <p
      role="status"
      className={`m-0 flex flex-wrap items-center gap-2 px-4 py-2 text-meta text-text-muted ${panel ? "rounded-panel border border-border bg-surface" : "border-t border-border"}`}
    >
      {notice === "failed"
        ? "Requests to Friends couldn't be loaded."
        : "Requests to Friends may be out of date."}
      <Button onClick={retry}>Retry</Button>
    </p>
  );
}

function NeededLine({
  layout = "rows",
  deckId,
  line,
  deckName,
  accept,
  pendingNote = "",
  children,
}: {
  layout?: "rows" | "tiles";
  deckId: string;
  line: WantListLine;
  deckName: (id: string) => string;
  /** The line's Will accept select (#275), under its card's name. */
  accept?: ReactNode;
  /** What Friends were asked for or agreed to lend of this card for this Deck, under its counts; "" for none. */
  pendingNote?: string;
  /** The line's Swap hint (#211) and Friend chips (#251), under its card and counts. */
  children?: ReactNode;
}) {
  if (layout === "tiles")
    return (
      <li className="min-w-0 rounded-card border border-border p-2 phone:grid phone:grid-cols-[64px_minmax(0,1fr)] phone:items-start phone:gap-x-3 phone:gap-y-2">
        <CopyArt
          name={line.name}
          imageUrl={line.image_url}
          className="mx-auto w-(--tile-medium) max-w-full phone:w-full"
        />
        <div className="min-w-0">
          <p className="m-0 mt-2 text-body font-semibold wrap-anywhere phone:mt-0">
            {line.name}
          </p>
          <p className="m-0 text-meta text-text-muted wrap-anywhere">
            {editionText(line)}
          </p>
          <div className="flex min-w-0 flex-wrap items-baseline gap-x-2">
            <p className="m-0 text-heading font-semibold tabular-nums text-accent-strong">
              Need {line.need}{" "}
              <span className="text-meta font-normal text-text-muted">
                of {line.quantity}
              </span>
            </p>
            <LineCost deckId={deckId} editionId={line.edition_id} compact />
          </div>
          <p className="m-0 text-meta text-text-muted wrap-anywhere">
            {countedText(line, deckName)}
          </p>
          {pendingNote && (
            <p className="m-0 text-meta text-text-muted wrap-anywhere">
              {pendingNote}
            </p>
          )}
        </div>
        <div className="min-w-0 phone:col-span-2">{accept}</div>
        <div className="mt-2 flex min-w-0 flex-col gap-2 phone:col-span-2 phone:mt-0">
          {children}
        </div>
      </li>
    );
  return (
    <li className="grid grid-cols-[minmax(0,1fr)_auto] items-start gap-x-4 gap-y-1 border-b border-border px-4 py-3 last:border-b-0 phone:grid-cols-1">
      <div className="min-w-0">
        <p className="m-0 text-body font-medium wrap-anywhere">{line.name}</p>
        <p className="m-0 text-meta text-text-muted wrap-anywhere">
          {editionText(line)}
        </p>
        {accept}
      </div>
      <div className="min-w-0 text-right phone:text-left">
        <p className="m-0 text-heading font-semibold tabular-nums text-accent-strong">
          Need {line.need}{" "}
          <span className="text-meta font-normal text-text-muted">
            of {line.quantity}
          </span>
        </p>
        <p className="m-0 text-meta text-text-muted wrap-anywhere">
          {countedText(line, deckName)}
        </p>
        {pendingNote && (
          <p className="m-0 text-meta text-text-muted wrap-anywhere">
            {pendingNote}
          </p>
        )}
      </div>
      <LineCost deckId={deckId} editionId={line.edition_id} />
      {children}
    </li>
  );
}

/** The combined total: each card once, its need and the Decks that need it. */
function CombinedTotal({
  rows,
  toGet,
  phone,
  deckName,
}: {
  rows: CombinedRow[];
  toGet: string;
  phone: boolean;
  deckName: (id: string) => string;
}) {
  const idBase = useId();
  const costSuffix = useTotalCostSuffix();
  const list =
    rows.length === 0 ? (
      <p className="m-0 text-body text-text-muted">
        Every Deck can be built from your Collection.
      </p>
    ) : (
      <ul aria-label="Cards to get" className="m-0 flex list-none flex-col p-0">
        {rows.map((row) => (
          <li
            key={row.edition_id}
            className="grid grid-cols-[52px_minmax(0,1fr)] items-start gap-3 border-b border-border py-2 last:border-b-0"
          >
            <CopyArt name={row.name} imageUrl={row.image_url} />
            <div className="flex min-w-0 flex-col">
              <span className="text-body font-semibold tabular-nums">
                {row.need}
              </span>
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="text-body wrap-anywhere">{row.name}</span>
                <span className="text-meta text-text-muted wrap-anywhere">
                  {editionText(row)}
                </span>
                <span className="text-meta text-text-muted wrap-anywhere">
                  {row.decks
                    .map((deck) => `${deckName(deck.deck_id)} ${deck.need}`)
                    .join(" · ")}
                </span>
              </span>
              <RowCost editionId={row.edition_id} />
            </div>
          </li>
        ))}
      </ul>
    );
  const title = `Combined total (Decks only) · ${cards(toGet)}${costSuffix}`;
  if (phone)
    return (
      <details className="col-start-1 row-start-1 rounded-panel border border-border bg-surface">
        <summary className="flex min-h-tap cursor-pointer items-center px-4 text-body font-semibold">
          {title}
        </summary>
        <div className="border-t border-border px-4 pb-2">{list}</div>
      </details>
    );
  return (
    <aside
      aria-labelledby={`${idBase}-total`}
      className="col-start-2 row-start-1 sticky top-[calc(var(--space-4)+var(--layout-sticky-top))] flex flex-col gap-2 rounded-panel border border-border bg-surface p-4"
    >
      <h3 id={`${idBase}-total`} className="m-0 text-body font-semibold">
        {title}
      </h3>
      {list}
    </aside>
  );
}
