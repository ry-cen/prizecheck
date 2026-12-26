import {
  changedLocationFacts,
  isStocked,
  locationFacts,
  locationParents,
  reviewedLocationParent,
  validLocationDestination,
  LOCATION_REFRESHING_MESSAGE,
  LOCATION_RELOAD_FAILED_MESSAGE,
  LOCATION_REVIEW_MESSAGE,
  type LocationFactChange,
  type LocationStep,
} from "./locationDestinations";
import { useEffect, useRef, useState, type RefObject } from "react";
import { Button } from "../../ui/Button";
import { Dialog } from "../../ui/Dialog";
import { Select } from "../../ui/Select";
import { SettingRow } from "../../ui/SettingRow";
import { TextField } from "../../ui/TextField";
import { LocationActionsMenu } from "../../workspace/LocationActionsMenu";
import { indexLocations } from "../../workspace/locationTree";
import {
  CHOOSE_CONVERSION,
  collidesWithUnsorted,
  ConversionChoice,
  StockedMoveWarning,
  UNSORTED_COLLISION,
  UNSORTED_IN_USE,
  type LocationConversion,
} from "../../workspace/StockedParent";
import {
  CollectionError,
  plural,
  type CollectionReader,
  type CollectionWriter,
  type LocationNode,
  type LocationResult,
  type WriteResult,
} from "./collection";
import { ZERO } from "./quantity";

export function locationError(
  error: unknown,
  name: string,
  step: LocationStep,
  where = "That parent"
): string {
  const create = step === "create";
  const code = error instanceof CollectionError ? error.code : "";
  const messages: Record<string, string> = {
    INVALID_LOCATION_NAME: create
      ? "Enter a name of 1 to 120 characters."
      : "Enter a name of 1 to 120 characters, without control characters.",
    LOCATION_NAME_CONFLICT: create
      ? "A Location with that name already exists under this parent."
      : step === "move"
        ? `${where} already has a Location named ${name}.`
        : "A sibling already has that name.",
    LOCATION_DEPTH_LIMIT: "Locations can be nested at most 12 levels deep.",
    STOCKED_LOCATION_REQUIRES_CONVERSION: CHOOSE_CONVERSION,
    INVALID_LOCATION_CONVERSION:
      "This Location just changed. Review the updated Locations and try again.",
    LOCATION_NOT_EMPTY:
      step === "delete"
        ? "Only an empty Location with no children can be deleted."
        : UNSORTED_IN_USE,
    LOCATION_NAME_CONFIRMATION_MISMATCH: `Type ${name} exactly to confirm.`,
    STALE_LOCATION:
      "This Location just changed. Review the updated Locations and try again.",
    LOCATION_NOT_FOUND: create
      ? "That parent Location no longer exists. Choose another parent."
      : "That Location no longer exists. Choose another Location.",
    LOCATION_CYCLE: "Choose a Location outside this Location and its children.",
    DECK_CANNOT_HAVE_CHILDREN: "A Deck cannot contain Locations.",
    IDEMPOTENCY_KEY_REUSED:
      "This change couldn't be confirmed. Use Reload and Retry to check the list, then try again.",
  };
  return messages[code] ?? "Unable to save this change. Please retry.";
}
export const staleLocationCodes = new Set([
  "STALE_LOCATION",
  "STOCKED_LOCATION_REQUIRES_CONVERSION",
  "INVALID_LOCATION_CONVERSION",
  "LOCATION_CYCLE",
  "LOCATION_NOT_FOUND",
]);
const SORT_NOTE_ID = "riftbound-location-sort-note";
export type LocationAction = {
  mode: "create" | "settings";
  id?: string;
  parentId?: string | null;
  viewKey: string;
};
export function LocationWriteDialog({
  action,
  nodes: initialNodes,
  reader,
  writer,
  returnFocus,
  onClose,
  onConfirmed,
  onSort,
}: {
  action: LocationAction;
  nodes: LocationNode[];
  reader: CollectionReader;
  writer: CollectionWriter;
  returnFocus: RefObject<HTMLElement | null>;
  onClose: () => void;
  onConfirmed: (
    result: WriteResult & Partial<LocationResult>,
    message: string
  ) => void;
  /** Sort This Location: closes the settings and opens the sort. Without it the entry has no sort. */
  onSort?: (id: string) => void;
}) {
  const [nodes, setNodes] = useState(initialNodes);
  const [id, setId] = useState(action.id);
  const [step, setStep] = useState<"list" | "rename" | "move" | "delete">(
    "list"
  );
  const node = nodes.find((n) => n.id === id);
  const [name, setName] = useState(node?.name ?? "");
  const [parentId, setParent] = useState(action.parentId ?? "");
  const [conversion, setConversion] = useState<LocationConversion | null>(null);
  const [confirmName, setConfirmName] = useState("");
  const [error, setError] = useState<unknown>();
  // What the alert says about the latest read of the Locations, and nothing about any change. Editing clears it; it
  // does not decide whether a read is due. "refreshing" is a read in flight, "needed" one that worked and is waiting
  // to be reviewed, "failed" one that did not.
  const [reload, setReload] = useState<"" | "refreshing" | "needed" | "failed">(
    ""
  );
  // Set by any tree-change refusal, failed read or reused key, and only the write that succeeds ends it. Until
  // then every new command is preceded by a fresh read; edits, other choices and later errors never clear it.
  const mustRead = useRef(false);
  const [readDue, setReadDue] = useState(false);
  const requireRead = () => {
    mustRead.current = true;
    setReadDue(true);
  };
  // What changed in the Locations since the collector last saw them; shown in the alert until they edit or confirm.
  const [changes, setChanges] = useState<LocationFactChange[]>([]);
  const alertRef = useRef<HTMLElement | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const nameRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const lock = useRef(false);
  // The one command whose outcome is unknown: its exact input and key are what a retry sends.
  const attempt = useRef<{
    key: string;
    message: string;
    send: (signal: AbortSignal, key: string) => Promise<WriteResult>;
  } | null>(null);
  const lifetime = useRef<{
    alive: boolean;
    controller: AbortController;
  } | null>(null);
  useEffect(() => {
    const run = { alive: true, controller: new AbortController() };
    lifetime.current = run;
    return () => {
      run.alive = false;
      run.controller.abort();
    };
  }, [reader, writer]);
  const index = indexLocations(nodes);
  const create = action.mode === "create";
  const gone = !create && !node;
  // The alert takes focus once for each set of changes it newly names, never again as a read starts or ends.
  const focusedChanges = useRef<LocationFactChange[]>([]);
  useEffect(() => {
    // A pause names what changed, and moves focus there so a repeated Enter cannot confirm it unseen.
    const fresh = changes.length > 0 && changes !== focusedChanges.current;
    if (changes.length) focusedChanges.current = changes;
    if (
      fresh ||
      (gone && error !== undefined) ||
      (gone && reload !== "" && reload !== "refreshing")
    )
      alertRef.current?.focus();
  }, [changes, gone, reload, error]);
  // A command or read that ends without sending leaves its alert up; if focus fell out of the dialog meanwhile
  // (a disabled button or a removed alert drops it to the page), it goes to the alert rather than staying lost.
  const [settled, setSettled] = useState(0);
  useEffect(() => {
    if (!settled) return;
    const alert = alertRef.current;
    const active = document.activeElement;
    const box = alert?.closest("dialog, [role='dialog']");
    if (alert && box && (!active || !box.contains(active) || active === box))
      alert.focus();
  }, [settled]);
  // A step chosen from the ⋯ menu takes its trigger away, so its first field takes focus.
  useEffect(() => {
    if (step === "list") return;
    formRef.current
      ?.querySelector<HTMLElement>(
        "input:not(:disabled), select:not(:disabled)"
      )
      ?.focus();
  }, [step]);
  const deck = node?.kind === "deck";
  const parent = nodes.find((n) => n.id === parentId);
  const stocked = isStocked(parent) ? parent : undefined;
  const empty =
    node &&
    node.copyCount === ZERO &&
    !nodes.some((n) => n.parent_id === node.id);
  const parents = locationParents(nodes, id, create);
  const stale = reload !== "";
  const formStep = create ? "create" : step === "list" ? undefined : step;
  // Every fact that can pause a retry is on screen, so the collector has seen what a change is measured against.
  const facts = formStep ? locationFacts(formStep, nodes, id, parentId) : [];
  function validInput(currentNodes: LocationNode[]) {
    const current = currentNodes.find((n) => n.id === id);
    if (!create && !current) return false;
    if (create || step === "move")
      return validLocationDestination(
        currentNodes,
        id,
        create,
        parentId,
        conversion
      );
    if (step === "rename") return name.trim() !== current?.name;
    return (
      step === "delete" &&
      confirmName.trim() === current?.name &&
      current?.copyCount === ZERO &&
      !currentNodes.some((n) => n.parent_id === id)
    );
  }
  /** Show the refreshed tree and what changed in it; true only when nothing shown changed and the input still stands. */
  function reviewTree(updated: LocationNode[]) {
    const next =
      create || step === "move"
        ? reviewedLocationParent(updated, id, create, parentId)
        : parentId;
    const diff = formStep
      ? changedLocationFacts(facts, locationFacts(formStep, updated, id, next))
      : [];
    setNodes(updated);
    setParent(next);
    setChanges(diff);
    return next === parentId && !diff.length && validInput(updated);
  }

  function begin(next: typeof step) {
    // A sent command whose outcome is unknown stays the only thing that can be retried.
    if (attempt.current || lock.current) return;
    setError(undefined);
    setReload("");
    setChanges([]);
    setStep(next);
    setName(node?.name ?? "");
    setParent(next === "move" ? "__choose__" : "");
    setConfirmName("");
  }
  async function submit() {
    const run = lifetime.current;
    if (!run?.alive || lock.current) return;
    // A command with an unknown outcome is retried as it was, before any other check or read.
    if (!attempt.current && !validInput(nodes)) return;
    if (
      !attempt.current &&
      create &&
      stocked &&
      collidesWithUnsorted(name, conversion)
    ) {
      setError(new CollectionError("LOCATION_NAME_CONFLICT"));
      setChanges([]);
      setReload("");
      nameRef.current?.focus();
      return;
    }
    lock.current = true;
    setBusy(true);
    let unsent = false;
    try {
      if (!attempt.current) {
        let currentNodes = nodes;
        if (mustRead.current) {
          setError(undefined);
          setReload("refreshing");
          try {
            currentNodes = (await reader.locations(run.controller.signal))
              .nodes;
          } catch {
            if (run.alive) setReload("failed");
            unsent = true;
            return;
          }
          if (!run.alive) return;
          // The refreshed Locations are shown first; the next explicit submit is measured against what is then on screen.
          if (!reviewTree(currentNodes)) {
            setReload("needed");
            unsent = true;
            return;
          }
          // No read message stays up while the write is in flight.
          setReload("");
        }
        const current = currentNodes.find((n) => n.id === id);
        const destination = currentNodes.find((n) => n.id === parentId);
        const key = crypto.randomUUID();
        if (create) {
          const input = {
            name,
            parentId: parentId || null,
            ...(parentId ? { parentVersion: destination?.version } : {}),
            ...(isStocked(destination) && conversion ? { conversion } : {}),
          };
          attempt.current = {
            key,
            message: `Created ${name.trim()}.`,
            send: (signal, idempotencyKey) =>
              writer.createLocation(input, { signal, idempotencyKey }),
          };
        } else {
          if (!current) throw new CollectionError("LOCATION_NOT_FOUND");
          if (step === "delete") {
            const input = {
              id: current.id,
              version: current.version,
              confirmName,
            };
            attempt.current = {
              key,
              message: `Deleted ${current.name}.`,
              send: (signal, idempotencyKey) =>
                writer.deleteLocation(input, { signal, idempotencyKey }),
            };
          } else {
            const input = {
              id: current.id,
              version: current.version,
              ...(step === "rename"
                ? { name }
                : {
                    parentId: parentId || null,
                    ...(parentId
                      ? { parentVersion: destination?.version }
                      : {}),
                    ...(isStocked(destination)
                      ? { conversion: "create_unsorted_child" as const }
                      : {}),
                  }),
            };
            attempt.current = {
              key,
              message:
                step === "rename"
                  ? `Renamed ${current.name} to ${name.trim()}.`
                  : `Moved ${current.name}.`,
              send: (signal, idempotencyKey) =>
                writer.editLocation(input, { signal, idempotencyKey }),
            };
          }
        }
      }
      const sent = attempt.current;
      const result = await sent.send(run.controller.signal, sent.key);
      if (!run.alive) return;
      onConfirmed(result, sent.message);
      onClose();
    } catch (cause) {
      unsent = true;
      if (run.alive) {
        const code = cause instanceof CollectionError ? cause.code : "";
        if (staleLocationCodes.has(code)) {
          // Refused for good: drop the command and owe a read before anything is sent, even if the read below fails.
          attempt.current = null;
          requireRead();
          setReload("refreshing");
          try {
            const updated = (await reader.locations(run.controller.signal))
              .nodes;
            if (!run.alive) return;
            reviewTree(updated);
            setReload("needed");
          } catch {
            if (!run.alive) return;
            setReload("failed");
          }
        } else {
          setReload("");
          setChanges([]);
          // A refusal is final for this command. A reused key is spent too: it is never replayed, and the
          // next command is an explicit choice made after a fresh read.
          if (cause instanceof CollectionError) attempt.current = null;
          if (code === "IDEMPOTENCY_KEY_REUSED") {
            requireRead();
          }
        }
        setError(cause);
      }
    } finally {
      if (run.alive) {
        lock.current = false;
        setBusy(false);
        if (unsent) setSettled((n) => n + 1);
      }
    }
  }
  const frozen = busy || !!attempt.current;
  const unsortedCollision =
    create &&
    stocked &&
    conversion === "create_unsorted_child" &&
    error instanceof CollectionError &&
    error.code === "LOCATION_NAME_CONFLICT";
  const sort = onSort &&
    node?.kind === "storage_leaf" &&
    node.copyCount !== ZERO && (
      <SettingRow
        name="Sort"
        note="Move its cards to several Locations in one step."
        noteId={SORT_NOTE_ID}
      >
        <Button
          aria-haspopup="dialog"
          aria-describedby={SORT_NOTE_ID}
          onClick={() => onSort(node.id)}
        >
          Sort This Location
        </Button>
      </SettingRow>
    );
  return (
    <Dialog
      open
      title={create ? "Create Location" : (node?.name ?? "Manage Locations")}
      onClose={onClose}
      returnFocus={returnFocus}
    >
      {deck ? (
        <p>Manage this Deck from Decks.</p>
      ) : !create && !node ? (
        <div className="flex flex-col gap-2">
          {(stale || error !== undefined) && (
            <p
              role="alert"
              tabIndex={-1}
              ref={(el) => {
                alertRef.current = el;
              }}
            >
              That Location no longer exists.
            </p>
          )}
          {nodes
            .filter((n) => n.kind !== "deck")
            .map((n) => (
              <Button
                key={n.id}
                onClick={() => {
                  if (attempt.current || lock.current) return;
                  setId(n.id);
                  setName(n.name);
                  setStep("list");
                  setError(undefined);
                  setReload("");
                  setChanges([]);
                }}
              >
                {index.path(n.id)}
              </Button>
            ))}
        </div>
      ) : !create && node && step === "list" ? (
        // The phone sheet is as tall as its content and clips the ⋯ menu, so it keeps room for it.
        <div className="flex flex-col gap-3 phone:min-h-52">
          <div className="flex items-start justify-between gap-2">
            <p className="m-0 text-meta text-text-muted tabular-nums">
              {plural(node.copyCount, "copy", "copies")}
            </p>
            <LocationActionsMenu
              path={index.path(node.id)}
              onRename={() => begin("rename")}
              onMove={() => begin("move")}
              onDelete={() => begin("delete")}
              deleteReason={
                empty
                  ? undefined
                  : "Only an empty Location with no children can be deleted."
              }
            />
          </div>
          {sort}
        </div>
      ) : (
        <form
          ref={formRef}
          className="flex flex-col gap-4"
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
        >
          {facts.length > 0 && (
            <dl className="m-0 grid grid-cols-[max-content_1fr] gap-x-3 gap-y-1 text-meta">
              {facts.map((f) => (
                <div key={f.key} className="contents">
                  <dt className="text-text-muted">{f.label}</dt>
                  <dd className="m-0">{f.value}</dd>
                </div>
              ))}
            </dl>
          )}
          {(create || step === "rename") && (
            <TextField
              label={create ? "Name" : "New Name"}
              data-autofocus
              ref={nameRef}
              value={name}
              disabled={frozen}
              onChange={(e) => {
                setName(e.target.value);
                setError(undefined);
                setChanges([]);
                setReload((r) => (r === "needed" ? "" : r));
              }}
            />
          )}
          {(create || step === "move") && (
            <Select
              label="Parent"
              value={parentId}
              disabled={frozen}
              onChange={(e) => {
                setParent(e.target.value);
                setConversion(null);
                setError(undefined);
                setChanges([]);
                setReload((r) => (r === "needed" ? "" : r));
              }}
            >
              <option value="__choose__" disabled>
                Choose a Parent
              </option>
              {(create || node?.parent_id !== null) && (
                <option value="">Top Level</option>
              )}
              {parents.map((n) => (
                <option key={n.id} value={n.id}>
                  {index.path(n.id)}
                </option>
              ))}
            </Select>
          )}
          {create && stocked && (
            <ConversionChoice
              parentName={stocked.name}
              newName={name}
              value={conversion}
              disabled={frozen}
              onChange={(next) => {
                setConversion(next);
                setError(undefined);
                setChanges([]);
                setReload((r) => (r === "needed" ? "" : r));
              }}
            />
          )}
          {!create && step === "move" && stocked && (
            <StockedMoveWarning
              parentName={stocked.name}
              copies={plural(stocked.copyCount, "copy", "copies")}
            />
          )}
          {step === "delete" && (
            <>
              <p>
                {empty
                  ? `Type ${node?.name} exactly to confirm.`
                  : "Only an empty Location with no children can be deleted."}
              </p>
              <TextField
                label="Location Name"
                value={confirmName}
                disabled={frozen || !empty}
                onChange={(e) => {
                  setConfirmName(e.target.value);
                  setChanges([]);
                }}
              />
            </>
          )}
          {(stale || error !== undefined) && (
            <div
              role="alert"
              tabIndex={-1}
              ref={(el) => {
                alertRef.current = el;
              }}
              className="flex flex-col gap-1"
            >
              <p className="m-0">
                {stale
                  ? reload === "refreshing"
                    ? LOCATION_REFRESHING_MESSAGE
                    : reload === "failed"
                      ? LOCATION_RELOAD_FAILED_MESSAGE
                      : LOCATION_REVIEW_MESSAGE
                  : unsortedCollision
                    ? UNSORTED_COLLISION
                    : locationError(
                        error,
                        node?.name ?? name,
                        formStep!,
                        parent ? index.path(parent.id) : "Top Level"
                      )}
              </p>
              {stale && changes.length > 0 && (
                <ul className="m-0 pl-4">
                  {changes.map((c) => (
                    <li key={c.key}>
                      {c.note ?? `${c.label}: ${c.after} (was ${c.before})`}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
          <div className="flex flex-wrap justify-end gap-2">
            <Button onClick={onClose}>Cancel</Button>
            {readDue && !attempt.current ? (
              <Button type="submit" disabled={busy || !validInput(nodes)}>
                Reload and Retry
              </Button>
            ) : (
              <Button
                type="submit"
                variant={step === "delete" ? "danger" : "primary"}
                disabled={busy || (!attempt.current && !validInput(nodes))}
              >
                {busy
                  ? "Saving…"
                  : create
                    ? "Create Location"
                    : step === "rename"
                      ? "Save Name"
                      : step === "move"
                        ? "Move Location"
                        : "Delete Location"}
              </Button>
            )}
          </div>
        </form>
      )}
    </Dialog>
  );
}
