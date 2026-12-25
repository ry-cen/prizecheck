import {
  useId,
  useState,
  type ReactNode,
  type Ref,
  type RefObject,
} from "react";
import { ChevronDown } from "lucide-react";
import { COUNTING_OPTIONS } from "../settings/wantListCounting";
import type { WantListCounting } from "../settings_generated";
import { Button } from "./Button";
import { Dialog } from "./Dialog";
import { Icon } from "./Icon";

const copies = (count: bigint) => `${count} ${count === 1n ? "card" : "cards"}`;

/** A way's card list, and one card in it: the name on the left, what to do or where it is on the right. */
export const WAY_LIST = "m-0 flex list-none flex-col p-0";
export const WAY_ITEM =
  "flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-border py-2 text-body first:border-t-0";

/**
 * The deck builder's Complete deck button (#877), first in both games' header actions: the copies the Deck still needs,
 * which opens the Complete deck panel. With nothing missing it reads "Complete" and is disabled.
 */
export function CompleteDeckButton({
  toGo,
  ref,
  onOpen,
}: {
  toGo: bigint;
  ref?: Ref<HTMLButtonElement>;
  onOpen: () => void;
}) {
  return (
    <Button ref={ref} variant="primary" disabled={toGo === 0n} onClick={onOpen}>
      {toGo === 0n ? (
        "Complete"
      ) : (
        <>
          Complete Deck <span className="tabular-nums">{toGo.toString()}</span>
        </>
      )}
    </Button>
  );
}

/**
 * The Complete deck panel (#877): a drawer on the right (the whole screen on a phone) that groups what the Deck still
 * needs by how to get it, best first, as `children` (each a CompleteDeckWay), and links to the Deck's Want List.
 *
 * Its content stays mounted while it is closed, so a way's Undo toast outlives it. A way whose action ends in a toast
 * closes the panel first: the toast sits under an open dialog, out of reach.
 */
export function CompleteDeckPanel({
  open,
  onClose,
  returnFocus,
  toGo,
  onWantList,
  children,
}: {
  open: boolean;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  /** The copies the Deck still needs, as the button counts them. */
  toGo: bigint;
  /** Opens the Want List scoped to this Deck. */
  onWantList: () => void;
  children: ReactNode;
}) {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Complete Deck"
      closeLabel="Close Complete Deck"
      side="right"
      size="wide"
      returnFocus={returnFocus}
      bodyClassName="flex flex-col gap-3"
      history
    >
      <p className="m-0 text-body text-text-muted">
        {toGo === 0n ? "This Deck is complete." : `${copies(toGo)} to go.`}
      </p>
      {children}
      <div className="flex justify-end border-t border-border pt-3">
        <Button
          variant="quiet"
          onClick={() => {
            onClose();
            onWantList();
          }}
        >
          Open in Want List
        </Button>
      </div>
    </Dialog>
  );
}

/**
 * One way to get cards in the Complete deck panel: its name and count, a one-line summary and its one action, and
 * what to act on under them without opening its cards (`offer`: the cheaper versions, Borrow Requests to send); its
 * cards (`children`, a WAY_LIST) show once the name is pressed.
 */
export function CompleteDeckWay({
  title,
  count,
  summary,
  action,
  offer,
  children,
}: {
  title: string;
  count: bigint;
  summary: string;
  action?: ReactNode;
  offer?: ReactNode;
  children: ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <section
      aria-labelledby={`${id}-title`}
      className="rounded-panel border border-border bg-bg"
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2">
        <div className="min-w-0 flex-1 basis-48">
          <h3 id={`${id}-title`} className="m-0 text-body font-semibold">
            <button
              type="button"
              aria-expanded={open}
              aria-controls={`${id}-cards`}
              onClick={() => setOpen(!open)}
              className="inline-flex min-h-control max-w-full cursor-pointer items-center gap-1 rounded-control border-0 bg-transparent p-0 text-left font-sans text-body font-semibold text-text phone:min-h-tap"
            >
              <span className="min-w-0 wrap-anywhere">
                {title} ·{" "}
                <span className="tabular-nums">{count.toString()}</span>
              </span>
              <Icon
                icon={ChevronDown}
                className={open ? "shrink-0 rotate-180" : "shrink-0"}
              />
            </button>
          </h3>
          <p className="m-0 text-meta text-text-muted">{summary}</p>
        </div>
        {action}
        {offer && <div className="basis-full empty:hidden">{offer}</div>}
      </div>
      <div
        id={`${id}-cards`}
        hidden={!open}
        className="border-t border-border px-3 py-1"
      >
        {children}
      </div>
    </section>
  );
}

/** Buy the Rest's action (#181): opens the TCGplayer export of what the Deck needs. It waits while that count is unknown,
 * as it is until a Deck List edit is saved and read again. */
export function BuyMissingButton({
  ready,
  toGet,
  onBuy,
}: {
  ready: boolean;
  toGet: bigint;
  onBuy: (button: HTMLButtonElement) => void;
}) {
  const reasonId = useId();
  return (
    <>
      <Button
        disabled={!ready || toGet === 0n}
        aria-describedby={!ready ? reasonId : undefined}
        onClick={(event) => onBuy(event.currentTarget)}
      >
        Buy Missing
      </Button>
      {!ready && (
        <span
          id={reasonId}
          className="order-last basis-full text-meta text-text-muted"
        >
          Wait for this Deck's missing count.
        </span>
      )}
    </>
  );
}

/** How Buy the Rest counts, over its cards. */
export function CountedAs({ counting }: { counting: WantListCounting }) {
  const { label, explainer } = COUNTING_OPTIONS.find(
    (option) => option.value === counting
  )!;
  return (
    <p className="m-0 py-2 text-meta text-text-muted">
      Counted as <strong className="font-semibold text-text">{label}</strong>.{" "}
      {explainer}
    </p>
  );
}

/** In place of what the Deck needs, while it is read or after it couldn't be. */
export function DeckNeedStatus({
  failed,
  onRetry,
}: {
  failed: boolean;
  onRetry: () => void;
}) {
  return failed ? (
    <div className="flex flex-wrap items-center gap-3 py-2">
      <p role="status" className="m-0 text-body text-text-muted">
        What this Deck needs couldn't be loaded.
      </p>
      <Button onClick={onRetry}>Retry</Button>
    </div>
  ) : (
    <p role="status" className="m-0 py-2 text-body text-text-muted">
      Loading what this Deck needs…
    </p>
  );
}
