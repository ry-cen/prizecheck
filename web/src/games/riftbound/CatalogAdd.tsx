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
  QUEUE_CLEARED,
  QUEUE_FULL,
} from "../../catalog/catalogText";
import { QuickAdd } from "../../catalog/QuickAdd";
import { useStoredAddQueue } from "../../catalog/useStoredAddQueue";
import { Button } from "../../ui/Button";
import { useToast } from "../../ui/Toast";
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
  /** Absent for a reader who can't add: no + and no bar. */
  writer?: CollectionWriter;
  /** The Catalog is the page shown. */
  active: boolean;
  onAdded: (
    result: WriteResult,
    message: string,
    undo: UndoRecord | undefined,
    focus: boolean
  ) => void;
};

/**
 * Riftbound's add queue (Pokémon's, #175): a + on every tile queues Editions, kept for this collector in Riftbound's
 * own session storage, and the add bar adds them to one Storage Leaf or Deck as one batch with one Undo. The bar shows
 * from the first queued card until the queue is cleared or added, or while it reports a failed or settled add (#775).
 * The queue outlives a reload; a batch whose answer was lost is sent again under its key, so it never adds twice. The
 * caller mounts it once per collector, keyed by game and owner, so the stored queue's hook keeps one game for its life.
 */
export function useCatalogAdd({
  catalog,
  collection,
  writer,
  active,
  onAdded,
}: Props) {
  const canAdd = !!writer && !!collection;
  const [source] = useState(() => riftboundAddQueue(catalog, collection));
  const stored = useStoredAddQueue("page", source);
  const { queue, setQueue, chosen, setChosen, pending } = stored;
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const [failure, setFailure] = useState("");
  const [settled, setSettled] = useState<{ copies: number; path: string }>();
  const queued = queue.size > 0;
  const barFailure =
    failure ||
    (stored.blocked
      ? batchFailed("REPLAY_OUTCOME_UNAVAILABLE", false, null)
      : !busy && pending.current
        ? batchFailed("", true, null)
        : "");
  const showBar =
    canAdd && active && (queued || barFailure !== "" || settled !== undefined);
  const tree = useRead(
    JSON.stringify(["riftbound", "add-locations", collection?.owner ?? ""]),
    useCallback(
      async (signal) => (await collection?.locations(signal))?.nodes ?? [],
      [collection]
    ),
    showBar
  );
  const index = indexLocations(tree.value ?? []);
  const leaves = addLeaves(tree.value ?? []).map((n) => ({
    id: n.id,
    label: index.path(n.id),
  }));
  // An uncertain batch keeps its Location, even one that is gone; otherwise the chosen leaf, or the default.
  const fallback = defaultLeaf(tree.value ?? [])?.id;
  const target =
    leaves.find((leaf) => leaf.id === chosen) ??
    (pending.current && chosen === pending.current.locationId
      ? { id: pending.current.locationId, label: pending.current.path }
      : null) ??
    leaves.find((leaf) => leaf.id === fallback) ??
    null;
  // Only the Location is missing, and it is on its way: a Clear can hide the bar before an answer, which stops that
  // read, and Undo always starts one.
  const waiting =
    showBar &&
    target === null &&
    !tree.failed &&
    (tree.value === undefined || tree.refreshing) &&
    stored.ready &&
    !stored.blocked;
  const toast = useToast();
  // The latest Clear's Undo toast, while it can still put the queue back.
  const clearToast = useRef<number | null>(null);
  function retireClear() {
    if (clearToast.current !== null) toast.dismiss(clearToast.current);
    clearToast.current = null;
  }
  useEffect(() => {
    if (!active) retireClear();
  }, [active]);
  const lifetime = useRef(new AbortController());
  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    return () => controller.abort();
  }, []);
  // The queue lives in this tab's session: closing the tab still loses it, so the browser asks first.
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
  // Where focus goes once the bar has changed under it: its Add button when there is one to press, else the search box
  // beside it in the pinned controls (`pinned`, kept from before the bar went).
  const focusNext = useRef<{ pinned: HTMLElement; add: boolean } | null>(null);
  useLayoutEffect(() => {
    const next = focusNext.current;
    if (!next) return;
    focusNext.current = null;
    const add = next.add
      ? bar.current?.querySelector<HTMLButtonElement>(
          "[data-queue-add]:not(:disabled)"
        )
      : null;
    (
      add ?? next.pinned.querySelector<HTMLInputElement>('input[type="search"]')
    )?.focus();
  });

  // There turned out to be no Location to add to: Add can't be pressed, so focus on it would be lost.
  useLayoutEffect(() => {
    if (waiting || targetId) return;
    const add = bar.current?.querySelector("[data-queue-add]:disabled");
    if (add && add === document.activeElement)
      bar.current?.parentElement
        ?.querySelector<HTMLInputElement>('input[type="search"]')
        ?.focus();
  }, [waiting, targetId]);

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
    retireClear();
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
      onAdded(
        outcome,
        batchAddedText(copies, outcome.path),
        outcome.undo,
        true
      );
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
          <Button onClick={stored.clear}>Discard Queue</Button>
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
  return {
    /** The restore and uncertain-add notices, above the pinned controls. */
    notices,
    /** The add bar while it shows, for the pinned controls. */
    bar: showBar && (
      <div ref={bar} className="contents">
        <AddBar
          fixed={null}
          options={
            target && !leaves.some((leaf) => leaf.id === target.id)
              ? [target, ...leaves]
              : leaves
          }
          targetId={target?.id ?? null}
          onTarget={(id) => {
            retireClear();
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
          waiting={waiting}
          busy={busy}
          failure={barFailure}
          settled={
            settled
              ? earlierBatchFinished(settled.copies, settled.path, queued)
              : ""
          }
          note={
            (!stored.restoreFailed && stored.notice) ||
            (hasRoom(queue) ? "" : QUEUE_FULL)
          }
          recovery={null}
          onClear={() => {
            setFailure("");
            setSettled(undefined);
            retireClear();
            const pinned = bar.current?.parentElement;
            const restore = stored.clearUndo();
            if (!restore) {
              if (pinned) focusNext.current = { pinned, add: false };
              return;
            }
            const id = toast.show({
              message: QUEUE_CLEARED,
              focus: true,
              action: {
                label: "Undo",
                onAction: () => {
                  if (clearToast.current !== id) return;
                  clearToast.current = null;
                  const back = restore();
                  if (pinned) focusNext.current = { pinned, add: back };
                },
              },
              onDismiss: () => {
                if (clearToast.current === id) clearToast.current = null;
              },
            });
            clearToast.current = id;
          }}
          onAdd={() => void addAll()}
        />
      </div>
    ),
    /** How many copies of `edition` are queued, for its tile's name. */
    count: (edition: Edition) => queue.get(edition.id)?.count ?? 0,
    /** The tile's + (− N + once queued), for a collector who can add. */
    quick: (edition: Edition) => {
      if (!canAdd) return null;
      const count = queue.get(edition.id)?.count ?? 0;
      return (
        <QuickAdd
          words={words(edition)}
          count={count}
          canAdd={count > 0 ? count < MAX_ADD : hasRoom(queue)}
          onChange={(by) => change(edition, by)}
        />
      );
    },
  };
}
