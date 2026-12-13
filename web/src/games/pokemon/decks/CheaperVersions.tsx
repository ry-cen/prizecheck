import { useEffect, useRef, useState } from "react";
import type { CheaperLine, CheaperVersions } from "../prices_generated";
import { Button } from "../../../ui/Button";
import { Checkbox } from "../../../ui/Checkbox";
import { Dialog } from "../../../ui/Dialog";
import { savingText, totalSaving } from "./cheaperVersionsModel";
import { editionText } from "./wantListModel";

const copiesWords = (count: bigint) =>
  `${count} ${count === 1n ? "copy" : "copies"}`;

/**
 * "Save $9.50 with cheaper versions" and its "Use cheaper versions" button (#794), for one Deck: the deck builder's
 * cost line and a Want List Deck section. The button opens a short review of each switch, with every line ticked;
 * applying sends the ticked ones as one Deck List batch through `onApply`, whose toast carries the one Undo. Nothing
 * shows while there is nothing to save. With `onReview` the button calls it instead, and the owner draws the review
 * (CheaperVersionsDialog) itself: the deck builder's Complete deck panel closes first, so the review takes the page's
 * history entry and Back closes it.
 */
export function CheaperVersionsOffer({
  cheaper,
  coverage = "priced",
  deckName,
  busy = false,
  onReview,
  onApply,
}: {
  cheaper: CheaperVersions | null | undefined;
  /** How the saving marks copies with no price, matching the costs beside it (`savingText`). */
  coverage?: "priced" | "unpriced";
  /** Names the Deck in the button's accessible name, where several Decks' offers share a page. */
  deckName?: string;
  /** A Deck List command is on its way: the button ignores presses. */
  busy?: boolean;
  /** Opens the owner's review in place of this offer's own. */
  onReview?: () => void;
  onApply: (lines: CheaperLine[]) => void;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<HTMLButtonElement>(null);
  const text = savingText(cheaper, coverage);
  if (!cheaper || !text || cheaper.lines.length === 0) return null;
  return (
    <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
      <span className="text-meta tabular-nums text-text-muted wrap-anywhere">
        {text}
      </span>
      <Button
        ref={opener}
        aria-label={
          deckName ? `Use cheaper versions in ${deckName}` : undefined
        }
        aria-disabled={busy || undefined}
        onClick={() => {
          if (busy) return;
          if (onReview) onReview();
          else setOpen(true);
        }}
      >
        Use cheaper versions
      </Button>
      {!onReview && (
        <CheaperVersionsDialog
          open={open}
          lines={cheaper.lines}
          returnFocus={opener}
          onClose={() => setOpen(false)}
          onApply={(lines) => {
            setOpen(false);
            onApply(lines);
          }}
        />
      )}
    </div>
  );
}

/** The review of each switch, every line ticked; `onApply` gets the ticked ones. While `checking` (the prices are read
 * again) the lines stay and Switch is off. */
export function CheaperVersionsDialog({
  open,
  lines,
  notice = "",
  returnFocus,
  onClose,
  onApply,
}: {
  open: boolean;
  lines: CheaperLine[];
  /** Why the lines shown can't be switched now, for example while prices are checked again; Switch is off while set. */
  notice?: string;
  returnFocus: React.RefObject<HTMLElement | null>;
  onClose: () => void;
  onApply: (lines: CheaperLine[]) => void;
}) {
  // The named Editions the collector unticked, for example to keep a full art on purpose.
  const [kept, setKept] = useState<ReadonlySet<string>>(new Set());
  useEffect(() => {
    if (open) setKept(new Set());
  }, [open]);
  const chosen = lines.filter((line) => !kept.has(line.named.edition_id));
  const off = notice !== "" || chosen.length === 0;
  const copies = chosen.reduce(
    (total, line) => total + BigInt(line.copies),
    0n
  );
  const toggle = (edition: string) =>
    setKept((previous) => {
      const next = new Set(previous);
      if (next.has(edition)) next.delete(edition);
      else next.add(edition);
      return next;
    });
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title="Use cheaper versions"
      closeLabel="Close Use cheaper versions"
      returnFocus={returnFocus}
      bodyClassName="flex flex-col gap-3"
      history
    >
      <p className="m-0 text-body text-text-muted">
        These play the same and are legal in every format your current versions
        are, so switching never makes your Deck less legal. Only the copies you
        still need switch; copies you own stay as they are.
      </p>
      <ul className="m-0 flex list-none flex-col p-0">
        {lines.map((line) => (
          <ReviewLine
            key={line.named.edition_id}
            line={line}
            ticked={!kept.has(line.named.edition_id)}
            onToggle={() => toggle(line.named.edition_id)}
          />
        ))}
      </ul>
      <div className="flex flex-wrap items-center justify-end gap-2">
        <p role="status" className="m-0 mr-auto text-meta text-text-muted">
          {notice}
        </p>
        <Button variant="quiet" onClick={onClose}>
          Cancel
        </Button>
        <Button
          variant="primary"
          aria-disabled={off || undefined}
          onClick={() => {
            if (!off) onApply(chosen);
          }}
        >
          {chosen.length === 0
            ? "Switch copies"
            : `Switch ${copiesWords(copies)} · Save ${totalSaving(chosen)}`}
        </Button>
      </div>
    </Dialog>
  );
}

/** One switch: the card, its Edition and the cheaper one with their finishes, the copies and the saving. */
function ReviewLine({
  line,
  ticked,
  onToggle,
}: {
  line: CheaperLine;
  ticked: boolean;
  onToggle: () => void;
}) {
  const { named, cheaper } = line;
  const copies = copiesWords(BigInt(line.copies));
  const target = `${cheaper.name === named.name ? "" : `${cheaper.name} · `}${editionText(cheaper)}`;
  return (
    <li className="flex min-w-0 items-start gap-2 border-t border-border py-2 first:border-t-0">
      <Checkbox
        aria-label={`Switch ${copies} of ${named.name}, ${editionText(named)}, to ${target}`}
        checked={ticked}
        onChange={onToggle}
      />
      <div className="flex min-w-0 flex-col gap-0.5 pt-1">
        <span className="text-body font-semibold wrap-anywhere">
          {named.name}
        </span>
        <span className="text-meta text-text-muted wrap-anywhere">
          {editionText(named)} <span aria-hidden="true">→</span>
          <span className="sr-only">to</span> {target}
        </span>
        <span className="text-meta tabular-nums text-text-muted wrap-anywhere">
          {copies} · {named.price_each} → {cheaper.price_each} each · Save{" "}
          {line.display_saving}
        </span>
      </div>
    </li>
  );
}
