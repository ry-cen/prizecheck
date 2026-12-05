import { useCallback, useEffect, useRef, useState } from "react";
import type { RefObject } from "react";
import { keyFor } from "../../commands/attempt";
import {
  useUndoExpiry,
  useUndoNotice,
  type UndoNotice,
} from "../../inventoryUndoLifecycle";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Select } from "../../ui/Select";
import { Stepper } from "../../ui/Stepper";
import { indexLocations } from "../../workspace/locationTree";
import type { Edition } from "./catalog";
import {
  CollectionError,
  plural,
  type CollectionReader,
  type CollectionWriter,
  type SelectedCopies,
  type UndoRecord,
  type WriteResult,
} from "./collection";
import { ONE, ZERO, quantity, subtract, sum } from "./quantity";
import { useRead } from "./read";
import { addLeaves, defaultLeaf } from "./addQueue";

export function writeError(error: unknown): string {
  if (error instanceof CollectionError) {
    if (error.code === "UNDO_INCOMPATIBLE")
      return "Cards changed since then, so this can't be undone.";
    if (
      ["UNDO_EXPIRED", "UNDO_NOT_FOUND", "UNDO_NOT_NEWEST"].includes(error.code)
    )
      return "This Undo is no longer available.";
    if (error.code === "STALE_HOLDING")
      return "These cards changed. Reload and retry.";
    if (error.code === "INSUFFICIENT_QUANTITY")
      return "There aren't enough copies in this Location.";
    if (error.code === "SAME_LOCATION") return "Choose a different Location.";
    if (error.code === "IDEMPOTENCY_KEY_REUSED")
      return "This request couldn't be confirmed. Close and try again.";
  }
  return "Your change couldn't be saved. Try again.";
}
type Notice = UndoNotice<UndoRecord>;
/** The Undo records Undo can no longer reach. */
const GONE = new Set(["UNDO_NOT_FOUND", "UNDO_EXPIRED", "UNDO_NOT_NEWEST"]);
/** Confirmations and their Undo, drawn by the shared Undo lifecycle as Pokémon's Collection draws its own. Undo belongs
 * to the owner/writer, not a Location or page, and keeps one key per record across retries, so a retry after a lost
 * answer applies it once. Late completions change only the notice they started from. */
export function useCollectionFeedback(
  writer: CollectionWriter | undefined,
  refresh: (revision: number) => void
) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [busy, setBusy] = useState(false);
  const live = useRef(notice);
  live.current = notice;
  const busyRef = useRef(false);
  const ids = useRef(0);
  const hostNotice = useRef<number | null>(null);
  const keys = useRef(new Map<string, string>());
  const lifetime = useRef<{ current: boolean; controller: AbortController }>({
    current: false,
    controller: new AbortController(),
  });
  useEffect(() => {
    const run = { current: true, controller: new AbortController() };
    lifetime.current = run;
    return () => {
      run.current = false;
      run.controller.abort();
    };
  }, [writer]);
  const show = (next: Omit<Notice, "id">) =>
    setNotice({ ...next, id: ++ids.current });
  // Runs only while this notice is still the one shown: an answer to an older one changes nothing on screen.
  const operate = async (
    work: (
      current: Notice,
      entry: UndoRecord,
      run: typeof lifetime.current,
      writer: CollectionWriter
    ) => Promise<void>
  ) => {
    const current = live.current;
    const entry = current?.entry;
    if (!writer || !current || !entry || busyRef.current) return;
    const run = lifetime.current;
    busyRef.current = true;
    setBusy(true);
    try {
      await work(current, entry, run, writer);
    } finally {
      busyRef.current = false;
      if (run.current) setBusy(false);
    }
  };
  const still = (current: Notice, run: typeof lifetime.current) =>
    run.current && live.current?.id === current.id;
  const undo = () =>
    operate(async (current, entry, run, writer) => {
      if (current.unavailable) return;
      const key = keyFor(keys.current, entry.id);
      try {
        const confirmed = await writer.undo(entry.id, {
          signal: run.controller.signal,
          idempotencyKey: key,
        });
        keys.current.delete(entry.id);
        if (!run.current) return;
        refresh(confirmed.ownerRevision);
        if (still(current, run))
          show({
            message: "Undone",
            entry: null,
            unavailable: false,
            focus: true,
          });
      } catch (error) {
        const code = error instanceof CollectionError ? error.code : "";
        if (code === "UNDO_INCOMPATIBLE" || GONE.has(code))
          keys.current.delete(entry.id);
        if (!still(current, run)) return;
        if (code === "UNDO_INCOMPATIBLE")
          show({
            message: writeError(error),
            entry,
            unavailable: true,
            focus: true,
          });
        else if (GONE.has(code))
          show({
            message: writeError(error),
            entry: null,
            unavailable: false,
            focus: true,
            sticky: true,
          });
        // Anything else may not have reached the API: the same key makes a retry apply once.
        else show({ ...current, message: writeError(error) });
      }
    });
  const dismiss = () =>
    operate(async (current, entry, run, writer) => {
      try {
        await writer.dismissUndo(entry.id, { signal: run.controller.signal });
      } catch (error) {
        // A record the API no longer has is dismissed already.
        if (!(
          error instanceof CollectionError && error.code === "UNDO_NOT_FOUND"
        )) {
          if (still(current, run))
            show({
              ...current,
              message: "Couldn't dismiss this Undo. Try again.",
            });
          return;
        }
      }
      if (still(current, run)) setNotice(null);
    });
  useUndoExpiry(notice?.entry?.id, notice?.entry?.expiresAt, setNotice);
  useUndoNotice({
    toast: notice,
    busy,
    shown: true,
    hostNotice,
    onSuperseded: (id) =>
      setNotice((current) => (current?.id === id ? null : current)),
    onUndo: () => void undo(),
    onDismiss: () => void dismiss(),
    onClose: () => setNotice(null),
  });
  /** `focus`: the toast takes focus, as after the Catalog's Add N cards, whose bar goes once the queue empties. */
  return (
    result: WriteResult,
    message: string,
    undo?: UndoRecord,
    focus = false
  ) => {
    refresh(result.ownerRevision);
    show({
      message,
      entry: (writer && undo) || null,
      unavailable: false,
      focus,
    });
  };
}

type Props = {
  writer: CollectionWriter;
  reader: CollectionReader;
  onClose: () => void;
  onConfirmed: (
    result: WriteResult,
    message: string,
    undo?: UndoRecord
  ) => void;
  returnFocus: RefObject<HTMLElement | null>;
} & (
  | { mode: "add"; edition: Edition }
  /** The selected copies, as they were when the action began. */
  | { mode: "move" | "remove"; copies: SelectedCopies[] }
);
/** Mounted only for the current view/owner; cleanup invalidates even a writer ignoring AbortSignal. */
export function CollectionWriteDialog(props: Props) {
  const { writer, reader, mode, onClose, onConfirmed, returnFocus } = props;
  const selected = props.mode === "add" ? [] : props.copies;
  const [destination, setDestination] = useState("");
  const [amount, setAmount] = useState(1);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  // The selected copies with the versions the next attempt sends; Reload and retry reads them again.
  const [copies, setCopies] = useState(selected);
  const submitting = useRef(false);
  const attempt = useRef<string | null>(null);
  const lifetime = useRef<{ current: boolean; controller: AbortController }>({
    current: false,
    controller: new AbortController(),
  });
  useEffect(() => {
    const run = { current: true, controller: new AbortController() };
    lifetime.current = run;
    submitting.current = false;
    attempt.current = null;
    setBusy(false);
    setError(undefined);
    setDestination("");
    setAmount(1);
    setCopies(selected);
    return () => {
      run.current = false;
      run.controller.abort();
    };
  }, [writer, reader]);
  const tree = useRead(
    JSON.stringify(["riftbound", "write-locations", reader.owner]),
    useCallback((s) => reader.locations(s), [reader])
  );
  const index = indexLocations(tree.value?.nodes ?? []);
  // A Location every selected copy is already in is no destination for them.
  const sources = new Set(copies.map((c) => c.sourceId));
  const onlySource = sources.size === 1 ? copies[0].sourceId : null;
  const leaves = addLeaves(tree.value?.nodes ?? []).filter(
    (n) => n.id !== onlySource
  );
  const destinationId =
    destination || (mode === "add" ? (defaultLeaf(leaves)?.id ?? "") : "");
  const validDestination = leaves.some((n) => n.id === destinationId);
  const total = sum(copies.map((c) => c.quantity));
  // Copies already in the destination stay where they are.
  const moving = copies.filter((c) => c.sourceId !== destinationId);
  const movingTotal = sum(moving.map((c) => c.quantity));
  const staying = subtract(total, movingTotal);
  const stale =
    error instanceof CollectionError && error.code === "STALE_HOLDING";
  const title =
    mode === "add"
      ? "Add to Collection"
      : mode === "move"
        ? `Move ${plural(total, "copy", "copies")}`
        : `Remove ${plural(total, "copy", "copies")} from your Collection`;
  const confirm =
    mode === "add"
      ? `Add ${plural(amount, "copy", "copies")}`
      : mode === "move"
        ? `Move ${plural(validDestination ? movingTotal : total, "copy", "copies")}`
        : `Remove ${plural(total, "copy", "copies")}`;
  async function submit(reload = false) {
    if (submitting.current || (mode !== "remove" && !validDestination)) return;
    submitting.current = true;
    setBusy(true);
    const run = lifetime.current;
    try {
      let current = copies;
      if (reload && copies.length) {
        const editionIds = [...new Set(copies.map((c) => c.editionId))];
        const holdings = await Promise.all(
          editionIds.map((id) => reader.holdings(id, run.controller.signal))
        );
        if (!run.current) return;
        current = copies.map((c) => {
          const row = holdings[editionIds.indexOf(c.editionId)].find(
            (r) => r.locationId === c.sourceId
          );
          if (!row) throw new CollectionError("STALE_HOLDING");
          return { ...c, expectedVersion: row.version };
        });
        setCopies(current);
        attempt.current = null;
      }
      attempt.current ??= crypto.randomUUID();
      const options = {
        signal: run.controller.signal,
        idempotencyKey: attempt.current,
      };
      const items = (list: SelectedCopies[]) =>
        list.map(({ edition: _edition, ...item }) => item);
      const result =
        props.mode === "add"
          ? await writer.add(
              {
                locationId: destinationId,
                items: [
                  { editionId: props.edition.id, quantity: quantity(amount) },
                ],
              },
              options
            )
          : mode === "move"
            ? await writer.move(
                {
                  items: items(
                    current.filter((c) => c.sourceId !== destinationId)
                  ),
                  destinationId,
                },
                options
              )
            : await writer.remove({ items: items(current) }, options);
      if (!run.current) return;
      onConfirmed(
        result,
        mode === "add"
          ? `Added ${plural(amount, "copy", "copies")} to ${index.path(destinationId)}`
          : mode === "move"
            ? `Moved ${plural(movingTotal, "copy", "copies")} to ${index.path(destinationId)}${staying === ZERO ? "" : `. ${plural(staying, "copy", "copies")} already there stayed.`}`
            : `Removed ${plural(total, "copy", "copies")} from your Collection`,
        result.undo
      );
      onClose();
    } catch (failure) {
      if (run.current) setError(failure);
    } finally {
      if (run.current) {
        submitting.current = false;
        setBusy(false);
      }
    }
  }
  return (
    <Dialog open title={title} onClose={onClose} returnFocus={returnFocus}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
        className="flex flex-col gap-4"
      >
        {props.mode === "add" ? (
          <p className="m-0">{props.edition.name}</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {copies.map((c) => (
              <li key={`${c.sourceId}:${c.editionId}`}>
                <p className="m-0">
                  {c.edition.name}
                  {c.quantity === ONE
                    ? ""
                    : ` · ${plural(c.quantity, "copy", "copies")}`}
                </p>
                <p className="m-0 text-text-muted">
                  From {index.path(c.sourceId)}
                </p>
              </li>
            ))}
          </ul>
        )}
        {mode !== "remove" &&
          (tree.failed ? (
            <div role="alert">
              Locations couldn't be loaded.{" "}
              <Button onClick={tree.retry}>Retry</Button>
            </div>
          ) : !tree.value ? (
            <p role="status">Loading Locations…</p>
          ) : (
            <Select
              label="Location"
              value={destinationId}
              disabled={busy || !!attempt.current}
              onChange={(event) => {
                setDestination(event.target.value);
                setError(undefined);
              }}
            >
              <option value="" disabled>
                Choose a Location
              </option>
              {leaves.map((n) => (
                <option key={n.id} value={n.id}>
                  {index.path(n.id)}
                </option>
              ))}
            </Select>
          ))}
        {mode === "move" && validDestination && (
          <p className="m-0">
            To {index.path(destinationId)}
            {staying === ZERO
              ? ""
              : `. ${plural(staying, "copy", "copies")} already here will stay.`}
          </p>
        )}
        {mode === "add" && (
          <div>
            <Stepper
              label="Quantity"
              min={1}
              max={99}
              value={amount}
              disabled={busy || !!attempt.current}
              onChange={setAmount}
            />
          </div>
        )}
        {error !== undefined && <div role="alert">{writeError(error)}</div>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button onClick={onClose}>Cancel</Button>
          {stale ? (
            <Button disabled={busy} onClick={() => void submit(true)}>
              Reload and retry
            </Button>
          ) : (
            <Button
              type="submit"
              variant={mode === "remove" ? "danger" : "primary"}
              disabled={
                busy ||
                (mode !== "remove" && (!validDestination || !tree.value))
              }
            >
              {busy ? "Saving…" : confirm}
            </Button>
          )}
        </div>
      </form>
    </Dialog>
  );
}
