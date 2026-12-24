import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { attemptFor, type Attempt } from "../../commands/attempt";
import { Button } from "../../ui/Button";
import { MoveError } from "../../moves_generated";
import { useToast } from "../../ui/Toast";
import { indexLocations } from "../../workspace/locationTree";
import { MoveDialog } from "../../workspace/MoveDialog";
import { SurplusGroup, type OpenPutAway } from "../../workspace/SurplusGroup";
import {
  copiesText,
  putAwayFailure,
  putAwayItems,
  surplusTotal,
  type PutAwayItem,
} from "../../workspace/surplus";
import type { CollectionReader } from "./collection";
import { SurplusCards } from "./DeckListViews";
import type { DeckDetail, DeckWants, PutAwayResult } from "./decks";
import type { DeckLayout } from "./navigation";
import { useRead } from "./read";

/** Says a confirmed Put Away, with its Undo; `undone` is what that Undo says once it is done. */
export type SayPutAway = (
  result: PutAwayResult,
  message: string,
  undone: () => string
) => void;

const NOTHING_EXPANDED: ReadonlySet<string> = new Set();

/**
 * A Deck's surplus copies and Put Away, as Pokémon's deck builder has them: `group` goes under the Deck List, and
 * `dialog` moves its cards to a Location the collector picks, as one Move with one Undo record. The dialog draws the
 * cards of the current read, so it offers the current copies and closes once they are gone. A request with no answer
 * keeps its key, also when the dialog is closed and opened again, so trying again moves the copies once.
 */
export function usePutAway({
  wants,
  collection,
  detail,
  ownerRevision,
  shown,
  layout,
  unsaved,
  onStale,
  onPutAway,
}: {
  wants?: DeckWants;
  collection: CollectionReader;
  detail: DeckDetail;
  /** The owner revision of the page's newest read. `detail` skips a read made while its changes aren't saved. */
  ownerRevision: number;
  /** The Deck tab is shown. */
  shown: boolean;
  layout: DeckLayout;
  /** Deck List changes are saving or wait for Retry, so what is surplus isn't settled. */
  unsaved: boolean;
  /** A Put Away was refused because the cards changed: the Deck reads itself again. */
  onStale: () => void;
  onPutAway: SayPutAway;
}): { group: ReactNode; dialog: ReactNode } {
  const kit = useToast();
  const deckId = detail.location.id;
  const [stamp, restamp] = useState(0);
  const surplus = useRead(
    JSON.stringify(["riftbound", collection.owner, "deck-surplus", deckId]),
    useCallback(
      (signal) => wants!.surplus(deckId, signal),
      [wants, deckId, detail.listRevision, ownerRevision, stamp]
    ),
    shown && !!wants && !!deckId
  );
  // Every surplus card, or the ones the collector pressed; null while closed.
  const [target, setTarget] = useState<readonly string[] | "all" | null>(null);
  const places = useRead(
    JSON.stringify(["riftbound", collection.owner, "put-away-locations"]),
    useCallback((signal) => collection.locations(signal), [collection]),
    target !== null
  );
  const tree = useMemo(
    () => indexLocations(places.value?.nodes ?? []),
    [places.value]
  );
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const working = useRef(false);
  const attempt = useRef<Attempt<{
    items: PutAwayItem[];
    destinationId: string;
  }> | null>(null);
  const deckName = useRef(detail.location.name);
  deckName.current = detail.location.name;

  const all = surplus.value ?? [];
  const cards =
    target === null
      ? []
      : target === "all"
        ? all
        : all.filter((card) => target.includes(card.editionId));

  const open: OpenPutAway = (editionIds) => {
    if (working.current) return;
    setError("");
    setTarget(editionIds);
  };
  const close = () => {
    if (!working.current) setTarget(null);
  };
  useEffect(close, [shown]);

  // Nothing left to put away closes the dialog. A failure still showing moves to a toast, so the collector is always
  // told whether anything moved.
  const toast = useRef<number | null>(null);
  /** The collector left the Deck, so what a request under way comes to is said on the toast host. */
  const left = useRef(false);
  useEffect(() => {
    if (target === null || cards.length || busy) return;
    if (error)
      toast.current = kit.show({ message: error, focus: true, sticky: true });
    setTarget(null);
  }, [target, cards.length, busy, error, kit]);
  useEffect(() => {
    left.current = false;
    return () => {
      left.current = true;
      if (toast.current !== null) kit.dismiss(toast.current);
    };
  }, [kit]);

  const placeOf = (id: string) =>
    tree.byId.has(id) ? tree.path(id) : "the Location you chose";

  function confirmed(result: PutAwayResult, destinationId: string) {
    attempt.current = null;
    setTarget(null);
    restamp((n) => n + 1);
    const copies = copiesText(BigInt(result.copies));
    onPutAway(
      result,
      `Put away ${copies} to ${placeOf(destinationId)}.`,
      () =>
        `Undo returned ${copies} to ${deckName.current}. They're surplus again, not on its Deck List.`
    );
  }

  async function confirm(destinationId: string) {
    if (working.current || !wants || !cards.length) return;
    working.current = true;
    setBusy(true);
    setError("");
    const command = { items: putAwayItems(deckId, cards), destinationId };
    // Never aborted: leaving the Deck doesn't stop the Move, and the app still says it with its Undo.
    const options = (key: string) => ({
      signal: new AbortController().signal,
      idempotencyKey: key,
    });
    try {
      const earlier = attempt.current;
      const next = attemptFor(earlier, command);
      // An earlier Put Away with no answer may have moved the copies, so it is settled before anything else is sent.
      if (earlier && (next !== earlier || unsaved)) {
        const settled = await wants.earlierPutAway(
          { deckId, ...earlier.command },
          options(earlier.key)
        );
        if (settled) return confirmed(settled, earlier.command.destinationId);
        attempt.current = null;
      }
      if (unsaved) {
        setError(
          "Your Deck List changes aren't saved yet, so nothing moved. Try again once they are."
        );
        return;
      }
      attempt.current = next;
      const result = await wants.putAway(
        { deckId, ...command },
        options(next.key)
      );
      confirmed(result, destinationId);
    } catch (cause) {
      const failure = putAwayFailure(cause, placeOf(destinationId));
      if (!failure.retrySame) attempt.current = null;
      if (left.current) {
        const unsure =
          failure.retrySame ||
          (cause instanceof MoveError &&
            cause.code === "REPLAY_OUTCOME_UNAVAILABLE");
        kit.show({
          message: unsure
            ? `Put away may not have finished. Check ${deckName.current} before trying again.`
            : `Put away couldn't be completed, so nothing moved out of ${deckName.current}.`,
          sticky: true,
        });
        return;
      }
      if (failure.refreshDeck) {
        restamp((n) => n + 1);
        onStale();
      }
      if (failure.refreshTree) places.retry();
      setError(failure.text);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }

  return {
    group: surplus.failed ? (
      <div role="alert" className="mt-5 border-t border-border pt-4">
        <p className="m-0 mb-2">Surplus copies couldn't be loaded.</p>
        <Button onClick={surplus.retry}>Retry</Button>
      </div>
    ) : (
      all.length > 0 && (
        <div className="mt-5">
          <SurplusGroup cards={all} onPutAway={open}>
            <SurplusCards cards={all} view={layout} onPutAway={open} />
          </SurplusGroup>
        </div>
      )
    ),
    dialog: target !== null && cards.length > 0 && (
      <MoveDialog
        verb="Put Away"
        index={tree}
        initialExpanded={NOTHING_EXPANDED}
        groups={putAwayItems(deckId, cards)}
        copies={Number(surplusTotal(cards))}
        busy={busy}
        progress={busy ? "Putting away…" : ""}
        error={
          error ||
          (places.failed
            ? "Your Locations couldn't be loaded. Close this and try again."
            : "")
        }
        onConfirm={(destinationId) => void confirm(destinationId)}
        onCancel={close}
        history={false}
      />
    ),
  };
}
