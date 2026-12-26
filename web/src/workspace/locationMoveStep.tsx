import { useRef, useState } from "react";
import { attemptFor, type Attempt } from "../commands/attempt";
import { Button } from "../ui/Button";
import { branchOf, isStockedLeaf, type StockedNode } from "./locationTree";
import {
  copiesLabel,
  locationErrorMessage,
  plural,
  STALE_CODES,
  STALE_MESSAGE,
  type ManageModel,
  type ParentTarget,
} from "./manageLocationsModel";
import { StockedMoveWarning } from "./StockedParent";

/** The Move step of one Location and the run that sends a change, shared by both games' Manage Locations and by
 * Pokémon's Location settings. */

export type Notice = { tone: "status" | "alert"; text: string };

export type LocationAction =
  "rename" | "move" | "delete" | "hide" | "for_trade";

export type RunLocationChange = (
  action: LocationAction,
  request: () => Promise<unknown>,
  message: string,
  context?: { name?: string; where?: string }
) => Promise<void>;

/** Where a Location goes. */
export type LocationMove = {
  parentId: ParentTarget;
  /** Null for Top Level. */
  parentVersion: number | null;
  /** Set when the new parent holds cards. */
  conversion?: "create_unsorted_child";
};

export type SendLocationMove<N extends StockedNode> = (
  node: N,
  move: LocationMove,
  idempotencyKey: string
) => Promise<unknown>;

/** "top" stands for Top level wherever a target needs a string key. */
export const targetKey = (target: ParentTarget) => target ?? "top";

export const LIST = "m-0 flex list-none flex-col gap-1 p-0";
export const STEP = "m-0 flex flex-col gap-3";
export const STEP_ACTIONS = "flex flex-wrap gap-2";
/** Each step button fills its own line on a phone. */
export const STEP_BUTTON = "phone:flex-[1_1_100%]";
const TARGET =
  "box-border m-0 flex min-h-control w-full cursor-pointer items-center rounded-control border border-solid border-border bg-surface px-3 text-left font-sans text-control text-text hover:border-control-outline hover:bg-surface-raised phone:min-h-tap";

/** Sends one change and tells the caller how it ended. The tree is read again before `settled` runs, so
 * the caller always sees the new tree; a stale answer reads it again too and shows the stale message. */
export function useLocationRun<N extends StockedNode>(options: {
  /** Resolves once the tree is read again. */
  reload: () => Promise<unknown>;
  settled: (outcome: "done" | "stale", action: LocationAction) => void;
  sendMove: SendLocationMove<N>;
  /** The refusal's code, or "" when the change may still have been made. */
  errorCode: (cause: unknown) => string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState<Notice | null>(null);
  // Outlives the Move step, so choosing the same place again after Cancel is still a retry.
  const unanswered = useRef<Attempt<
    LocationMove & { id: string; version: number }
  > | null>(null);
  const run: RunLocationChange = async (
    action,
    request,
    message,
    context = {}
  ) => {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await request();
      await options.reload();
      setError("");
      setNotice({ tone: "status", text: message });
      setBusy(false);
      options.settled("done", action);
    } catch (cause) {
      const code = options.errorCode(cause);
      if (STALE_CODES.has(code)) {
        await options.reload();
        setError("");
        setNotice({ tone: "alert", text: STALE_MESSAGE });
        setBusy(false);
        options.settled("stale", action);
      } else setError(locationErrorMessage(code, { action, ...context }));
    } finally {
      setBusy(false);
    }
  };
  const move = (node: N, to: LocationMove, where: string) =>
    run(
      "move",
      async () => {
        const attempt = attemptFor(unanswered.current, {
          id: node.id,
          version: node.version,
          ...to,
        });
        unanswered.current = attempt;
        try {
          await options.sendMove(node, to, attempt.key);
        } catch (cause) {
          if (options.errorCode(cause)) unanswered.current = null;
          throw cause;
        }
        unanswered.current = null;
      },
      `Moved ${node.name} to ${where}.`,
      { name: node.name, where }
    );
  return { busy, error, setError, notice, setNotice, run, move };
}

export function MoveStep<N extends StockedNode>({
  node,
  model,
  busy,
  move,
  setError,
  onCancel,
  target,
  onTarget,
}: {
  node: N;
  model: ManageModel<N>;
  busy: boolean;
  /** `useLocationRun`'s. */
  move: (node: N, to: LocationMove, where: string) => Promise<void>;
  setError: (text: string) => void;
  onCancel: () => void;
  target: ParentTarget | undefined;
  onTarget: (target: ParentTarget | undefined) => void;
}) {
  const path = model.index.path(node.id);
  const nested = branchOf(model.index, node.id).size - 1;
  const parent = target ? model.get(target) : undefined;
  const where = target ? model.index.path(target) : "Top Level";
  const confirm = () => {
    if (target === undefined) return;
    const stocked = parent ? isStockedLeaf(parent) : false;
    void move(
      node,
      {
        parentId: target,
        parentVersion: parent?.version ?? null,
        ...(stocked ? { conversion: "create_unsorted_child" } : {}),
      },
      where
    );
  };
  const parents = model.validParents(node.id);
  return (
    <section className={STEP} aria-label={`Move ${path}`}>
      <p className="m-0">
        Move <strong className="wrap-anywhere">{path}</strong>
        {nested > 0 &&
          ` and its ${plural(nested, "nested location", "nested locations")}`}
      </p>
      {target === undefined ? (
        <>
          {parents.length ? (
            <ul className={LIST} aria-label="New parent">
              {parents.map((option, position) => (
                <li key={targetKey(option)}>
                  <button
                    type="button"
                    className={TARGET}
                    autoFocus={position === 0}
                    onClick={() => {
                      setError("");
                      onTarget(option);
                    }}
                  >
                    {option ? model.index.path(option) : "Top Level"}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="m-0">There is nowhere else this location can go.</p>
          )}
          <div className={STEP_ACTIONS}>
            <Button className={STEP_BUTTON} onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </>
      ) : (
        <div className="flex flex-col gap-3">
          <p className="m-0">
            New path:{" "}
            <strong className="wrap-anywhere">
              {model.newPath(node.id, target)}
            </strong>
          </p>
          {parent && isStockedLeaf(parent) && (
            <StockedMoveWarning
              parentName={parent.name}
              copies={copiesLabel(parent.copy_count)}
            />
          )}
          <div className={STEP_ACTIONS}>
            <Button
              variant="primary"
              className={STEP_BUTTON}
              autoFocus
              disabled={busy}
              onClick={confirm}
            >
              Move Here
            </Button>
            <Button
              className={STEP_BUTTON}
              disabled={busy}
              onClick={() => {
                setError("");
                onTarget(undefined);
              }}
            >
              Choose Another
            </Button>
            <Button className={STEP_BUTTON} disabled={busy} onClick={onCancel}>
              Cancel
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
