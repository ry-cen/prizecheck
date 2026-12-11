import { useFlowGuard, useLoanRecovery, useDurableSend } from "./LoanRecovery";
import { PendingLoanNotice, useRecoveryActions } from "./PendingLoanNotice";
import { refusalError, type FlowOutcome } from "./loanIntents";
import { resultText, signInAs } from "./loanText";
import { closeLoanRequest, PendingLoanRequest } from "./PendingLoanRequest";
import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from "react";
import { CardImage } from "../social/FriendCollectionPage";
import {
  getBorrowed,
  type MoveBorrowed,
  SocialError,
  type BorrowedCard,
  type BorrowedCopies,
} from "../../../social_generated";
import { Button } from "../../../ui/Button";
import { Dialog } from "../../../ui/Dialog";
import { Select } from "../../../ui/Select";
import { Stepper } from "../../../ui/Stepper";
import { leavesOf } from "../../../workspace/InventoryDialogs";
import type { LocationIndex } from "../../../workspace/locationTree";
import { outcomeUnknown } from "./loanText";

type Load =
  | { kind: "loading" }
  | { kind: "failed" }
  | { kind: "ready"; view: BorrowedCopies };

const rowKey = (card: BorrowedCard) =>
  `${card.loan_id}:${card.edition_id}:${card.location_id}`;

/** What a refused Move says. A refusal that means the list is out of date reads it again. */
function moveMessage(cause: unknown): string {
  if (cause instanceof SocialError && cause.code === "NOT_ENOUGH_BORROWED")
    return "Those copies aren't there any more. The list is up to date now.";
  if (cause instanceof SocialError && cause.code === "LOCATION_NOT_FOUND")
    return "That Location is gone. Choose another.";
  if (cause instanceof SocialError && cause.code === "TOO_MANY_CHANGES")
    return "Too many changes in a short time. Try again in a few minutes.";
  return "The cards couldn't be moved. Try again.";
}

/** Where focus goes after the Move form opens or closes, so it never falls to the page. */
type FocusNext = { to: "form" } | { to: "row"; key: string } | { to: "alert" };

/**
 * The Collection's **Borrowed** list (social network #254, spec "Inventory touch-points"): every Friend's copy in the
 * collector's Locations, each row "2 from Misty W." with the Location it is in, and Move… to put it in another of
 * their Locations. Borrowed Copies move only here: the gallery and its Move never show them. Read each time it opens.
 * Move… opens its form with focus on Move to; Cancel or a Move that lands returns focus to the row's Move… (the list
 * when the row is gone), and a refusal moves it to what went wrong.
 */
export function BorrowedDialog({
  open,
  onClose,
  index,
  onMoved,
  returnFocus,
}: {
  open: boolean;
  onClose: () => void;
  /** The collector's Locations: the Move destinations are its Storage Leaves and Decks. */
  index: LocationIndex;
  /** A Move landed, or one was refused because a Location is gone: read the collector's Locations again. */
  onMoved: () => void;
  returnFocus?: RefObject<HTMLElement | null>;
}) {
  const [load, setLoad] = useState<Load>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  // The row whose Move form is open, its destination and copies.
  const [moving, setMoving] = useState<string | null>(null);
  const [destination, setDestination] = useState("");
  const [copies, setCopies] = useState(1);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  // A neutral note: a recovery check confirmed the Move was sent.
  const [notice, setNotice] = useState("");
  const durable = useDurableSend();
  const fence = durable.fence;
  const { blockerFor, accountName } = useLoanRecovery();
  const guard = useFlowGuard();
  // Owned here, not by the notice: the outcome must land even after the blocker clears or the dialog closes.
  const recovery = useRecoveryActions((o) => outcome(o, "recovery"));
  const blocker = blockerFor("move_borrowed");
  const retained = fence.pending;
  const frozen = busy || retained || !!blocker;
  const surface = useRef<HTMLDivElement>(null);
  const close = () =>
    closeLoanRequest(surface.current, fence.command.current !== null, onClose);
  useEffect(() => {
    guard.bump();
  }, [open]);
  const leaves = useMemo(() => leavesOf(index), [index]);
  const focusNext = useRef<FocusNext | null>(null);
  const moveButtons = useRef(new Map<string, HTMLButtonElement>());
  const destinationField = useRef<HTMLSelectElement>(null);
  const list = useRef<HTMLElement>(null);
  const alert = useRef<HTMLParagraphElement>(null);

  // Each opening starts afresh; a refusal that reads the list again keeps its message.
  useEffect(() => {
    if (!open || fence.command.current) return;
    recovery.reset();
    setBusy(false);
    setMoving(null);
    setMessage("");
    setNotice("");
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setLoad({ kind: "loading" });
    getBorrowed(controller.signal).then(
      (view) => {
        if (!controller.signal.aborted) setLoad({ kind: "ready", view });
      },
      () => {
        if (!controller.signal.aborted) setLoad({ kind: "failed" });
      }
    );
    return () => controller.abort();
  }, [open, attempt]);

  // After each render: a focus move asked for by the last press or answer.
  useLayoutEffect(() => {
    const target = focusNext.current;
    if (!target) return;
    // A row's button waits for the list that shows it.
    if (target.to === "row" && load.kind === "loading") return;
    focusNext.current = null;
    const element =
      target.to === "form"
        ? destinationField.current
        : target.to === "alert"
          ? alert.current
          : (moveButtons.current.get(target.key) ?? list.current);
    element?.focus();
  });

  function startMove(card: BorrowedCard) {
    if (frozen || fence.command.current) return;
    if (fence.command.current || blocker) return;
    focusNext.current = { to: "form" };
    setMoving(rowKey(card));
    setDestination("");
    setCopies(Number(card.copies));
    setMessage("");
    setNotice("");
  }

  /** `source` says whether the answer came from the Move itself or from a recovery check that confirmed it. */
  function outcome(o: FlowOutcome, source: "send" | "recovery") {
    setNotice("");
    if (o.kind === "done" || o.kind === "voided") onMoved();
    if (o.kind === "done") {
      focusNext.current = { to: "row", key: moving ?? "" };
      setMoving(null);
      // Keep the row focus request until the fresh list is ready.
      setLoad({ kind: "loading" });
      setAttempt((n) => n + 1);
      setMessage("");
      if (source === "recovery") setNotice(resultText(o) ?? "");
    } else if ((o.kind === "pending" || o.kind === "voided") && o.refusal) {
      const cause = refusalError(o.refusal);
      setMessage(moveMessage(cause));
      if (o.kind === "voided" && cause.code === "NOT_ENOUGH_BORROWED") {
        focusNext.current = { to: "alert" };
        setMoving(null);
        setAttempt((n) => n + 1);
      } else if (o.kind === "voided" && cause.code === "LOCATION_NOT_FOUND") {
        focusNext.current = { to: "form" };
        setDestination("");
      }
    } else
      setMessage(
        o.kind === "wrong_account"
          ? signInAs(accountName)
          : (resultText(o) ?? "")
      );
  }
  async function confirmMove(card: BorrowedCard) {
    if (busy || blocker || !destination) return;
    const tok = guard.capture();
    const fields = {
      loan_id: card.loan_id,
      edition_id: card.edition_id,
      from_location_id: card.location_id,
      to_location_id: destination,
      quantity: String(copies),
    } satisfies Omit<MoveBorrowed, "account_id" | "idempotency_key">;
    setBusy(true);
    setMessage("");
    setNotice("");
    const o = await durable.send({
      kind: "move_borrowed",
      scope: "move_borrowed",
      path: "/api/loans/borrowed/move",
      fields,
    });
    if (!guard.live(tok)) return;
    setBusy(false);
    if (o) outcome(o, "send");
  }

  let body;
  if (load.kind === "loading")
    body = (
      <p role="status" className="m-0 text-body text-text-muted">
        Loading borrowed cards…
      </p>
    );
  else if (load.kind === "failed")
    body = (
      <div className="flex flex-wrap items-center gap-3">
        <p role="status" className="m-0 text-body text-text-muted">
          Your borrowed cards couldn't be loaded.
        </p>
        <Button onClick={() => setAttempt((n) => n + 1)}>Retry</Button>
      </div>
    );
  else if (load.view.cards.length === 0)
    body = (
      <p
        ref={(element) => {
          list.current = element;
        }}
        tabIndex={-1}
        className="m-0 text-body text-text-muted outline-none"
      >
        You have no borrowed cards now.
      </p>
    );
  else
    body = (
      <ul
        ref={(element) => {
          list.current = element;
        }}
        tabIndex={-1}
        aria-label="Borrowed cards"
        className="m-0 list-none overflow-hidden rounded-panel border border-border bg-surface p-0 outline-none"
      >
        {load.view.cards.map((card) => {
          const key = rowKey(card);
          const open = moving === key;
          return (
            <li
              key={key}
              aria-label={card.name}
              className="flex flex-col gap-3 border-b border-border px-4 py-3 last:border-b-0"
            >
              <div className="grid grid-cols-[3.5rem_minmax(0,1fr)_auto] phone:grid-cols-[3rem_minmax(0,1fr)_auto] items-center gap-3">
                <CardImage url={card.image_url} />
                <span className="flex min-w-0 flex-col">
                  <span className="text-body font-semibold wrap-anywhere">
                    {card.name}
                  </span>
                  <span className="text-meta text-text-muted wrap-anywhere">
                    {card.set_code} {card.collector_number}
                  </span>
                  <span className="text-meta text-text-subtle wrap-anywhere">
                    {card.copies} from {card.lender} · In {card.location_name}
                  </span>
                </span>
                {!open && (
                  <Button
                    ref={(element) => {
                      if (element) moveButtons.current.set(key, element);
                      else moveButtons.current.delete(key);
                    }}
                    disabled={frozen}
                    onClick={() => startMove(card)}
                    aria-label={`Move ${card.name} from ${card.location_name}`}
                  >
                    Move…
                  </Button>
                )}
              </div>
              {open && (
                <form
                  aria-label={`Move ${card.name}`}
                  className="flex flex-wrap items-end gap-3"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void confirmMove(card);
                  }}
                >
                  <Select
                    ref={destinationField}
                    label="Move to"
                    value={destination}
                    disabled={frozen}
                    onChange={(event) => {
                      if (fence.command.current || blocker) return;
                      setDestination(event.target.value);
                    }}
                  >
                    <option value="">Choose a Location</option>
                    {leaves
                      .filter((node) => node.id !== card.location_id)
                      .map((node) => (
                        <option key={node.id} value={node.id}>
                          {index.path(node.id)}
                        </option>
                      ))}
                  </Select>
                  <Stepper
                    label="Copies"
                    disabled={frozen}
                    value={copies}
                    min={1}
                    max={Number(card.copies)}
                    onChange={(value) => {
                      if (fence.command.current || blocker) return;
                      setCopies(value);
                    }}
                  />
                  <span className="flex gap-2">
                    <Button
                      type="submit"
                      variant="primary"
                      disabled={frozen || !destination}
                      aria-disabled={busy || undefined}
                    >
                      Move
                    </Button>
                    <Button
                      onClick={() => {
                        if (fence.command.current || blocker) return;
                        focusNext.current = { to: "row", key };
                        setMoving(null);
                      }}
                      disabled={frozen}
                    >
                      Cancel
                    </Button>
                  </span>
                </form>
              )}
            </li>
          );
        })}
      </ul>
    );

  if (!open) body = null;
  return (
    <Dialog
      open={open}
      onClose={close}
      title="Borrowed"
      closeLabel="Close Borrowed"
      returnFocus={returnFocus}
    >
      <div ref={surface} className="flex flex-col gap-3">
        {open && message && (
          <p
            ref={alert}
            role="alert"
            tabIndex={-1}
            className="m-0 text-body text-text outline-none"
          >
            {message}
          </p>
        )}
        <p role="status" className="m-0 text-body text-text-muted empty:hidden">
          {open ? notice : ""}
        </p>
        {body}
        {retained && (
          <PendingLoanRequest
            boundaryRef={fence.boundary}
            busy
            onRetry={() => {}}
          />
        )}
        {blocker && !busy && (
          <PendingLoanNotice
            view={blocker}
            autoFocus
            visible={open}
            actions={recovery}
          />
        )}
      </div>
    </Dialog>
  );
}
