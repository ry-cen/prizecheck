import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { AddBar } from "../../catalog/AddBar";
import { bump, hasRoom, queueItems } from "../../catalog/addQueue";
import { addWith, type AddSender } from "../../catalog/cardActions";
import {
  ADD_UNKNOWN,
  batchAddedText,
  batchFailed,
  earlierBatchFinished,
  MAX_ADD,
  QUEUE_FULL,
} from "../../catalog/catalogText";
import { QUEUE_CLEARED } from "../../catalog/recoveryNotice";
import { QuickAdd } from "../../catalog/QuickAdd";
import { useStoredAddQueue } from "../../catalog/useStoredAddQueue";
import { Button } from "../../ui/Button";
import { indexLocations } from "../../workspace/locationTree";
import { addLeaves, defaultLeaf, riftboundAddQueue } from "./addQueue";
import { place, type CatalogReader, type Edition } from "./catalog";
import {
  CollectionError,
  type AddResult,
  type CollectionReader,
  type CollectionWriter,
  type UndoRecord,
  type WriteResult,
} from "./collection";
import { quantity } from "./quantity";
import { useRead } from "./read";

/** A queued Edition in a few words, for the bar and the tile's −/+: "Alpha Sprite OGN P-7 Normal". */
const words = (e: Edition) => `${e.name} ${place(e)} ${e.finish}`;

type Props = {
  catalog: CatalogReader;
  /** Absent while signed out: nothing is queued or stored then. */
  collection?: CollectionReader;
  writer?: CollectionWriter;
  /** The Catalog is shown in Add to a Location (never without a writer). */
  adding: boolean;
  onAdded: (result: WriteResult, message: string, undo?: UndoRecord) => void;
};

/**
 * Riftbound's Add to a Location (Pokémon's Add mode, #175): a queue of Editions kept for this collector in Riftbound's
 * own session storage, added to one Storage Leaf or Deck as one batch with one Undo. The queue outlives Browse and a
 * reload; a batch whose answer was lost is sent again under its key, so it never adds twice. The caller mounts it once
 * per collector, keyed by game and owner, so the stored queue's hook keeps one game for its life.
 */
export function useCatalogAdd({
  catalog,
  collection,
  writer,
  adding,
  onAdded,
}: Props) {
  const [source] = useState(() => riftboundAddQueue(catalog, collection));
  const stored = useStoredAddQueue("page", source);
  const tree = useRead(
    JSON.stringify(["riftbound", "add-locations", collection?.owner ?? ""]),
    useCallback(
      async (signal) => (await collection?.locations(signal))?.nodes ?? [],
      [collection]
    ),
    adding
  );
  const index = indexLocations(tree.value ?? []);
  const leaves = addLeaves(tree.value ?? []).map((n) => ({
    id: n.id,
    label: index.path(n.id),
  }));
  const { queue, setQueue, chosen, setChosen, pending } = stored;
  // An uncertain batch keeps its Location, even one that is gone; otherwise the chosen leaf, Unsorted, or the first.
  const fallback = defaultLeaf(addLeaves(tree.value ?? []))?.id;
  const target =
    leaves.find((leaf) => leaf.id === chosen) ??
    (pending.current && chosen === pending.current.locationId
      ? { id: pending.current.locationId, label: pending.current.path }
      : null) ??
    leaves.find((leaf) => leaf.id === fallback) ??
    null;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failure, setFailure] = useState("");
  const [settled, setSettled] = useState<{ copies: number; path: string }>();
  const [cleared, setCleared] = useState<{ restore: () => boolean }>();
  const focusUndo = useRef(false);
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  // The queue lives in this tab's session: closing the tab still loses it, so the browser asks first.
  const queued = queue.size > 0;
  useEffect(() => {
    if (!queued) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [queued]);
  // An earlier add's notice belongs to the Location it was for.
  const targetId = target?.id;
  useEffect(() => setSettled(undefined), [targetId]);
  const bar = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!focusUndo.current) return;
    focusUndo.current = false;
    bar.current
      ?.querySelector<HTMLButtonElement>('[data-recovery-action="bar"]')
      ?.focus();
  });

  const sender = useMemo<AddSender<AddResult>>(
    () => ({
      send: async (command) => {
        if (!writer) throw new Error("Signed out");
        return writer.add(
          {
            locationId: command.locationId,
            items: command.items.map((item) => ({
              editionId: item.editionId,
              quantity: quantity(item.quantity),
            })),
          },
          { signal: lifetime.current.signal, idempotencyKey: command.key }
        );
      },
      refusal: (cause) =>
        cause instanceof CollectionError
          ? { code: cause.code, editionId: cause.editionId }
          : { code: "", editionId: null },
    }),
    [writer]
  );

  function change(edition: Edition, by: 1 | -1) {
    if (busyRef.current || !stored.ready) return;
    setCleared(undefined);
    setFailure("");
    setSettled(undefined);
    if (target) setChosen(target.id);
    setQueue((current) => bump(current, edition.id, edition, by));
  }

  async function addAll() {
    if (
      busyRef.current ||
      !stored.ready ||
      stored.blocked ||
      !target ||
      queue.size === 0
    )
      return;
    busyRef.current = true;
    setBusy(true);
    setFailure("");
    setSettled(undefined);
    const outcome = await addWith(
      sender,
      target.id,
      target.label,
      queueItems(queue),
      pending,
      stored.submitting
    );
    stored.settle(outcome);
    busyRef.current = false;
    setBusy(false);
    if (outcome.ok) {
      const copies = outcome.items.reduce((n, item) => n + item.quantity, 0);
      // An earlier batch that may have completed is settled first (#196): only its copies leave the queue.
      if (outcome.settledEarlier) setSettled({ copies, path: outcome.path });
      onAdded(outcome, batchAddedText(copies, outcome.path), outcome.undo);
      return;
    }
    const refused = outcome.editionId
      ? queue.get(outcome.editionId)?.edition
      : undefined;
    setFailure(
      batchFailed(outcome.code, outcome.retry, refused ? words(refused) : null)
    );
    if (outcome.code === "LOCATION_NOT_FOUND") tree.retry();
  }

  const notices = (
    <>
      {stored.restoreFailed && (
        <div role="alert" className="flex flex-wrap items-center gap-2">
          <p className="m-0 text-meta">{stored.notice}</p>
          <Button onClick={stored.clear}>Discard queue</Button>
        </div>
      )}
      {stored.uncertain && (
        <div role="status" className="flex flex-wrap items-center gap-2">
          <p className="m-0 text-meta">{ADD_UNKNOWN}</p>
          <Button onClick={stored.dismiss}>Dismiss</Button>
        </div>
      )}
    </>
  );
  const recovery =
    cleared && !queued
      ? {
          message: QUEUE_CLEARED,
          onUndo: () => {
            cleared.restore();
            setCleared(undefined);
          },
        }
      : null;
  return {
    /** The restore and uncertain-add notices, and in Add to a Location its bar. */
    bar: (
      <>
        {notices}
        {adding && (
          // No box of its own, so the bar sticks across the Catalog; it sticks under Riftbound's header at every width.
          <div
            ref={bar}
            className="contents [--layout-sticky-top:var(--spacing-header)]"
          >
            <AddBar
              fixed={null}
              options={
                target && !leaves.some((leaf) => leaf.id === target.id)
                  ? [target, ...leaves]
                  : leaves
              }
              targetId={target?.id ?? null}
              onTarget={(id) => {
                setCleared(undefined);
                setChosen(id);
              }}
              optionsText={
                tree.failed
                  ? "Locations unavailable"
                  : tree.value
                    ? "No Storage Leaves yet"
                    : "Loading Locations…"
              }
              queue={queue}
              words={words}
              ready={target !== null && stored.ready && !stored.blocked}
              busy={busy}
              failure={
                failure ||
                (stored.blocked
                  ? batchFailed("REPLAY_OUTCOME_UNAVAILABLE", false, null)
                  : !busy && pending.current
                    ? batchFailed("", true, null)
                    : "")
              }
              settled={
                settled
                  ? earlierBatchFinished(settled.copies, settled.path, queued)
                  : ""
              }
              note={
                (!stored.restoreFailed && stored.notice) ||
                (hasRoom(queue) ? "" : QUEUE_FULL)
              }
              recovery={recovery}
              onClear={() => {
                setFailure("");
                setSettled(undefined);
                const restore = stored.clearUndo();
                setCleared(restore ? { restore } : undefined);
                focusUndo.current = !!restore;
              }}
              onAdd={() => void addAll()}
              stick="page"
            />
          </div>
        )}
      </>
    ),
    /** How many copies of `edition` are queued, for its tile's name. */
    count: (edition: Edition) => queue.get(edition.id)?.count ?? 0,
    /** The tile's − N +, in Add to a Location. */
    quick: (edition: Edition) => {
      if (!adding) return null;
      const count = queue.get(edition.id)?.count ?? 0;
      return (
        <QuickAdd
          words={words(edition)}
          count={count}
          canAdd={count > 0 ? count < MAX_ADD : hasRoom(queue)}
          onChange={(by) => change(edition, by)}
          className="right-1.5 bottom-[calc(var(--tile-names-height)+var(--space-1))]"
        />
      );
    },
  };
}
