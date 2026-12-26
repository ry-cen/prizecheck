import {
  DeckError,
  type DeckChange,
  type DeckDetail,
  type DeckListState,
  type DeckWriter,
} from "./decks";
import {
  applyMoves,
  batchMoves,
  restoringMoves,
  type LineMove,
} from "../../deckListOrder";
import { quantity, ZERO, type Quantity } from "./quantity";
const deleted = (e: unknown) =>
  e instanceof DeckError && e.code === "DECK_NOT_FOUND";
export type DeckListUndo = {
  input: DeckChange;
  idempotencyKey: string;
  message: string;
  /** What a landed Undo says; "Undone: <message>" by default. */
  undone?: string;
};
export type DeckListFeedback = {
  id: number;
  message: string;
  undo: DeckListUndo | null;
  /** A refused Undo: it stays up until replaced or dismissed, since nothing else says it. */
  sticky: boolean;
  /** A reorder alone, which the Deck List said as it was made (useLineReorder): shown without being said again. */
  quiet?: boolean;
  /** Its toast takes the focus: the button that asked for the change has left the page. */
  focus?: boolean;
};
/** A Deck List line's switch to a version the collector owns (#952), as the offer read it. */
export type VersionSwitch = Omit<DeckChange, "deckId"> & {
  /** What a saved switch says, with its Undo. */
  message: string;
};
const listedCover = (id: string | null, lines: DeckDetail["lines"]) =>
  lines.some((l) => l.edition.id === id) ? id : null;
const copies = (n: bigint) => `${n} ${n === 1n ? "copy" : "copies"}`;
const atLeastZero = (n: bigint) => (n < 0n ? 0n : n);
type Listed = { editionId: string; quantity: Quantity };
const listedOf = (detail: Pick<DeckDetail, "lines">): Listed[] =>
  detail.lines.map((l) => ({ editionId: l.edition.id, quantity: l.quantity }));
const targets = (changes: DeckChange["changes"]) =>
  new Map(changes.map((c) => [c.editionId, BigInt(c.quantity)]));
const listedChanges = (changes: DeckChange["changes"]) =>
  changes.map((c): [string, boolean] => [c.editionId, c.quantity !== ZERO]);
/** The inverse batch of a saved change over the lines it changed, at the revision the change answered, with the moves
 * that put every line back in its place (#880) and words that say what it did; null when it changed nothing. */
function undoFor(
  input: DeckChange,
  before: readonly Listed[],
  after: DeckListState,
  names: readonly DeckDetail["lines"][number][]
): DeckListUndo | null {
  let added = 0n,
    removed = 0n;
  const changes: DeckChange["changes"] = [];
  for (const change of input.changes) {
    const was =
      before.find((l) => l.editionId === change.editionId)?.quantity ?? ZERO;
    if (was === change.quantity) continue;
    changes.push({ editionId: change.editionId, quantity: was });
    const difference = BigInt(change.quantity) - BigInt(was);
    if (difference > 0n) added += difference;
    else removed -= difference;
  }
  const moves = restoringMoves(
    after.lines.map((l) => l.edition.id),
    listedChanges(changes),
    before.map((l) => l.editionId)
  );
  if (!changes.length && !moves.length) return null;
  const moved = new Set(input.moves?.map((m) => m.edition_id));
  const one =
    changes.length === 1
      ? changes[0].editionId
      : !changes.length && moved.size === 1 && [...moved][0];
  const name =
    one &&
    [...after.lines, ...names].find((l) => l.edition.id === one)?.edition.name;
  return {
    input: {
      deckId: input.deckId,
      listRevision: after.listRevision,
      changes,
      ...(moves.length ? { moves } : {}),
    },
    idempotencyKey: crypto.randomUUID(),
    message: !changes.length
      ? one
        ? `Moved ${name || "this card"}.`
        : "Deck List reordered."
      : one
        ? `${added ? `Added ${added}` : `Removed ${removed}`} ${name || "this card"}.`
        : `Deck List changed: ${[added && `added ${copies(added)}`, removed && `removed ${copies(removed)}`].filter(Boolean).join(", ")}.`,
  };
}
/** A single Deck's write queue. Pending totals are absolute; clicks during a request accumulate against the visible total.
 * Moves (#880) queue in turn and go with the next batch, after its changes; a move the list can't take by then (its
 * line or anchor gone) is dropped. */
export class DeckEdits {
  private phase: "open" | "gone" | "disposed" = "open";
  private get alive() {
    return this.phase === "open";
  }
  get gone() {
    return this.phase === "gone";
  }
  /** A change may have been saved without an answer, or a needed reread failed, so `detail` may be out of date. Only a
   * later read of the Deck settles it. */
  unsure = false;
  private controller = new AbortController();
  private totals = new Map<string, bigint>();
  private moves: LineMove[] = [];
  private attempt?: {
    input: DeckChange;
    key: string;
    before: DeckDetail;
    /** How many queued moves the batch took, sent or dropped. */
    consumed: number;
  };
  private running = false;
  private undoing = false;
  /** While an Undo or a switch is on its way, steps build on the totals it sets, as Pokémon queues them behind an Undo. */
  private stepBase: { before: DeckDetail; target: Map<string, bigint> } | null =
    null;
  error = "";
  feedback: DeckListFeedback | null = null;
  /** Set by the view: shows each outcome on the toast host, or takes it down (null). */
  onSay?: (feedback: DeckListFeedback | null) => void;
  private said = 0;
  private say(
    message: string,
    undo: DeckListUndo | null,
    sticky = false,
    { quiet = false, focus = false } = {}
  ) {
    this.feedback = { id: ++this.said, message, undo, sticky, quiet, focus };
    this.onSay?.(this.feedback);
  }
  private paused = false;
  private needsReload = false;
  private refused = false;
  private isolate = new Set<string>();
  /** Saved cover picks, which date a read by whether one was saved while it was on its way. */
  private coverSaves = 0;
  private reconcile(fresh: DeckDetail, refusal = false) {
    let dropped = false;
    for (const id of this.totals.keys()) {
      if (this.listed(id) !== this.listed(id, fresh)) {
        this.totals.delete(id);
        this.isolate.delete(id);
        dropped = true;
      }
    }
    this.installDetail(fresh);
    if (dropped) {
      this.paused = true;
      this.error = refusal
        ? "That card can't be added any more, and this Deck changed, so some changes weren’t saved. Review the Deck List."
        : "This Deck changed, so some changes weren’t saved. Review the Deck List.";
    }
    return dropped;
  }
  /** The Deck was deleted elsewhere, so nothing queued or added later can be saved. */
  private deckDeleted() {
    this.phase = "gone";
    this.feedback = null;
    this.onSay?.(null);
    this.totals.clear();
    this.moves = [];
    this.isolate.clear();
    this.attempt = undefined;
    this.error =
      "This Deck isn't available any more, so your last changes weren't saved.";
  }
  /** `held`: a new Deck that doesn't exist yet (#874). Steps wait, against its empty Deck List, until `adopt`. */
  constructor(
    public detail: DeckDetail,
    private writer: Pick<DeckWriter, "changeDeckList">,
    private changed: () => void,
    private held = false
  ) {}
  /** The new Deck was created: the steps made meanwhile go out as one change to its Deck List. */
  adopt(location: DeckDetail["location"]) {
    if (!this.alive || !this.held) return;
    this.held = false;
    this.detail = { ...this.detail, location };
    this.changed();
    void this.flush();
  }
  acceptLocation(location: DeckDetail["location"]) {
    if (
      !this.alive ||
      location.id !== this.detail.location.id ||
      location.version <= this.detail.location.version
    )
      return;
    this.detail = { ...this.detail, location };
    this.changed();
  }
  private installDetail(detail: DeckDetail) {
    const location =
      this.detail.location.version > detail.location.version
        ? this.detail.location
        : detail.location;
    this.detail =
      detail.listRevision >= this.detail.listRevision
        ? { ...detail, location }
        : { ...this.detail, location };
  }
  /** A Deck List change's answer. The change moves no owner revision, and clears a cover whose line it took off. */
  private installAnswer(after: DeckListState) {
    this.installDetail({
      ...after,
      location: after.location ?? this.detail.location,
      ownerRevision: this.detail.ownerRevision,
      coverId: listedCover(this.detail.coverId, after.lines),
    });
  }
  /** While a change is on its way, only the Location and the cover are taken from a read: the change's answer brings
   * the Deck List. */
  acceptRead(detail: DeckDetail) {
    if (!this.alive || this.detail === detail) return;
    this.acceptLocation(detail.location);
    if (!this.busy) {
      this.installDetail(detail);
      this.unsure = false;
    } else if (detail.listRevision >= this.detail.listRevision)
      this.detail = { ...this.detail, coverId: detail.coverId };
    this.changed();
  }
  /** A saved cover pick, null when cleared. If its line has left the list since, the server has cleared the pick. False
   * once the collector has left the Deck, or it is gone. */
  acceptCover(coverId: string | null): boolean {
    if (!this.alive) return false;
    this.coverSaves++;
    this.detail = {
      ...this.detail,
      coverId: listedCover(coverId, this.detail.lines),
    };
    this.changed();
    return true;
  }
  /** Another command found the Deck deleted. */
  missing() {
    if (!this.alive) return;
    this.deckDeleted();
    this.changed();
  }
  /** The Deck List's lines in the order the collector expects (#880): as read, then the moves on their way and queued,
   * as `quantity` counts the totals on their way. */
  get lines(): DeckDetail["lines"] {
    const sent = this.attempt;
    const moves = [
      ...(sent?.input.moves ?? []),
      ...this.moves.slice(sent?.consumed ?? 0),
    ];
    if (!moves.length) return this.detail.lines;
    const lines = new Map(this.detail.lines.map((l) => [l.edition.id, l]));
    return applyMoves([...lines.keys()], moves).map((id) => lines.get(id)!);
  }
  private listed(id: string, detail = this.detail) {
    return BigInt(
      detail.lines.find((l) => l.edition.id === id)?.quantity ?? ZERO
    );
  }
  quantity(id: string) {
    return (
      this.totals.get(id) ?? this.stepBase?.target.get(id) ?? this.listed(id)
    );
  }
  private get queued() {
    return this.totals.size > 0 || this.moves.length > 0;
  }
  get busy() {
    return this.running || this.queued;
  }
  get savingEdits() {
    return this.queued || (this.running && !this.undoing);
  }
  get undoBusy() {
    return this.undoing;
  }
  get canRetry() {
    return this.paused && this.queued;
  }
  adjust(id: string, delta: bigint) {
    if (!this.alive) return;
    if (!this.paused) {
      this.error = "";
      this.refused = false;
    }
    this.feedback = null;
    this.totals.set(id, atLeastZero(this.quantity(id) + delta));
    this.changed();
    if (!this.paused) void this.flush();
  }
  /** Moves the line `id` just before or just after the line `anchorId` (#880). */
  move(id: string, side: LineMove["side"], anchorId: string) {
    if (!this.alive) return;
    if (!this.paused) {
      this.error = "";
      this.refused = false;
    }
    this.feedback = null;
    this.moves.push({ edition_id: id, side, anchor_edition_id: anchorId });
    this.changed();
    if (!this.paused) void this.flush();
  }
  retry() {
    if (this.alive && !this.running && this.canRetry) {
      this.error = "";
      this.paused = false;
      this.changed();
      void this.flush();
    }
  }
  /** A Replace the import dialog saved: `input` at the Deck List `before` it (its revision's lines), answered `after`.
   * Shows the new Deck List and offers its Undo on the toast like any Deck List change: the inverse batch at the
   * revision the Replace answered, which restores `before` exactly. The Replace supersedes changes still waiting for
   * Retry, as leaving Pokémon's deck builder for its Replace list… drops them: the collector confirmed the new list. */
  replaced(
    input: DeckChange,
    before: readonly Listed[],
    after: DeckListState,
    name: string
  ) {
    if (!this.alive) return;
    this.totals.clear();
    this.moves = [];
    this.isolate.clear();
    this.attempt = undefined;
    this.paused = this.needsReload = this.refused = false;
    this.error = "";
    this.installAnswer(after);
    const undo = undoFor(input, before, after, this.detail.lines);
    const message = `Replaced ${name}'s Deck List.`;
    this.say(
      message,
      undo && { ...undo, message, undone: "Deck List restored." }
    );
    this.changed();
  }
  undo() {
    const undo = this.feedback?.undo;
    if (!this.alive || !undo || this.busy || this.paused) return;
    this.undoing = true;
    void this.sendAlone(undo.input.changes, () => this.sendUndo(undo));
  }
  /** Whether a switch can be sent: nothing else is waiting or on its way. */
  get canSwitch() {
    return this.alive && !this.held && !this.busy && !this.paused;
  }
  /** Switches a line to a version the collector owns as one batch of its own, all or none, at the revision the offer was
   * read at. The queued totals never carry it: their recovery from a refusal can save part of a batch. */
  switchVersion(offer: VersionSwitch) {
    if (!this.canSwitch) return;
    this.error = "";
    this.refused = false;
    this.feedback = null;
    void this.sendAlone(offer.changes, () => this.sendSwitch(offer));
  }
  private async sendSwitch({ message, ...change }: VersionSwitch) {
    const before = this.detail;
    let outcome = "This Deck changed, so nothing was switched.";
    let next = "The Deck is up to date now.";
    // An offer read at another Deck List than the one shown is refused here: its Undo couldn't restore this one.
    if (change.listRevision === before.listRevision)
      try {
        const input = { deckId: before.location.id, ...change };
        const result = await this.writer.changeDeckList(input, {
          signal: this.controller.signal,
          idempotencyKey: crypto.randomUUID(),
        });
        if (!this.alive) return;
        this.installAnswer(result);
        const undo = undoFor(input, listedOf(before), result, before.lines);
        this.say(message, undo && { ...undo, message }, false, { focus: true });
        return;
      } catch (e) {
        if (!this.alive) return;
        if (deleted(e)) return this.deckDeleted();
        if (!(e instanceof DeckError)) {
          outcome = "Your switch may not have been saved.";
          next = "The Deck is up to date now: check it and try again.";
        } else if (e.code === "EDITION_UNAVAILABLE")
          outcome =
            "That version can't be added any more, so nothing was switched.";
      }
    if (!(await this.reread()))
      next = "Reload the page to see the Deck as it is now.";
    if (this.alive) this.say(`${outcome} ${next}`, null, true);
  }
  /** Sends one batch by itself. Steps made meanwhile wait for it, then go on from the Deck List as it reads after it. */
  private async sendAlone(
    changes: DeckChange["changes"],
    send: () => Promise<void>
  ) {
    this.running = true;
    this.stepBase = {
      before: this.detail,
      target: targets(changes),
    };
    this.changed();
    try {
      await send();
    } finally {
      if (this.phase !== "disposed") {
        this.running = this.undoing = false;
        this.rebaseSteps();
        this.changed();
        if (!this.paused) void this.flush();
      }
    }
  }
  /** Shows the Deck as it reads now. False when it couldn't be read; a Deck that is gone ends the edits. */
  private async reread(): Promise<boolean> {
    try {
      const fresh = await this.writerRead();
      if (!this.alive) return false;
      if (fresh) this.installDetail(fresh);
      else this.deckDeleted();
      return !!fresh;
    } catch (e) {
      if (this.alive && deleted(e)) this.deckDeleted();
      this.unsure = true;
      return false;
    }
  }
  private async sendUndo(undo: DeckListUndo) {
    try {
      const result = await this.writer.changeDeckList(undo.input, {
        signal: this.controller.signal,
        idempotencyKey: undo.idempotencyKey,
      });
      if (!this.alive) return;
      this.installAnswer(result);
      this.say(undo.undone ?? `Undone: ${undo.message}`, null);
    } catch (e) {
      if (!this.alive) return;
      if (deleted(e)) return this.deckDeleted();
      if (!(e instanceof DeckError)) {
        this.unsure = true;
        return this.say(
          "Undo may not have finished. Try again to check safely.",
          undo
        );
      }
      const stale = e.code === "STALE_DECK_LIST";
      this.say(
        stale
          ? "Can't undo: this deck changed."
          : "That Undo is no longer available.",
        null,
        true
      );
      if (stale) await this.reread();
    }
  }
  /** Moves steps made during an Undo, a switch or a refused batch from the totals it was to set onto the Deck List as it
   * now reads. */
  private rebaseSteps() {
    const base = this.stepBase;
    this.stepBase = null;
    if (!base) return;
    for (const [id, total] of this.totals) {
      const built = base.target.get(id) ?? this.listed(id, base.before);
      const next = atLeastZero(this.listed(id) + total - built);
      if (next === this.listed(id)) this.totals.delete(id);
      else this.totals.set(id, next);
    }
  }
  dispose() {
    this.phase = "disposed";
    this.controller.abort();
  }
  private async flush() {
    if (this.running || !this.alive || this.held || !this.queued) return;
    this.running = true;
    let baseline = this.detail;
    try {
      if (this.needsReload) {
        const fresh = await this.writerRead();
        if (!this.alive) return;
        if (!fresh) throw new DeckError("DECK_NOT_FOUND");
        const dropped = this.reconcile(fresh, true);
        this.needsReload = false;
        if (dropped || !this.queued) return;
      }
      baseline = this.detail;
      this.attempt ??= this.nextAttempt();
      if (!this.attempt) return;
      const sent = this.attempt;
      const result = await this.writer.changeDeckList(sent.input, {
        signal: this.controller.signal,
        idempotencyKey: sent.key,
      });
      if (!this.alive) return;
      this.installAnswer(result);
      const undo = undoFor(
        sent.input,
        listedOf(sent.before),
        result,
        sent.before.lines
      );
      this.feedback = null;
      if (undo)
        this.say(undo.message, undo, false, {
          quiet: !sent.input.changes.length,
        });
      for (const c of sent.input.changes) {
        if (this.totals.get(c.editionId) === BigInt(c.quantity))
          this.totals.delete(c.editionId);
        this.isolate.delete(c.editionId);
      }
      this.moves.splice(0, sent.consumed);
      this.attempt = undefined;
      if (this.refused && !this.totals.size)
        this.error =
          "That card can't be added any more. Your other changes were saved.";
    } catch (e) {
      if (!this.alive) return;
      this.feedback = null;
      if (deleted(e)) this.deckDeleted();
      else if (e instanceof DeckError && e.code === "STALE_DECK_LIST") {
        try {
          const fresh = await this.writerRead();
          if (!this.alive) return;
          if (!fresh) throw new DeckError("DECK_NOT_FOUND");
          const unchanged = [...this.totals.keys()].every(
            (id) => this.listed(id, baseline) === this.listed(id, fresh)
          );
          this.installDetail(fresh);
          if (!unchanged) {
            this.totals.clear();
            this.moves = [];
            this.isolate.clear();
          }
          this.attempt = undefined;
          this.paused = unchanged;
          this.error = unchanged
            ? "This Deck changed, so your last change wasn't saved. It's up to date now: try again."
            : "This Deck changed, so your last change wasn't saved. Review the refreshed Deck List.";
        } catch (reread) {
          if (this.alive && deleted(reread)) this.deckDeleted();
          else if (this.alive) {
            this.paused = true;
            this.error =
              "Your last Deck List change may not have been saved. Try again to check safely.";
          }
        }
      } else if (e instanceof DeckError && e.code === "EDITION_UNAVAILABLE") {
        // The batch failed atomically and the refusal names no Edition
        // (api/app/games/pokemon/decks/routes.py:268-278). Every sent
        // nonzero line absent from the baseline could be the cause,
        // whatever the collector has queued for it since.
        const candidates = this.attempt!.input.changes.filter(
          (change) =>
            change.quantity !== ZERO &&
            !baseline.lines.some((line) => line.edition.id === change.editionId)
        ).map((change) => change.editionId);
        if (candidates.length === 1) {
          // Certainly unavailable: any nonzero re-add would be refused again.
          this.totals.delete(candidates[0]);
          this.isolate.delete(candidates[0]);
        } else
          for (const id of candidates) {
            if (!this.totals.get(id)) {
              this.totals.delete(id);
              this.isolate.delete(id);
            } else this.isolate.add(id);
          }
        this.attempt = undefined;
        this.refused = true;
        this.needsReload = true;
        this.error = this.totals.size
          ? "That card can't be added any more. Your other changes are still being saved."
          : "That card can't be added any more. Review the Deck List.";
        // Said before the reread: a step made during it clears the error, seen or not.
        this.changed();
        try {
          const fresh = await this.writerRead();
          if (!this.alive) return;
          if (!fresh) throw new DeckError("DECK_NOT_FOUND");
          this.reconcile(fresh, true);
          this.needsReload = false;
        } catch (reread) {
          if (this.alive && deleted(reread)) this.deckDeleted();
          else if (this.alive && this.totals.size) {
            this.paused = true;
            this.error =
              "That card can't be added any more. Your other changes haven't been saved. Try again to reload and save them.";
          }
        }
      } else if (e instanceof DeckError) {
        // Refused for good, such as a count past the server's limit: the batch saved nothing and never will. What it
        // asked for is dropped, and steps made while it was on its way go on from the saved Deck List.
        const { input, before, consumed } = this.attempt!;
        this.stepBase = { before, target: targets(input.changes) };
        this.rebaseSteps();
        for (const c of input.changes) this.isolate.delete(c.editionId);
        this.moves.splice(0, consumed);
        this.attempt = undefined;
        this.refused = false;
        this.error = "The Deck List couldn't be changed. Please try again.";
      } else {
        this.paused = true;
        this.error =
          "Your last Deck List change may not have been saved. Try again to check safely.";
      }
    } finally {
      if (this.phase !== "disposed") {
        this.running = false;
        this.changed();
        if (!this.paused) void this.flush();
      }
    }
  }
  /** The next batch on the Deck List as it reads: the queued totals (one at a time while some are isolated after a
   * refusal, with no moves then), then the queued moves it can take that move a line. Undefined, with the moves
   * dropped, when the moves were all that was queued and none would move a line. */
  private nextAttempt(): DeckEdits["attempt"] {
    const all = [...this.totals];
    const normal = all.filter(([id]) => !this.isolate.has(id));
    const isolated = !normal.length && all.length > 0;
    const changes = (normal.length ? normal : all.slice(0, 1)).map(
      ([editionId, total]) => ({ editionId, quantity: quantity(total) })
    );
    const { moves, taken: consumed } = isolated
      ? { moves: [], taken: 0 }
      : batchMoves(
          this.detail.lines.map((l) => l.edition.id),
          listedChanges(changes),
          this.moves
        );
    if (!changes.length && !moves.length) {
      this.moves.splice(0, consumed);
      return undefined;
    }
    return {
      input: {
        deckId: this.detail.location.id,
        listRevision: this.detail.listRevision,
        changes,
        ...(moves.length ? { moves } : {}),
      },
      key: crypto.randomUUID(),
      before: this.detail,
      consumed,
    };
  }
  // Reader is attached explicitly; no generated client or network access.
  reload?: (signal: AbortSignal) => Promise<DeckDetail | null>;
  private async writerRead(): Promise<DeckDetail | null> {
    if (!this.reload) throw new Error("No reader");
    return this.withCover(this.reload(this.controller.signal));
  }
  /** A Deck read just begun, with the cover saved while it was on its way, which it may have missed. */
  async withCover(
    read: Promise<DeckDetail | null>
  ): Promise<DeckDetail | null> {
    const saves = this.coverSaves;
    const fresh = await read;
    if (!fresh || saves === this.coverSaves) return fresh;
    return { ...fresh, coverId: listedCover(this.detail.coverId, fresh.lines) };
  }
}
