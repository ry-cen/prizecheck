import { useEffect, useState, type ReactNode, type RefObject } from "react";
import { COUNTING_OPTIONS } from "../../../settings/wantListCounting";
import { Button } from "../../../ui/Button";
import {
  CompleteDeckPanel,
  CompleteDeckWay,
  WAY_ITEM,
  WAY_LIST,
} from "../../../ui/CompleteDeck";
import { useToast } from "../../../ui/Toast";
import { useBorrowDrafts } from "../loans/BorrowDrafts";
import { cardCount } from "../loans/loanText";
import type { FriendCopy } from "../social_generated";
import {
  getWantList,
  type WantList,
  type WantListLine,
} from "../want_list_generated";
import { announceDeckListChanged } from "./deckListChanged";
import { copiesToGo } from "./deckReadiness";
import { editionText as deckEditionText, type DeckLine } from "./deckListModel";
import { pendingText } from "./pendingLoans";
import { SwapHint } from "./SwapHint";
import { WillAcceptSelect } from "./TradeWantsPanel";
import { useBorrowMatches } from "./useBorrowMatches";
import { useTradeWants } from "./useTradeWants";
import { useWantListSwap, type WantListSwap } from "./useWantListSwap";
import { LineCost, useWantListCost, WantListCostContext } from "./WantListCost";
import { BorrowChips, PendingReadNotice } from "./WantListView";
import { editionText } from "./wantListModel";

/**
 * The deck builder's Complete deck panel (#877), Pokémon's ways to finish a Deck, best first:
 *
 * 1. **Gather from your collection**: the copies owned in another Location, from the Deck read; Gather all opens the
 *    Pick List (GatherDialog).
 * 2. **Switch to a version you own**: the Want List lines with a Swap hint, each with its Swap and Undo.
 * 3. **Borrow from friends**: the lines Friends can lend, with their Ask chips (a new Borrow Request draft is For this
 *    Deck) and what was already asked for. A draft For this Deck shows at the top with Review, which closes the panel
 *    and opens its composer: the drafts tray sits under the panel, out of reach.
 * 4. **Buy the rest**: the Deck's `to_get`, with the cheaper-versions offer and Buy missing (Mass Entry). Its cards
 *    carry their Will accept select (#275).
 *
 * A way with nothing in it is left out. Ways 2 and 3 and the list under 4 come from this Deck's section of the Want
 * List (GET /api/want-list?deck=<id>), read once the panel first opens and again whenever the builder's Deck read
 * moves one of `pins` (the Deck List, owner and settings revisions); the section stays mounted from then on, so a
 * Swap's Undo outlives the panel. A Swap or its Undo tells the builder (`announceDeckListChanged`), which reads the
 * Deck again.
 */
export function CompleteDeck({
  open,
  onClose,
  returnFocus,
  deckId,
  pins,
  lines,
  toGet,
  onGather,
  buy,
  cheaper,
  onWantList,
}: {
  open: boolean;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  deckId: string;
  /** The builder's Deck read pins, joined: a change reads the Want List again. */
  pins: string;
  lines: DeckLine[];
  /** The copies to get, under the Want List counting setting: what Buy missing sends. */
  toGet: bigint;
  /** Closes the panel and opens the Pick List. */
  onGather: () => void;
  /** The Buy missing button. */
  buy: ReactNode;
  /** The "Save $X with cheaper versions" offer, or nothing. */
  cheaper: ReactNode;
  onWantList: () => void;
}) {
  const [opened, setOpened] = useState(open);
  if (open && !opened) setOpened(true);
  const elsewhere = lines.filter((line) => line.elsewhere > 0n);
  const toGather = elsewhere.reduce(
    (total, line) => total + line.elsewhere,
    0n
  );
  return (
    <CompleteDeckPanel
      open={open}
      onClose={onClose}
      returnFocus={returnFocus}
      toGo={copiesToGo(lines)}
      onWantList={onWantList}
    >
      {toGather > 0n && (
        <CompleteDeckWay
          title="Gather from your collection"
          count={toGather}
          summary="Already yours, in another Location"
          action={
            <Button variant="primary" onClick={onGather}>
              Gather all
            </Button>
          }
        >
          <ul aria-label="Cards to gather" className={WAY_LIST}>
            {elsewhere.map((line) => (
              <li key={line.line.edition_id} className={WAY_ITEM}>
                <CardName
                  count={line.elsewhere}
                  name={line.line.name}
                  edition={deckEditionText(line)}
                />
                <span className="text-meta text-text-muted wrap-anywhere">
                  {line.places.map((place) => place.label).join(", ")}
                </span>
              </li>
            ))}
          </ul>
        </CompleteDeckWay>
      )}
      {opened && (
        <WantListWays
          deckId={deckId}
          pins={pins}
          toGet={toGet}
          onClose={onClose}
          returnFocus={returnFocus}
          buy={buy}
          cheaper={cheaper}
        />
      )}
    </CompleteDeckPanel>
  );
}

/** "2× Iono" over its Edition. */
function CardName({
  count,
  name,
  edition,
}: {
  count: bigint | string;
  name: string;
  edition: string;
}) {
  return (
    <span className="min-w-0 wrap-anywhere">
      <span className="tabular-nums">{count.toString()}×</span> {name}
      <span className="block text-meta text-text-muted">{edition}</span>
    </span>
  );
}

const NO_COPIES: FriendCopy[] = [];

/** A read's answer; `fresh` is false while a newer read is in flight. */
type Load =
  | { kind: "loading" }
  | { kind: "ready"; list: WantList; fresh: boolean }
  | { kind: "failed" };

function WantListWays({
  deckId,
  pins,
  toGet,
  onClose,
  returnFocus,
  buy,
  cheaper,
}: {
  deckId: string;
  pins: string;
  toGet: bigint;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  buy: ReactNode;
  cheaper: ReactNode;
}) {
  const kit = useToast();
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  const reload = () => setAttempt((n) => n + 1);
  // Only this Deck's answer is ever used.
  const list =
    load.kind === "ready" && load.list.deck_id === deckId ? load.list : null;
  const cost = useWantListCost(list, reload);
  const swap = useWantListSwap({
    scope: deckId,
    list,
    failed: load.kind === "failed",
    reload: () => {
      reload();
      announceDeckListChanged(deckId);
    },
    where: "deck",
    // The panel is closed by then (a Swap closes it), so a Swap that wasn't made is said in a toast.
    notify: (text) => {
      if (text) kit.show({ message: text, sticky: true });
    },
  });
  // A Swap closes the panel first, so its toast and Undo can take the focus.
  const swapAndClose: WantListSwap = {
    ...swap,
    swap: (section, line) => {
      if (swap.busy) return;
      onClose();
      swap.swap(section, line);
    },
  };
  const { friends, pending } = useBorrowMatches(list, attempt, pins);
  const trade = useTradeWants(reload);
  const drafts = useBorrowDrafts();

  useEffect(() => {
    const controller = new AbortController();
    setLoad((previous) =>
      previous.kind === "ready" && previous.list.deck_id === deckId
        ? { ...previous, fresh: false }
        : { kind: "loading" }
    );
    getWantList(deckId, controller.signal)
      .then((answer) => {
        // An aborted read's answer belongs to an older Deck or pin set.
        if (!controller.signal.aborted)
          setLoad({ kind: "ready", list: answer, fresh: true });
      })
      .catch(() => {
        if (!controller.signal.aborted) setLoad({ kind: "failed" });
      });
    return () => controller.abort();
  }, [deckId, pins, attempt]);

  if (toGet === 0n) return null;
  const status = list ? null : load.kind === "failed" ? (
    <div className="flex flex-wrap items-center gap-3 py-2">
      <p role="status" className="m-0 text-body text-text-muted">
        What this Deck needs couldn't be loaded.
      </p>
      <Button onClick={reload}>Retry</Button>
    </div>
  ) : (
    <p role="status" className="m-0 py-2 text-body text-text-muted">
      Loading what this Deck needs…
    </p>
  );
  const section = list?.sections.find((each) => each.deck_id === deckId);
  const needed = section?.lines ?? [];
  const waitingState = pending.forDeck(deckId);
  const waiting = waitingState.kind === "idle" ? null : waitingState;
  const note = (line: WantListLine) =>
    waiting?.kind === "ready"
      ? pendingText(waiting.lines.get(line.edition_id))
      : "";
  const byCard = friends.kind === "ready" ? friends.byCard : null;
  const friendCopies = (line: WantListLine) =>
    byCard?.get(line.edition_id) ?? NO_COPIES;
  const swaps = needed.filter((line) => line.swap);
  const borrows = needed.filter(
    (line) => friendCopies(line).length > 0 || note(line) !== ""
  );
  const lendable = borrows.reduce((total, line) => {
    const spare = friendCopies(line).reduce(
      (sum, copy) => sum + BigInt(copy.spare),
      0n
    );
    const need = BigInt(line.need);
    return total + (spare < need ? spare : need);
  }, 0n);
  const forDeck = (drafts?.drafts ?? []).filter(
    (draft) =>
      draft.deckId === deckId ||
      draft.lines.some((line) => line.deck === deckId)
  );
  const counting = list
    ? COUNTING_OPTIONS.find(
        (option) => option.value === list.want_list_counting
      )
    : undefined;
  return (
    <WantListCostContext.Provider value={cost}>
      {status}
      <div
        aria-busy={load.kind === "ready" && !load.fresh}
        className="contents"
      >
        {section && swaps.length > 0 && (
          <CompleteDeckWay
            title="Switch to a version you own"
            count={swaps.reduce(
              (total, line) => total + BigInt(line.swap!.count),
              0n
            )}
            summary="The same card, in a version you already have"
          >
            <ul aria-label="Cards to switch" className={WAY_LIST}>
              {swaps.map((line) => (
                <li key={line.edition_id} className={WAY_ITEM}>
                  <CardName
                    count={line.swap!.count}
                    name={line.name}
                    edition={editionText(line)}
                  />
                  <SwapHint
                    section={section}
                    line={line}
                    swap={swapAndClose}
                    rule={
                      trade.state.kind === "ready"
                        ? trade.state.rules.get(line.edition_id)
                        : undefined
                    }
                  />
                </li>
              ))}
            </ul>
          </CompleteDeckWay>
        )}
        {borrows.length > 0 && (
          <CompleteDeckWay
            title="Borrow from friends"
            count={lendable}
            summary="Friends with copies to spare"
            offer={
              drafts &&
              forDeck.length > 0 && (
                <ul aria-label="Borrow Requests to send" className={WAY_LIST}>
                  {forDeck.map((draft) => (
                    <li key={draft.friend.collector_id} className={WAY_ITEM}>
                      <span className="min-w-0 text-meta wrap-anywhere">
                        <span className="block font-semibold text-text">
                          Borrow Request to {draft.friend.display_name}
                        </span>
                        <span className="block text-text-muted">
                          {cardCount(
                            draft.lines.reduce(
                              (total, line) => total + line.quantity,
                              0
                            )
                          )}
                        </span>
                      </span>
                      <Button
                        variant="primary"
                        aria-label={`Review Borrow Request to ${draft.friend.display_name}`}
                        onClick={() => {
                          // The panel closes first: the composer takes the page's entry, and its toast can be reached.
                          onClose();
                          drafts.review(
                            draft.friend.collector_id,
                            returnFocus.current
                          );
                        }}
                      >
                        Review
                      </Button>
                    </li>
                  ))}
                </ul>
              )
            }
          >
            {pending.notice && (
              <PendingReadNotice
                notice={pending.notice}
                retry={pending.retry}
              />
            )}
            <ul aria-label="Cards to borrow" className={WAY_LIST}>
              {borrows.map((line) => (
                <li key={line.edition_id} className={WAY_ITEM}>
                  <CardName
                    count={line.need}
                    name={line.name}
                    edition={editionText(line)}
                  />
                  {note(line) && (
                    <span className="text-meta text-text-muted wrap-anywhere">
                      {note(line)}
                    </span>
                  )}
                  <div className="basis-full">
                    <BorrowChips
                      line={line}
                      copies={friendCopies(line)}
                      waiting={waiting}
                      borrowFor={deckId}
                      borrowReady={
                        load.kind === "ready" &&
                        load.fresh &&
                        friends.kind === "ready" &&
                        !friends.pending
                      }
                    />
                  </div>
                </li>
              ))}
            </ul>
          </CompleteDeckWay>
        )}
        <CompleteDeckWay
          title="Buy the rest"
          count={toGet}
          summary="Cards you don't own yet"
          action={buy}
          offer={cheaper}
        >
          {counting && (
            <p className="m-0 py-2 text-meta text-text-muted">
              Counted as{" "}
              <strong className="font-semibold text-text">
                {counting.label}
              </strong>
              . {counting.explainer}
            </p>
          )}
          {list && (
            <ul aria-label="Cards to buy" className={WAY_LIST}>
              {needed.map((line) => (
                <li key={line.edition_id} className={WAY_ITEM}>
                  <CardName
                    count={line.need}
                    name={line.name}
                    edition={editionText(line)}
                  />
                  <LineCost deckId={deckId} editionId={line.edition_id} />
                  <div className="basis-full">
                    <WillAcceptSelect line={line} api={trade} />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {list && trade.state.kind === "ready" && (
            <p className="m-0 py-2 text-meta text-text-muted">
              Will accept sets the versions a Swap or Trade can use. It doesn't
              change how many cards your Deck needs.
            </p>
          )}
        </CompleteDeckWay>
      </div>
    </WantListCostContext.Provider>
  );
}
