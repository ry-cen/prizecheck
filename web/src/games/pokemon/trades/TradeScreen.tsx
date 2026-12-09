import { trackRecord } from "./conversationMessages";
import { ItemThreadLayout } from "../../../threads/ItemThreadLayout";
import { threadVersionChanged } from "../../../threads/commandChanges";
import { usePulseChanged } from "../../../inbox/Inbox";
import { canKeepSwapChoices, canRetrySwap } from "../social/confirmationRetry";
import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { cardCount } from "../../../loans/loanText";
import { MOBILE_QUERY } from "../../../workspace/media";
import {
  ArrowLeftRight,
  ChevronLeft,
  Ellipsis,
  TriangleAlert,
} from "lucide-react";
import {
  getLocationTree,
  type TreeLocation,
} from "../../../location_generated";
import { useInboxRefresh, useOpenedFromInbox } from "../../../inbox/Inbox";
import { PageHeader } from "../../../shell/PageHeader";
import {
  cancelTrade,
  declineTrade,
  getTrade,
  SocialError,
  withdrawTrade,
  type TradeCard,
  type TradeStep,
  type TradeView,
  type TraderMatchRow,
  type OwnTradeNeed,
} from "../../../social_generated";
import {
  acceptTrade,
  confirmSwap,
  getTradeSide,
  TradesError,
  useSuggestedTradePicks,
  type ConfirmedSwap,
  type DeckSwitchOffer,
  type OwnTradeSide,
} from "../trades_generated";
import { Button } from "../../../ui/Button";
import { TradeTermsRow } from "./TradeTermsRow";
import { ownTradeDeckNeed, tradeDeckNeed } from "./tradeDeckNeed";
import { useIncomingTradeMatch } from "./useIncomingTradeMatch";
import { Icon } from "../../../ui/Icon";
import { Menu, type MenuItem } from "../../../ui/Menu";
import { Select } from "../../../ui/Select";
import { useToast } from "../../../ui/Toast";
import {
  indexLocations,
  inTreeOrder,
  isFolder,
} from "../../../workspace/locationTree";
import { DeckSwitchOffers, useDeckSwitchOffers } from "./DeckSwitchOffers";
import { offerSwitchUndo } from "./deckSwitchUndo";
import { AddAsFriend, showsAddFriend } from "./AddAsFriend";
import { useTraderReport } from "./TraderReport";
import { LiabilityNotice } from "./LiabilityNotice";
import { MeetInPublicTip } from "./MeetInPublicTip";
import { valueLines } from "./proposalModel";
import { ThreadTimeline } from "../../../threads/ThreadTimeline";
import { counterPath, TRADES_PATH, tradePath } from "./tradeListModel";
import {
  swapDoneMessage,
  switchDoneText,
  tradeCardName,
  tradeHeadline,
  tradeNeedsPartyLabel,
  tradeNote,
  tradeOutcomeUnknown,
  tradePickText,
  tradeStaleText,
  tradeCashText,
  tradeStepMessage,
  sideCopies,
  formatCents,
} from "./tradeText";
import { sideValueText, useTradeValue } from "./useTradeValue";

/**
 * What one side of a Trade moves, in the words of the phone summary: its copies, not its printings, and the cash that
 * side pays ("2 cards and $5.00", "$5.00", "nothing").
 */
function sideCount(
  cards: readonly { copies: string }[],
  cashCents: string | null
): string {
  const copies = sideCopies(cards);
  const parts = [
    ...(copies > 0 ? [cardCount(copies)] : []),
    ...(cashCents ? [formatCents(cashCents)] : []),
  ];
  return parts.length ? parts.join(" and ") : "nothing";
}

/** Whether this is the phone layout now. False where there is no matchMedia (a unit test's jsdom). */
function usePhone(): boolean {
  const [phone, setPhone] = useState(
    () => window.matchMedia?.(MOBILE_QUERY).matches ?? false
  );
  useEffect(() => {
    const media = window.matchMedia?.(MOBILE_QUERY);
    if (!media) return;
    const onChange = () => setPhone(media.matches);
    onChange();
    media.addEventListener("change", onChange);
    return () => media.removeEventListener("change", onChange);
  }, []);
  return phone;
}

type Load =
  | { kind: "loading" }
  | { kind: "missing" }
  | { kind: "failed" }
  | { kind: "ready"; trade: TradeView; side: OwnTradeSide };

/** The refusals that mean the Trade or the reader's picks moved on: the screen reads both again. */
const RELOAD = new Set([
  "TRADE_CHANGED",
  "STEP_NOT_ALLOWED",
  "PICKS_OUT_OF_DATE",
  "PICKS_UP_TO_DATE",
]);

/** A step the screen runs; its idempotency key is kept under this name until it settles. */
type StepName = Asking | "accept" | "use_suggested" | "confirm";

/** A place the confirm dialog offers for the cards the reader gets: one of their Storage Leaves or Decks, by full
 * path, a Deck marked " (Deck)". */
type SwapPlace = { id: string; path: string; label: string };

/** Cancel, Decline and Withdraw ask once inline. */
type Asking = "cancel" | "decline" | "withdraw";

/** Where focus goes after the next render, when the control that had it goes away: the confirmation question when
 * it asks, its opener after Keep it (Decline, or ⋯ for Withdraw and Cancel Trade), and the heading after a step or a
 * refusal that reads the Trade again. */
type FocusNext = "ask" | "menu" | "decline" | "heading";

const ASK: Record<
  Asking,
  { question: (other: string) => string; yes: string }
> = {
  decline: {
    question: (other) =>
      `Decline this Trade Proposal from ${other}? You can't undo it.`,
    yes: "Decline",
  },
  withdraw: {
    question: (other) =>
      `Withdraw this Trade Proposal to ${other}? None of these cards stay promised.`,
    yes: "Withdraw",
  },
  cancel: {
    question: (other) =>
      `Cancel this Trade with ${other}? None of these cards stay promised.`,
    yes: "Cancel Trade",
  },
};

/** What each step's toast says once it went through. Confirm swap's names where the cards went (swapDoneMessage). */
const DONE: Record<Asking | "accept" | "use_suggested", string> = {
  accept: "Accepted. Swap the cards in person, then confirm.",
  use_suggested: "Picks updated",
  decline: "Declined",
  withdraw: "Withdrawn",
  cancel: "Trade cancelled",
};

/** The live item offer, its actions and inline physical-swap consent, beside its chat on wide screens.
 * Withdraw, Decline and Cancel ask once inline. Unknown commands retain their exact consent and key.
 * Picks, destinations and selected Deck switches come only from the reader's own inventory. */
export function TradeScreen({
  tradeId,
  active = true,
  focusOnOpen = false,
  onAllTrades,
  onTradeChanged,
  onNavigate,
}: {
  /** The Trade's id, or null for an address that names no Trade: it shows the same not-found as a missing Trade. */
  active?: boolean;
  /** Opened by an in-app press (a list row, a sent Trade Proposal): the heading takes focus once the Trade is drawn. */
  focusOnOpen?: boolean;
  tradeId: string | null;
  onAllTrades: () => void;
  onTradeChanged?: () => void;
  /** Goes to another address in the app: the Counter builder, or the proposal a Counter answers. */
  onNavigate: (to: string, options?: { replace?: boolean }) => void;
}) {
  const toast = useToast();
  const refreshInbox = useInboxRefresh();
  // Opened from the inbox's drawer: the heading takes focus once the Trade is drawn, as the bell may be hidden.
  const openedFromInbox = useOpenedFromInbox();
  const focusInitialHeading = useRef(focusOnOpen);
  const [load, setLoad] = useState<Load>(
    tradeId === null ? { kind: "missing" } : { kind: "loading" }
  );
  const pulseChanged = usePulseChanged();
  const [attempt, setAttempt] = useState(0);
  const incomingMatch = useIncomingTradeMatch(
    load.kind === "ready" ? load.trade : null
  );
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<Asking | null>(null);
  // Inline physical-swap consent and the destination for incoming copies ("" for Unsorted).
  const [swapAsked, setSwapAsked] = useState(false);
  const swapQuestion = useRef<HTMLParagraphElement>(null);
  const swapPosting = useRef(false);
  const swapReturnFocus = useRef(false);
  useLayoutEffect(() => {
    if (swapReturnFocus.current && !swapAsked) {
      swapReturnFocus.current = false;
      confirmButton.current?.focus();
    }
  });
  useLayoutEffect(() => {
    if (swapAsked) swapQuestion.current?.focus();
  }, [swapAsked]);
  const [confirming, setConfirming] = useState(false);
  const [destination, setDestination] = useState("");
  const [dialogMessage, setDialogMessage] = useState("");
  const places = useSwapPlaces(confirming);
  // The Deck switches Confirm swap offers for the place chosen; read only while the dialog is open and they get cards.
  const switches = useDeckSwitchOffers(
    load.kind === "ready" ? load.trade.thread_id : "",
    load.kind === "ready" && confirming && load.trade.you_get.length > 0,
    destination
  );
  const report = useTraderReport(
    load.kind === "ready" && load.trade.other.trader_id
      ? {
          traderId: load.trade.other.trader_id,
          name: load.trade.other.display_name,
          handle: load.trade.other.friend ? load.trade.other.handle : null,
          tradeId: load.trade.offer_id,
        }
      : null,
    {
      source: "trade",
      onReported: () => {
        reloading.current = true;
        setAttempt((n) => n + 1);
      },
      returnFocus: () =>
        menuAnchor.current?.querySelector<HTMLElement>("button")?.focus(),
    }
  );
  // One key per step until it settles, so a step whose outcome is unknown is retried safely.
  const keys = useRef(new Map<string, string>());
  // The Deck switches the held confirm key was minted with (the offers shown and the ones sent), kept as long as the key
  // is, so a retry after an unknown outcome sends and shows the same choice even after the dialog was reopened.
  const held = useRef<{
    offers: DeckSwitchOffer[];
    sent: DeckSwitchOffer[];
  } | null>(null);
  const forgetConfirm = () => {
    keys.current.delete("confirm");
    held.current = null;
  };
  const heading = useRef<HTMLHeadingElement>(null);
  const phone = usePhone();
  const cardsRegion = useRef<HTMLDivElement>(null);
  const cardsId = useId();
  const menuAnchor = useRef<HTMLDivElement>(null);
  const askQuestion = useRef<HTMLParagraphElement>(null);
  const declineButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const focusNext = useRef<FocusNext | null>(null);
  // A step refused because the Trade moved on reads it again: an open question closes and the heading takes focus
  // once the new Trade is drawn, so focus never lands on the old headline.
  const reloading = useRef(false);

  useEffect(() => {
    if (tradeId === null) return;
    const controller = new AbortController();
    Promise.all([
      getTrade(tradeId, controller.signal),
      getTrade(tradeId, controller.signal).then((view) =>
        getTradeSide(view.thread_id, controller.signal)
      ),
    ]).then(
      ([trade, side]) => {
        if (controller.signal.aborted) return;
        if (tradeId !== trade.thread_id) {
          openedFromInbox(tradeId, trade.thread_id);
          onNavigate(tradePath(trade.thread_id), { replace: true });
          return;
        }
        if (reloading.current) {
          reloading.current = false;
          focusNext.current = "heading";
          setAsking(null);
          setSwapAsked(false);
          setConfirming(false);
        }
        if (openedFromInbox(tradeId) || focusInitialHeading.current) {
          focusNext.current = "heading";
          focusInitialHeading.current = false;
        }
        setLoad({ kind: "ready", trade, side });
      },
      (cause) => {
        if (controller.signal.aborted) return;
        reloading.current = false;
        setLoad(
          (cause instanceof SocialError || cause instanceof TradesError) &&
            cause.status === 404
            ? { kind: "missing" }
            : { kind: "failed" }
        );
      }
    );
    return () => controller.abort();
  }, [tradeId, attempt]);
  useEffect(() => {
    if (load.kind !== "ready" || busy || keys.current.has("confirm")) return;
    setConfirming(
      load.trade.actions.includes("confirm_swap") &&
        !load.side.picks.some((place) => place.short !== "0")
    );
  }, [load, busy]);
  const lastPulse = useRef(pulseChanged);
  useEffect(() => {
    if (lastPulse.current === pulseChanged) return;
    lastPulse.current = pulseChanged;
    // Never replace consent or an unsettled same-key command's view.
    if (!busy && !confirming && !asking && keys.current.size === 0)
      setAttempt((n) => n + 1);
  }, [pulseChanged]);

  // Refresh an idle view when returning to it. An open consent dialog or unsettled command keeps its snapshot.
  useEffect(() => {
    if (tradeId === null || busy || confirming || asking) return;
    let controller: AbortController | null = null;
    const refresh = () => {
      if (document.visibilityState !== "visible" || keys.current.size > 0)
        return;
      controller?.abort();
      const request = new AbortController();
      controller = request;
      Promise.all([
        getTrade(tradeId, request.signal),
        getTrade(tradeId, request.signal).then((view) =>
          getTradeSide(view.thread_id, request.signal)
        ),
      ])
        .then(([trade, side]) => {
          if (!request.signal.aborted) setLoad({ kind: "ready", trade, side });
        })
        .catch(() => {});
    };
    window.addEventListener("focus", refresh);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      controller?.abort();
      window.removeEventListener("focus", refresh);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [tradeId, busy, confirming, asking]);

  // After each render: a focus move asked for by the last press or step (FocusNext).
  useLayoutEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    focusNext.current = null;
    const element =
      target === "ask"
        ? askQuestion.current
        : target === "decline"
          ? declineButton.current
          : target === "menu"
            ? menuAnchor.current?.querySelector("button")
            : heading.current;
    // The heading scrolls into view, so a step taken low on a phone never leaves focus above the screen.
    element?.focus();
  });

  // A Trade still waiting for an answer shows each side's estimated total (Trading #277), for both parties.
  const cashId = useId();
  const proposedTrade =
    load.kind === "ready" && load.trade.state === "proposed"
      ? load.trade
      : null;
  const value = useTradeValue(
    useMemo(
      () =>
        proposedTrade
          ? valueLines(
              proposedTrade.you_give.map((c) => ({
                edition_id: c.edition_id,
                quantity: c.copies,
              })),
              proposedTrade.you_get.map((c) => ({
                edition_id: c.edition_id,
                quantity: c.copies,
              }))
            )
          : null,
      [proposedTrade]
    )
  );

  const allTrades = (
    <a
      href={TRADES_PATH}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        onAllTrades();
      }}
      className="inline-flex h-control items-center gap-1 self-start rounded-control px-2 text-control font-medium text-text-muted no-underline hover:bg-surface-raised hover:text-text phone:h-control-phone"
    >
      <Icon icon={ChevronLeft} />
      All Trades
    </a>
  );
  const back = allTrades;
  const frame = (
    title: string,
    children: ReactNode,
    actions?: ReactNode,
    dialog?: ReactNode
  ) => (
    <ItemThreadLayout
      label="Trade details"
      timeline={
        load.kind === "ready" ? (
          <ThreadTimeline
            active={active}
            kind="trade"
            onChanged={() => {
              if (!busy && keys.current.size === 0) {
                reloading.current = true;
                setAttempt((n) => n + 1);
              }
            }}
            id={load.trade.thread_id}
            revision={`${load.trade.offer_id}:${load.trade.revision}`}
            editionNames={Object.fromEntries(
              [...load.trade.you_give, ...load.trade.you_get].map((card) => [
                card.edition_id,
                card.name,
              ])
            )}
          />
        ) : null
      }
    >
      {back}
      <div className="[&>div]:mb-0 [&>div]:flex-nowrap [&>div]:items-start [&_h1]:min-w-0 [&_h1]:flex-1 phone:[&>div>div]:basis-auto">
        <PageHeader
          loading={load.kind === "loading"}
          title={title}
          actions={actions}
          headingRef={heading}
        />
      </div>
      {children}
      {dialog}
    </ItemThreadLayout>
  );

  if (load.kind === "loading")
    return frame(
      "Trade",
      <p role="status" className="m-0 text-body text-text-muted">
        Loading the Trade…
      </p>
    );
  if (load.kind === "missing")
    return frame(
      "Trade not found",
      <p className="m-0 text-body text-text-muted">
        This Trade can't be found.
      </p>
    );
  if (load.kind === "failed")
    return frame(
      "Trade",
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="m-0 text-body text-text-muted">
          This Trade couldn't be loaded.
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

  const { trade, side } = load;
  const name = trade.other.display_name;
  const stale = side.picks.some((place) => place.short !== "0");
  const gets = trade.you_get.length > 0;
  const sameSwitch = (a: DeckSwitchOffer, b: DeckSwitchOffer) =>
    a.deck_id === b.deck_id &&
    a.from_edition_id === b.from_edition_id &&
    a.to_edition_id === b.to_edition_id;

  /** Asks before a step that ends the Trade, with focus on the question. */
  function ask(step: Asking) {
    if (busy) return;
    setMessage("");
    focusNext.current = "ask";
    setAsking(step);
  }
  /**
   * Runs one step: the answer replaces the Trade, the reader's own side is read again, the question or dialog closes
   * and the heading takes focus. A refusal that means the Trade or the picks moved on reads both again; Confirm swap's
   * refusals about where the cards go stay in its dialog, so the collector can choose another place.
   */
  async function step(
    action: StepName,
    call: (body: TradeStep) => Promise<TradeView>,
    done: (next: TradeView) => string,
    announce?: (next: TradeView, message: string) => void
  ) {
    if (busy) return;
    setBusy(true);
    setMessage("");
    setDialogMessage("");
    const key = keys.current.get(action) ?? crypto.randomUUID();
    keys.current.set(action, key);
    try {
      const next = await call({
        offer_id: trade.offer_id,
        revision: trade.revision,
        idempotency_key: key,
      });
      onTradeChanged?.();
      keys.current.delete(action);
      if (action === "confirm") held.current = null;
      const nextSide = await getTradeSide(trade.thread_id).catch(() => side);
      focusNext.current = "heading";
      setAsking(null);
      setSwapAsked(false);
      setConfirming(false);
      setLoad({ kind: "ready", trade: next, side: nextSide });
      if (announce) announce(next, done(next));
      else
        toast.show({ message: done(next), route: tradePath(trade.thread_id) });
      refreshInbox();
    } catch (cause) {
      if (!tradeOutcomeUnknown(cause)) {
        keys.current.delete(action);
        if (action === "confirm") held.current = null;
      }
      const code =
        cause instanceof SocialError || cause instanceof TradesError
          ? cause.code
          : null;
      const text = tradeStepMessage(cause, trade);
      if (code !== null && (threadVersionChanged(code) || RELOAD.has(code))) {
        setMessage(text);
        reloading.current = true;
        setAttempt((n) => n + 1);
        refreshInbox();
      } else if (action === "confirm") {
        setDialogMessage(text);
        if (code === "LOCATION_NOT_FOUND") {
          setDestination("");
          places.reload();
        }
        if (code === "DECK_SWITCH_CHANGED") switches.reload();
      } else setMessage(text);
    } finally {
      if (action === "confirm") swapPosting.current = false;
      setBusy(false);
    }
  }
  const run: Record<"decline" | "withdraw" | "cancel", () => void> = {
    decline: () =>
      void step(
        "decline",
        (body) => declineTrade(trade.thread_id, body),
        () => DONE.decline
      ),
    withdraw: () =>
      void step(
        "withdraw",
        (body) => withdrawTrade(trade.thread_id, body),
        () => DONE.withdraw
      ),
    cancel: () =>
      void step(
        "cancel",
        (body) => cancelTrade(trade.thread_id, body),
        () => DONE.cancel
      ),
  };
  const chosen = places.list.find((place) => place.id === destination);
  // While a confirm key is held its snapshot stands in for the live offers; a reload never replaces it.
  const snapshot = keys.current.has("confirm") ? held.current : null;
  const shownOffers = snapshot ? snapshot.offers : switches.offers;
  const shownTicked = (offer: DeckSwitchOffer) =>
    snapshot
      ? snapshot.sent.some((item) => sameSwitch(item, offer))
      : switches.ticked(offer);
  const switchesShown =
    gets &&
    (snapshot
      ? shownOffers.length > 0
      : switches.state === "ready" && shownOffers.length > 0);
  const switchesTicked = switchesShown && shownOffers.some(shownTicked);
  function runConfirm() {
    if (busy || swapPosting.current) return;
    if (!snapshot && gets && switches.state !== "ready") return;
    if (!snapshot)
      held.current = {
        offers: switches.offers,
        sent: switches.offers.filter(switches.ticked),
      };
    swapPosting.current = true;
    const sent = (snapshot ?? held.current)?.sent ?? [];
    const answered: { current: ConfirmedSwap | null } = { current: null };
    void step(
      "confirm",
      async (body) => {
        const command = {
          ...body,
          destination_id: gets && destination !== "" ? destination : null,
          deck_switches: sent.map((offer) => ({
            deck_id: offer.deck_id,
            from_edition_id: offer.from_edition_id,
            to_edition_id: offer.to_edition_id,
            count: offer.count,
          })),
        };
        try {
          return (answered.current = await confirmSwap(
            trade.thread_id,
            command
          ));
        } catch (cause) {
          if (
            !(cause instanceof TradesError || cause instanceof SocialError) ||
            cause.code !== "TRADE_CHANGED"
          )
            throw cause;
          const [fresh, freshSide, tree] = await Promise.all([
            getTrade(trade.thread_id),
            getTradeSide(trade.thread_id, undefined, command.destination_id),
            getLocationTree(),
          ]);
          if (
            !canRetrySwap(trade, fresh, side, freshSide) ||
            !canKeepSwapChoices(
              freshSide,
              tree.locations,
              command.destination_id,
              command.deck_switches
            )
          )
            throw cause;
          // Keep the revision with the held key if this retry's outcome is unknown.
          setLoad({ kind: "ready", trade: fresh, side: freshSide });
          return (answered.current = await confirmSwap(trade.thread_id, {
            ...command,
            offer_id: fresh.offer_id,
            revision: fresh.revision,
          }));
        }
      },
      (next) =>
        [
          swapDoneMessage(
            trade,
            gets ? (chosen?.path ?? "Unsorted") : null,
            next
          ),
          switchDoneText(sent),
        ]
          .filter(Boolean)
          .join(" "),
      (_, message) =>
        offerSwitchUndo(
          toast,
          message,
          sent,
          answered.current?.switched_decks ?? [],
          tradePath(trade.thread_id)
        )
    );
  }

  const answering =
    trade.actions.includes("accept") ||
    trade.actions.includes("decline") ||
    trade.actions.includes("counter");
  const menu: MenuItem[] = [
    ...(trade.actions.includes("change_offer")
      ? [
          {
            label: "Change offer",
            onSelect: () => onNavigate(counterPath(trade.thread_id)),
          },
        ]
      : []),
    ...(trade.actions.includes("withdraw")
      ? [{ label: "Withdraw", onSelect: () => ask("withdraw") }]
      : []),
    ...(trade.actions.includes("cancel")
      ? [{ label: "Cancel Trade", onSelect: () => ask("cancel") }]
      : []),
    ...(report.item ? [report.item] : []),
  ];
  const fixing = stale && trade.actions.includes("use_suggested_picks");
  const answers = answering ? (
    <div className="flex flex-wrap items-center gap-2">
      {trade.actions.includes("accept") && (
        <Button
          variant="primary"
          aria-disabled={busy || undefined}
          onClick={() =>
            void step(
              "accept",
              (body) => acceptTrade(trade.thread_id, body),
              () => DONE.accept
            )
          }
        >
          Accept
        </Button>
      )}
      {(trade.actions.includes("counter") ||
        trade.actions.includes("change_offer")) && (
        <Button
          aria-disabled={busy || undefined}
          onClick={() => {
            if (!busy) onNavigate(counterPath(trade.thread_id));
          }}
        >
          Counter
        </Button>
      )}
      {trade.actions.includes("decline") && (
        <Button
          ref={declineButton}
          onClick={() => ask("decline")}
          aria-disabled={busy || undefined}
        >
          Decline
        </Button>
      )}
    </div>
  ) : fixing ? (
    <div className="flex flex-wrap items-center gap-2 [&>button]:h-auto [&>button]:min-h-control [&>button]:max-w-full [&>button]:py-1 [&>button]:whitespace-normal phone:[&>button]:min-h-control-phone">
      <Button
        variant="primary"
        aria-disabled={busy || undefined}
        onClick={() =>
          void step(
            "use_suggested",
            (body) => useSuggestedTradePicks(trade.thread_id, body),
            () => DONE.use_suggested
          )
        }
      >
        Use suggested picks
      </Button>
    </div>
  ) : null;
  const errorLine = (
    <p role="alert" className="m-0 text-meta text-danger empty:hidden">
      {message}
    </p>
  );
  const region = (
    <>
      {phone && (asking || answers) && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1">
          <p className="m-0 text-body font-semibold">
            You give{" "}
            {sideCount(
              trade.you_give,
              trade.cash?.payer === "you" ? trade.cash.cents : null
            )}{" "}
            · You get{" "}
            {sideCount(
              trade.you_get,
              trade.cash?.payer === "them" ? trade.cash.cents : null
            )}
          </p>
          <a
            href={`#${cardsId}`}
            className="inline-flex min-h-tap items-center rounded-control text-body text-accent-strong underline"
            onClick={(event) => {
              event.preventDefault();
              const cards = cardsRegion.current;
              cards?.scrollIntoView({ block: "start" });
              cards?.focus({ preventScroll: true });
            }}
          >
            Review cards
          </a>
        </div>
      )}
      {asking ? (
        <div
          role="group"
          aria-label={ASK[asking].yes}
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.preventDefault();
            event.stopPropagation();
            if (busy) return;
            focusNext.current = asking === "decline" ? "decline" : "menu";
            setAsking(null);
          }}
          className="flex flex-wrap items-center gap-2 rounded-panel border border-border bg-surface p-3"
        >
          <p
            ref={askQuestion}
            tabIndex={-1}
            className="m-0 min-w-0 flex-1 text-body"
          >
            {ASK[asking].question(name)}
          </p>
          <Button
            variant="danger"
            aria-disabled={busy || undefined}
            onClick={run[asking]}
          >
            {ASK[asking].yes}
          </Button>
          <Button
            aria-disabled={busy || undefined}
            onClick={() => {
              if (busy) return;
              focusNext.current = asking === "decline" ? "decline" : "menu";
              setAsking(null);
            }}
          >
            Keep it
          </Button>
        </div>
      ) : answers ? (
        <div
          role="group"
          aria-label="Trade actions"
          className={`flex flex-wrap items-center gap-3 ${phone ? "" : "border-t border-border pt-4"}`}
        >
          {answers}
        </div>
      ) : null}
    </>
  );
  const note = tradeNote(trade, stale);
  const headline = tradeHeadline(trade);
  const record =
    trade.other.available === true
      ? trackRecord(trade.other.completed_trades)
      : null;
  // Most state headlines already name the other collector. Own closed actions ("You declined") still need context.
  const needsParty = tradeNeedsPartyLabel(trade);
  return frame(
    headline,
    <>
      {phone && (
        <>
          {region}
          {errorLine}
        </>
      )}
      {(needsParty || (trade.other.friend && trade.other.handle)) && (
        <p className="m-0 text-body">
          {needsParty && (
            <span className="font-semibold">Trade with {name}</span>
          )}
          {needsParty && " "}
          {trade.other.friend && trade.other.handle && (
            <a
              className="inline-flex min-h-tap items-center text-text-muted"
              href={`/friends/${encodeURIComponent(trade.other.handle)}`}
              onClick={(event) => {
                if (
                  event.button !== 0 ||
                  event.metaKey ||
                  event.ctrlKey ||
                  event.shiftKey ||
                  event.altKey
                )
                  return;
                event.preventDefault();
                onNavigate(
                  `/friends/${encodeURIComponent(trade.other.handle!)}`
                );
              }}
            >
              @{trade.other.handle}
            </a>
          )}
        </p>
      )}
      {record && <p className="m-0 text-meta text-text-muted">{record}</p>}
      {note && <p className="m-0 text-body text-text-muted">{note}</p>}
      <MeetInPublicTip trade={trade} />
      <div
        ref={cardsRegion}
        {...(phone
          ? {
              id: cardsId,
              role: "group",
              "aria-label": "Cards in this Trade",
              tabIndex: -1,
            }
          : {})}
        className={`grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-start gap-4 ${trade.you_give.length <= 1 && trade.you_get.length <= 1 ? "phone:grid-cols-2 phone:gap-3" : "phone:grid-cols-1"}`}
      >
        <TradeSide
          title="You give"
          cards={trade.you_give}
          side={side}
          total={
            trade.state === "proposed"
              ? sideValueText(value, "you_give", trade.you_give.length > 0)
              : null
          }
        />
        <Icon
          icon={ArrowLeftRight}
          className="mt-12 text-text-muted phone:hidden"
        />
        <TradeSide
          title="You get"
          cards={trade.you_get}
          match={incomingMatch.match}
          ownNeeds={incomingMatch.needs}
          total={
            trade.state === "proposed"
              ? sideValueText(value, "you_get", trade.you_get.length > 0)
              : null
          }
        />
      </div>
      {trade.cash && (
        <>
          <section
            aria-labelledby={cashId}
            className="flex min-w-0 flex-col gap-2"
          >
            <h2 id={cashId} className="m-0 text-heading font-semibold">
              Cash
            </h2>
            <p className="m-0 text-body tabular-nums">
              {tradeCashText(trade.cash, name)}
            </p>
          </section>
          <LiabilityNotice />
        </>
      )}
      {!phone && region}
      {showsAddFriend(trade) && (
        <AddAsFriend
          tradeId={trade.offer_id}
          traderId={trade.other.trader_id!}
          name={name}
        />
      )}
      {!phone && errorLine}
      {report.panel}
    </>,
    menu.length > 0 && (
      <div ref={menuAnchor}>
        <Menu
          label="More for this Trade"
          triggerClassName="inline-flex size-control shrink-0 cursor-pointer items-center justify-center rounded-control border-0 bg-transparent p-0 text-text-muted hover:bg-surface-raised hover:text-text phone:size-tap"
          trigger={<Icon icon={Ellipsis} />}
          items={menu}
        />
      </div>
    ),
    confirming ? (
      <section
        aria-label={`Confirm swap with ${name}`}
        className="rounded-panel border border-border bg-surface p-4 phone:p-3"
      >
        <h2 className="m-0 text-heading font-semibold">Confirm swap</h2>
        <div className="flex flex-col gap-4 phone:gap-2">
          {gets && (
            <div className="flex flex-col gap-1">
              <Select
                label="Put the cards you get in"
                value={destination}
                // After a confirm whose outcome is unknown the held key belongs to this destination: keep it until known.
                disabled={busy || keys.current.has("confirm")}
                onChange={(event) => {
                  // Another place is another command: a retry with the old key would be refused.
                  forgetConfirm();
                  setDialogMessage("");
                  setDestination(event.target.value);
                }}
              >
                <option value="">Unsorted</option>
                {places.list.map((place) => (
                  <option key={place.id} value={place.id}>
                    {place.label}
                  </option>
                ))}
              </Select>
              {places.state === "failed" && (
                <div className="flex flex-wrap items-center gap-2">
                  <p className="m-0 text-meta text-text-muted">
                    Your other places couldn't be loaded.
                  </p>
                  <Button onClick={places.reload}>Retry</Button>
                </div>
              )}
            </div>
          )}
          {switchesShown && (
            <DeckSwitchOffers
              offers={shownOffers}
              ticked={shownTicked}
              disabled={busy || keys.current.has("confirm")}
              onToggle={(offer) => {
                // Another set of switches is another command: a retry with the old key would be refused.
                forgetConfirm();
                setDialogMessage("");
                switches.toggle(offer);
              }}
            />
          )}
          {gets && !snapshot && switches.state === "failed" && (
            <div className="flex flex-wrap items-center gap-2">
              <p className="m-0 text-meta text-text-muted">
                Deck switches couldn't be loaded.
              </p>
              <Button onClick={switches.reload}>Retry</Button>
            </div>
          )}
          <p className="m-0 text-body phone:text-meta">
            {trade.you_give.length
              ? `Leaves your Collection: ${trade.you_give.map((card) => `${card.copies} ${tradeCardName(card)}`).join(" · ")}. `
              : "No cards leave your Collection. "}
            {trade.you_get.length
              ? `Arrives in ${chosen?.path ?? "Unsorted"}: ${trade.you_get.map((card) => `${card.copies} ${tradeCardName(card)}`).join(" · ")}.`
              : "No cards arrive in your Collection."}
          </p>
          <p className="m-0 text-body phone:text-meta">
            Only confirm after the physical swap.{" "}
            {switchesTicked
              ? "The Deck switches you ticked happen when you confirm. "
              : ""}
            The swap can't be undone.
          </p>
          <p className="m-0 text-meta text-text-muted">
            {switchesTicked
              ? "Your destination, picks and Deck switches are private."
              : "Your destination and picks are private."}
          </p>
          <p role="alert" className="m-0 text-meta text-danger empty:hidden">
            {dialogMessage}
          </p>
          {swapAsked && (
            <div
              role="group"
              aria-label="Confirm swap"
              className="flex flex-wrap items-center gap-2 rounded-panel border border-border bg-surface p-3"
              onKeyDown={(event) => {
                if (event.key !== "Escape") return;
                event.preventDefault();
                event.stopPropagation();
                if (busy || swapPosting.current) return;
                swapReturnFocus.current = true;
                setSwapAsked(false);
              }}
            >
              <p
                ref={swapQuestion}
                tabIndex={-1}
                className="m-0 min-w-0 flex-1 text-body phone:basis-full"
              >
                Confirm the swap with {name}? You can't undo it.
              </p>
              <Button
                variant="primary"
                aria-disabled={busy || undefined}
                onClick={runConfirm}
              >
                Confirm swap
              </Button>
              <Button
                aria-disabled={busy || undefined}
                onClick={() => {
                  if (busy || swapPosting.current) return;
                  swapReturnFocus.current = true;
                  setSwapAsked(false);
                }}
              >
                Not yet
              </Button>
            </div>
          )}
          <div
            className={`${swapAsked ? "hidden" : "flex"} flex-wrap justify-end gap-2`}
          >
            <Button
              ref={confirmButton}
              variant="primary"
              aria-disabled={
                busy ||
                (!snapshot && gets && switches.state !== "ready") ||
                undefined
              }
              onClick={() => {
                if (busy || (!snapshot && gets && switches.state !== "ready"))
                  return;
                setSwapAsked(true);
              }}
            >
              Confirm swap
            </Button>
          </div>
        </div>
      </section>
    ) : null
  );
}

/**
 * The places the confirm dialog offers for the cards the reader gets, read from their Location tree each time the
 * dialog opens: every Storage Leaf and Deck with nothing inside, in tree order, by full path, a Deck marked " (Deck)".
 * The top-level Unsorted is left out: the dialog offers it first as "Unsorted", sent as no destination, so the swap
 * makes it when it is missing.
 */
function useSwapPlaces(open: boolean): {
  state: "loading" | "ready" | "failed";
  list: SwapPlace[];
  reload: () => void;
} {
  const [nodes, setNodes] = useState<TreeLocation[] | null>(null);
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const [generation, setGeneration] = useState(0);
  useEffect(() => {
    if (!open) return;
    let live = true;
    setState("loading");
    getLocationTree()
      .then((tree) => {
        if (!live) return;
        setNodes(tree.locations);
        setState("ready");
      })
      .catch(() => {
        if (live) setState("failed");
      });
    return () => {
      live = false;
    };
  }, [open, generation]);
  const list = useMemo(() => {
    const index = indexLocations(nodes ?? []);
    return inTreeOrder(index, { into: isFolder })
      .filter(
        (node) =>
          !isFolder(node) &&
          index.children(node.id).length === 0 &&
          !(
            node.kind === "storage_leaf" &&
            node.name.trim().toLowerCase() === "unsorted" &&
            index.ancestors(node.id).length === 0
          )
      )
      .map((node): SwapPlace => {
        const path = index.path(node.id);
        return {
          id: node.id,
          path,
          label: node.kind === "deck" ? `${path} (Deck)` : path,
        };
      });
  }, [nodes]);
  return {
    state,
    list,
    reload: () => setGeneration((value) => value + 1),
  };
}

/** One side of the Trade: each card with its copies, or "Nothing". With `side` (You give): where the reader's picks
 * take each card from, and any out-of-date pick with what the suggestion takes instead. */
function TradeSide({
  title,
  cards,
  side,
  total,
  match,
  ownNeeds,
}: {
  title: string;
  cards: TradeCard[];
  match?: TraderMatchRow | null;
  ownNeeds?: OwnTradeNeed[];
  side?: OwnTradeSide;
  /** The side's estimated total while the Trade is waiting for an answer, or null. */
  total?: string | null;
}) {
  const headingId = useId();
  const hint = (card: TradeCard) => {
    const listed = match?.you_get.find(
      (row) => row.edition_id === card.edition_id
    );
    return listed
      ? tradeDeckNeed(listed, match?.you_get_groups)
      : ownTradeDeckNeed(
          ownNeeds?.find((row) => row.edition_id === card.edition_id)
        );
  };
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-2"
    >
      <h2 id={headingId} className="m-0 text-heading font-semibold">
        {title}
      </h2>
      <ul
        aria-label={title}
        className="m-0 list-none overflow-hidden rounded-panel border border-border bg-surface p-0"
      >
        {cards.length === 0 ? (
          <li className="px-4 py-3 text-body text-text-muted">Nothing</li>
        ) : (
          cards.map((card) => (
            <TradeTermsRow
              key={card.edition_id}
              card={card}
              fullWidthPhoneName
              quantity={
                <p className="m-0 text-body font-semibold tabular-nums">
                  ×{card.copies}
                </p>
              }
              context={
                <>
                  {side && (
                    <PickLines side={side} editionId={card.edition_id} />
                  )}
                  {hint(card) && (
                    <p className="m-0 text-meta text-text-muted wrap-anywhere">
                      {hint(card)}
                    </p>
                  )}
                </>
              }
              details={
                <>
                  <p className="m-0 text-body">
                    ×{card.copies} · {title}
                  </p>
                  {hint(card) && (
                    <p className="m-0 text-meta text-text-muted wrap-anywhere">
                      {hint(card)}
                    </p>
                  )}
                </>
              }
            />
          ))
        )}
      </ul>
      {total && (
        <p className="m-0 text-meta text-text-muted tabular-nums">{total}</p>
      )}
    </section>
  );
}

/** Under a card the reader gives: "From Binder 1", or each out-of-date pick with what to take instead. */
function PickLines({
  side,
  editionId,
}: {
  side: OwnTradeSide;
  editionId: string;
}) {
  const stale = tradeStaleText(side.picks, side.suggested, editionId);
  if (stale.length > 0)
    return stale.map(({ key, text }) => (
      <span
        key={key}
        className="inline-flex items-start gap-1 text-meta text-warning wrap-anywhere"
      >
        <Icon icon={TriangleAlert} size={14} className="mt-0.5 shrink-0" />
        {text}
      </span>
    ));
  const from = tradePickText(side.picks, editionId);
  return from ? (
    <span className="text-meta text-text-muted wrap-anywhere">{from}</span>
  ) : null;
}
