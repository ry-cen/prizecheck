import { useCallback, useEffect, useRef, useState } from "react";
import {
  changeDeckList,
  DeckError,
  type DeckList,
  type DeckListChange,
  type DeckListCommandResult,
  type DeckListMove,
} from "../decks_generated";
import { useToast, type ToastInput } from "../../../ui/Toast";
import { batchMoves, restoringMoves } from "../../../deckListOrder";

/**
 * One collector action on the Deck List (#177): copies to add (positive) or take off (negative) per Card Edition,
 * from a library drag, the card popup's ±1, the copy sheet's ±1 or Swap, a copy dragged onto the library, or Delete;
 * or a line moved before or after another (#880, `moveLine`).
 */
export type DeckListEdit = {
  /** Per Edition id, the change in copies. */
  deltas: ReadonlyMap<string, bigint>;
  /** Lines to move, in turn, after every change in copies (#880). */
  moves?: readonly DeckListMove[];
  /** Each Edition's card name, so a merged batch that changes one Edition can name it. */
  names: ReadonlyMap<string, string>;
  /** The toast's words when this edit is sent on its own, for example "Added 1 Charizard ex." */
  message: string;
};

/** The last edit's outcome, for a line inside an open dialog: the toast host is inert behind a modal, so the card
 * popup and the copy sheet repeat its words and its Undo. */
export type EditFeedback = {
  /** Grows with every message, so a dialog shows only the ones after it opened. */
  id: number;
  message: string;
  /** Undo the batch the message names, or null once it can't be (done, refused or replaced). */
  undo: (() => void) | null;
  /** An Undo is on its way. */
  busy: boolean;
  /** Not to be announced: a reorder, which the Deck List said as it was made (#880). */
  quiet?: boolean;
};

export type EditNotice = {
  /** Grows with every notice raised, so a surface can tell a new notice from the one it already showed. */
  id: number;
  text: string;
  /** Send the same command again (a request whose outcome is unknown), or null. */
  retry: (() => void) | null;
};

type Batch = {
  edits: DeckListEdit[];
  /** Net change per Edition, from the edits. */
  deltas: Map<string, bigint>;
  /** Each changed Edition's quantity in the confirmed Deck List the batch was built on. */
  before: Map<string, bigint>;
  changes: DeckListChange[];
  /** The edits' moves the server can take after the changes, in turn. */
  moves: DeckListMove[];
  /** The confirmed Deck List's order the batch was built on, so its Undo can restore it. */
  order: string[];
  revision: number;
  key: string;
};

type UndoJob = {
  /** Which saved batch this undoes, in the order batches were saved. A refusal is dropped when a newer batch has been
   * saved, since that batch has its own Undo. Separate from `EditFeedback.id`, which names an announcement. */
  batch: number;
  message: string;
  changes: DeckListChange[];
  /** The moves that put every line back where it was before the batch. */
  moves: DeckListMove[];
  /** The revision the batch answered: the inverse is refused (STALE_DECK_LIST) if the list moved since. */
  revision: number;
  key: string;
};

type Options = {
  deckId: string;
  /** The Deck List the page shows (the last confirmed one: a command's answer or a Deck read); null while there is none
   * yet, and edits wait for it. */
  deckList: DeckList | null;
  /** A command answered: show its Deck List, Target Format and result at once. */
  onResult: (result: DeckListCommandResult) => void;
  /** Every command has landed: read the Deck again for its ownership, checks and surplus, which a command's answer
   * doesn't carry. */
  onSettled: () => void;
  /** Read the Deck now and give its Deck List (a batch answered STALE_DECK_LIST is rebuilt on it once). */
  reread: () => Promise<DeckList | null>;
  /** The Deck is gone (404). */
  onMissing: () => void;
};

const big = (value: string | undefined) => BigInt(value ?? "0");

export function copiesText(count: bigint): string {
  return `${count} ${count === 1n ? "copy" : "copies"}`;
}

/** A move of one line just before or just after another (#880), as an edit: "Moved Iono." */
export function moveLine(
  line: { edition_id: string; name: string },
  side: DeckListMove["side"],
  anchorEditionId: string
): DeckListEdit {
  return {
    deltas: new Map(),
    names: new Map([[line.edition_id, line.name]]),
    moves: [
      {
        edition_id: line.edition_id,
        side,
        anchor_edition_id: anchorEditionId,
      },
    ],
    message: `Moved ${line.name}.`,
  };
}

/** The toast's words for a batch: the edit's own words when it was sent alone, else what changed. */
export function batchMessage(batch: {
  edits: readonly DeckListEdit[];
  deltas: ReadonlyMap<string, bigint>;
  before: ReadonlyMap<string, bigint>;
  changes: readonly DeckListChange[];
}): string {
  if (batch.edits.length === 1) return batch.edits[0].message;
  if (!batch.changes.length) return "Deck List reordered.";
  let added = 0n;
  let removed = 0n;
  for (const change of batch.changes) {
    const difference =
      BigInt(change.quantity) - (batch.before.get(change.edition_id) ?? 0n);
    if (difference > 0n) added += difference;
    else removed -= difference;
  }
  if (batch.changes.length === 1) {
    const edition = batch.changes[0].edition_id;
    const name =
      batch.edits.find((edit) => edit.names.has(edition))?.names.get(edition) ??
      "this card";
    return added > 0n
      ? `Added ${added} ${name}.`
      : `Removed ${removed} ${name}.`;
  }
  const parts = [
    added > 0n && `added ${copiesText(added)}`,
    removed > 0n && `removed ${copiesText(removed)}`,
  ].filter(Boolean);
  return `Deck List changed: ${parts.join(", ")}.`;
}

/** Merges queued edits into one batch on the confirmed Deck List: each Edition's new total is its confirmed quantity
 * plus every queued change, never below 0. An Edition whose total doesn't move is left out. The edits' moves follow, in
 * turn, each kept only if the server can take it after the changes and the moves before it, and it moves a line. */
export function buildBatch(
  edits: DeckListEdit[],
  confirmed: DeckList,
  key: string
): Batch {
  const deltas = new Map<string, bigint>();
  for (const edit of edits)
    for (const [edition, delta] of edit.deltas)
      deltas.set(edition, (deltas.get(edition) ?? 0n) + delta);
  const listed = new Map(
    confirmed.lines.map((line) => [line.edition_id, big(line.quantity)])
  );
  const before = new Map<string, bigint>();
  const changes: DeckListChange[] = [];
  for (const [edition, delta] of deltas) {
    const was = listed.get(edition) ?? 0n;
    const total = was + delta < 0n ? 0n : was + delta;
    if (total === was) continue;
    before.set(edition, was);
    changes.push({ edition_id: edition, quantity: total.toString() });
  }
  const order = confirmed.lines.map((line) => line.edition_id);
  const { moves } = batchMoves(
    order,
    changes.map((change) => [change.edition_id, change.quantity !== "0"]),
    edits.flatMap((edit) => edit.moves ?? [])
  );
  return {
    edits,
    deltas,
    before,
    changes,
    moves,
    order,
    revision: confirmed.revision,
    key,
  };
}

/** The inverse of a saved batch: every changed line back to its total before, then the moves that put every line back
 * in the order before (none when that would take more moves than one batch takes). `after` is the order it answered. */
export function inverseOf(
  batch: Pick<Batch, "changes" | "before" | "order">,
  after: readonly string[]
): { changes: DeckListChange[]; moves: DeckListMove[] } {
  const changes = batch.changes.map((change) => ({
    edition_id: change.edition_id,
    quantity: (batch.before.get(change.edition_id) ?? 0n).toString(),
  }));
  const moves = restoringMoves(
    after,
    changes.map((change) => [change.edition_id, change.quantity !== "0"]),
    batch.order
  );
  return { changes, moves };
}

/**
 * The deck builder's Deck List edits (#177). Every add, remove or swap goes through the batch command
 * (POST /api/decks/{id}/deck-list/changes), one command at a time: edits made while one is on its way wait, and
 * the next batch merges all of them, so fast taps all count, in order. Each batch's totals are worked out when it
 * is sent, from the last confirmed Deck List plus the changes since.
 *
 * Each batch that lands shows a toast with Undo, which sends the inverse batch (every changed line back to its
 * total before, and every line back in its place) at the revision the batch answered; if the list moved since, the server refuses it and the toast
 * says "Can't undo: this deck changed." Deck List Undo never touches the inventory's Undo, nor the other way round.
 *
 * - A batch answered STALE_DECK_LIST (the list moved somewhere else) is rebuilt once on a fresh read; a second
 *   refusal drops it with a notice.
 * - A request whose outcome is unknown (no answer, or a 5xx) stops the queue with a notice whose Try again sends
 *   exactly that request again, with the same key, so the server replays it instead of applying it twice.
 * - Any other refusal drops that batch with a notice.
 *
 * `quantityOf` is an Edition's quantity as the collector expects it: confirmed, plus everything on its way. A request
 * whose outcome is unknown isn't counted (it may not have been saved); `uncertainOf` gives it, to be marked.
 */
export function useDeckListEdits({
  deckId,
  deckList,
  onResult,
  onSettled,
  reread,
  onMissing,
}: Options) {
  const kit = useToast();
  const live = useRef({ deckId, onResult, onSettled, reread, onMissing });
  live.current = { deckId, onResult, onSettled, reread, onMissing };
  const confirmed = useRef<DeckList | null>(null);
  if (
    deckList &&
    (!confirmed.current || deckList.revision >= confirmed.current.revision)
  )
    confirmed.current = deckList;
  const queued = useRef<DeckListEdit[]>([]);
  const inFlight = useRef<Batch | null>(null);
  const failed = useRef<Batch | null>(null);
  const rebuilt = useRef(new WeakSet<DeckListEdit>());
  const undoJob = useRef<UndoJob | null>(null);
  const undoing = useRef(false);
  const dirty = useRef(false);
  const pumping = useRef(false);
  const toastId = useRef<number | null>(null);
  // Names announcements: it grows only when a completed outcome is said (`say`), never for a pending state.
  const feedbackIds = useRef(0);
  // Counts saved edit batches, for the order of Undo jobs.
  const batchSeq = useRef(0);
  // What the toast and the feedback line are showing, so a pending Undo can change their state and not their words.
  const shownToast = useRef<ToastInput | null>(null);
  const shownJob = useRef<UndoJob | null>(null);
  const [, setTick] = useState(0);
  const redraw = () => setTick((value) => value + 1);
  const [notice, setNotice] = useState<EditNotice | null>(null);
  const [feedback, setFeedbackState] = useState<EditFeedback | null>(null);
  // A late answer after the page has gone must not show a toast (with an Undo) on the next page. Queued sends still
  // drain, so no tap is lost.
  const mounted = useRef(true);
  const setFeedback = (next: EditFeedback | null) => {
    if (mounted.current) setFeedbackState(next);
  };
  const noticeIds = useRef(0);
  const setNoticeIfMounted = (next: EditNotice | null) => {
    if (mounted.current) setNotice(next);
  };
  /** A new notice: every one gets a new id, even when its words are the same as the last one's. */
  const raise = (text: string, retryWith: (() => void) | null) =>
    setNoticeIfMounted({ id: ++noticeIds.current, text, retry: retryWith });

  // Leaving the Deck takes its toast down with the page.
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (toastId.current !== null) kit.dismiss(toastId.current);
    };
  }, [kit]);

  /** Says a completed outcome (a saved edit, an Undo done, uncertain or refused): always a new announcement, so the
   * same words twice are heard twice. A pending state never comes through here, see `markUndoBusy`. */
  function say(
    message: string,
    job: UndoJob | null,
    sticky = false,
    announce = true
  ) {
    if (!mounted.current) return;
    const id = ++feedbackIds.current;
    // An open dialog with its own feedback line (the card popup, the copy sheet) says this in the place the collector
    // is working, and the toast host is inert behind the modal, so the toast stays on screen but doesn't announce.
    const inline = !!document.querySelector(
      "dialog[open] [data-edit-feedback]"
    );
    const input: ToastInput = {
      message,
      announce: announce && !inline,
      action: job
        ? {
            label: "Undo",
            keepOpen: true,
            onAction: () => requestUndo(job),
          }
        : undefined,
      sticky,
    };
    toastId.current = kit.show(input);
    shownToast.current = input;
    shownJob.current = job;
    setFeedback({
      id,
      message,
      undo: job ? () => requestUndo(job) : null,
      busy: false,
      ...(announce ? {} : { quiet: true }),
    });
  }

  /** An Undo is on its way: its button is busy, and nothing said changes. The words and the announcement stay as
   * they were; the outcome is said by `say` when it lands. */
  function markUndoBusy() {
    const input = shownToast.current;
    if (input?.action && toastId.current !== null)
      kit.update(toastId.current, {
        ...input,
        action: { ...input.action, busy: true },
      });
    if (mounted.current)
      setFeedbackState(
        (current) => current && { ...current, undo: null, busy: true }
      );
  }

  function requestUndo(job: UndoJob) {
    if (undoJob.current || undoing.current) return;
    undoJob.current = job;
    // Only the Undo the page is showing has a button to mark: a late press on an older one changes nothing on screen.
    if (shownJob.current === job) markUndoBusy();
    void pump();
  }

  async function send(batch: Batch) {
    inFlight.current = batch;
    redraw();
    try {
      const result = await changeDeckList(live.current.deckId, {
        revision: batch.revision,
        idempotency_key: batch.key,
        changes: batch.changes,
        ...(batch.moves.length ? { moves: batch.moves } : {}),
      });
      inFlight.current = null;
      confirmed.current = result.deck_list;
      dirty.current = true;
      if (mounted.current) live.current.onResult(result);
      const message = batchMessage(batch);
      // A reorder alone was said by the Deck List as it was made (useLineReorder): the toast keeps its Undo quietly.
      say(
        message,
        {
          batch: ++batchSeq.current,
          message,
          ...inverseOf(
            batch,
            result.deck_list.lines.map((line) => line.edition_id)
          ),
          revision: result.deck_list.revision,
          key: crypto.randomUUID(),
        },
        false,
        batch.changes.length > 0
      );
    } catch (cause) {
      inFlight.current = null;
      if (!(cause instanceof DeckError) || cause.status >= 500) {
        failed.current = batch;
        raise(
          "Your last Deck List change may not have been saved. Try again to check safely.",
          retry
        );
        redraw();
        return;
      }
      dirty.current = true;
      if (cause.status === 404) {
        queued.current = [];
        if (mounted.current) live.current.onMissing();
        return;
      }
      if (
        cause.code === "STALE_DECK_LIST" &&
        !batch.edits.some((edit) => rebuilt.current.has(edit))
      ) {
        // The list moved somewhere else: rebuild these edits once on a fresh read, ahead of anything queued.
        for (const edit of batch.edits) rebuilt.current.add(edit);
        queued.current = [...batch.edits, ...queued.current];
        const fresh = mounted.current ? await live.current.reread() : null;
        if (fresh && fresh.revision >= (confirmed.current?.revision ?? 0))
          confirmed.current = fresh;
        return;
      }
      raise(
        cause.code === "STALE_DECK_LIST"
          ? // No read follows this refusal here (the rebuild above already used its one), so it can't claim the Deck is up to date.
            "This Deck changed somewhere else, so your last change wasn't saved."
          : cause.code === "EDITION_UNAVAILABLE"
            ? "That card can't be added any more, so the Deck List wasn't changed."
            : "The Deck List couldn't be changed. Please try again.",
        null
      );
    }
  }

  async function sendUndo(job: UndoJob) {
    undoing.current = true;
    try {
      const result = await changeDeckList(live.current.deckId, {
        revision: job.revision,
        idempotency_key: job.key,
        changes: job.changes,
        ...(job.moves.length ? { moves: job.moves } : {}),
      });
      confirmed.current = result.deck_list;
      dirty.current = true;
      if (mounted.current) live.current.onResult(result);
      say(`Undone: ${job.message}`, null);
    } catch (cause) {
      if (!(cause instanceof DeckError) || cause.status >= 500) {
        // No answer: the same key makes pressing Undo again apply it once.
        say("Undo may not have finished. Try again to check safely.", job);
        return;
      }
      dirty.current = true;
      if (cause.status === 404) {
        if (mounted.current) live.current.onMissing();
        return;
      }
      // A newer batch has its own toast and Undo: don't replace them with this refusal.
      if (job.batch < batchSeq.current) return;
      say(
        cause.code === "STALE_DECK_LIST"
          ? "Can't undo: this deck changed."
          : "That Undo is no longer available.",
        null,
        true
      );
    } finally {
      undoing.current = false;
    }
  }

  // One command at a time: queued edits first (merged into one batch), then a requested Undo, then one Deck read
  // once everything has landed.
  async function pump() {
    if (pumping.current) return;
    pumping.current = true;
    try {
      for (;;) {
        if (failed.current || !confirmed.current) return;
        if (queued.current.length) {
          const edits = queued.current;
          queued.current = [];
          const batch = buildBatch(
            edits,
            confirmed.current,
            crypto.randomUUID()
          );
          if (batch.changes.length || batch.moves.length) await send(batch);
          redraw();
          continue;
        }
        if (undoJob.current) {
          const job = undoJob.current;
          undoJob.current = null;
          await sendUndo(job);
          continue;
        }
        if (dirty.current) {
          dirty.current = false;
          if (mounted.current) live.current.onSettled();
        }
        return;
      }
    } finally {
      pumping.current = false;
    }
  }

  function retry() {
    const batch = failed.current;
    if (!batch) return;
    failed.current = null;
    setNoticeIfMounted(null);
    void (async () => {
      pumping.current = true;
      try {
        await send(batch);
      } finally {
        pumping.current = false;
      }
      void pump();
    })();
  }

  // A new Deck's edits wait for its create (#874): they go once there is a Deck List to build on.
  const listed = deckList !== null;
  useEffect(() => {
    if (listed) void pump();
  }, [listed]);

  const edit = useCallback((next: DeckListEdit) => {
    queued.current = [...queued.current, next];
    setNotice((current) => (current?.retry ? current : null));
    redraw();
    void pump();
    // pump reads only refs, so one stable edit serves every render.
  }, []);

  const quantityOf = (editionId: string): bigint => {
    const line = confirmed.current?.lines.find(
      (item) => item.edition_id === editionId
    );
    let total = big(line?.quantity);
    // A change whose outcome is unknown isn't counted: it may not have been saved, and the count the collector
    // sees must match the Deck List the page shows. `uncertainOf` marks it; Try again sends the same request again.
    if (inFlight.current) total += inFlight.current.deltas.get(editionId) ?? 0n;
    for (const queuedEdit of queued.current)
      total += queuedEdit.deltas.get(editionId) ?? 0n;
    return total < 0n ? 0n : total;
  };

  /** The moves on their way or queued, in turn (#880): the page shows the Deck List in the order they make, as
   * `quantityOf` counts the copies on their way. */
  const pendingMoves = (): DeckListMove[] => [
    ...(inFlight.current?.moves ?? []),
    ...queued.current.flatMap((queuedEdit) => queuedEdit.moves ?? []),
  ];

  /** The change to an Edition's copies that was sent without an answer and waits for Try again (0 when none). */
  const uncertainOf = (editionId: string): bigint =>
    failed.current?.deltas.get(editionId) ?? 0n;

  function working() {
    return (
      inFlight.current !== null ||
      failed.current !== null ||
      queued.current.length > 0 ||
      undoJob.current !== null ||
      undoing.current
    );
  }

  return {
    edit,
    quantityOf,
    uncertainOf,
    pendingMoves: pendingMoves(),
    /** A command or an Undo is on its way, waiting to be sent again, or queued, as of this render. */
    busy: working(),
    /** The same, read now: for an effect that may run late, after an event handler queued an edit. */
    busyNow: working,
    notice,
    feedback,
    /** Focus the toast's Undo, when the control that made the edit has left the page. */
    focusUndo: () =>
      toastId.current !== null ? kit.focus(toastId.current) : false,
  };
}
