import { useRef, type RefObject } from "react";
import type { BrowseEdition } from "../catalog_browse_generated";
import { Button } from "../../../ui/Button";
import { Dialog } from "../../../ui/Dialog";
import {
  MoveButtons,
  type LineReorder,
  type ReorderGroup,
} from "../../../ui/useLineReorder";
import { CopyArt } from "../../../ui/CopyTile";
import { kindText } from "../deckGroups";
import { copyStateText, editionText, type DeckLine } from "./deckListModel";
import { DeckListStepper } from "../../../ui/DeckListStepper";
import { EditFeedbackLine } from "./EditFeedbackLine";
import { SwapList } from "./SwapList";
import type { EditFeedback, EditNotice } from "./useDeckListEdits";

type Props = {
  /** The line shown, or null while closed. */
  line: DeckLine | null;
  /** The copy that was tapped (1-based), or null for the whole line (a pile in Piles or a row in Rows). */
  ordinal: number | null;
  onClose: () => void;
  returnFocus: RefObject<HTMLElement | null>;
  /** Gather: open the Pick List on this line's Edition (#179). Offered while copies are owned elsewhere. */
  onGather?: (editionId: string) => void;
  /** Editing (#177). Without it the sheet is read-only. */
  editing?: {
    deckId: string;
    /** Copies of the line's Edition on the Deck List, edits on their way included but not one whose outcome is unknown. */
    quantity: bigint;
    /** A change to this Edition sent without an answer, which may not have been saved (0 when none). */
    unconfirmed: bigint;
    /** −1 or +1 on the line. */
    onChange: (delta: bigint) => void;
    /** Swap this copy for a functionally identical Edition. */
    onSwap: (row: BrowseEdition) => void;
    /** The cheapest priced playable Edition, which the swap list marks; null when none has a price. */
    cheapestEditionId: string | null;
    feedback: EditFeedback | null;
    /** Why the last change didn't land, and Try again when its outcome is unknown: the page's banner is behind this
     * sheet, so the sheet shows it. */
    notice: EditNotice | null;
    /** Feedback with this id or lower came before the sheet opened. */
    since: number;
    /** Move earlier and Move later within the line's group (#880). */
    order?: { reorder: LineReorder; group: ReorderGroup };
  };
  /** Set as cover (#291), offered while editing. */
  cover?: {
    isCover: boolean;
    busy: boolean;
    message: string;
    onToggle: () => void;
  };
};

/**
 * What a copy is and where it is (#176): the card, its Edition and kind, and how its line's copies split
 * between this Deck, other Locations and not owned, with Gather (#179) while copies are owned elsewhere. Editing
 * (#177) adds −1 / N on Deck List / +1, the last edit's words with its Undo, Move earlier and Move later in its group
 * (#880), and Swap this copy for a functionally identical Edition, and Set as cover (#291) makes the line the Deck's cover on My Decks.
 */
export function CopySheet({
  line,
  ordinal,
  onClose,
  returnFocus,
  onGather,
  editing,
  cover,
}: Props) {
  const editArea = useRef<HTMLDivElement>(null);
  const copy =
    line && ordinal !== null && line.copies
      ? (line.copies.find((item) => item.ordinal === ordinal) ?? null)
      : null;
  return (
    <Dialog
      open={line !== null}
      onClose={onClose}
      title={line?.line.name ?? ""}
      closeLabel="Close card"
      returnFocus={returnFocus}
      // Editing adds the swap list, which loads after the sheet opens: keep −1 and +1 still.
      size={editing ? "steady" : undefined}
    >
      {line && (
        <div className="flex flex-col gap-4 text-body">
          <div className="grid grid-cols-[4.5rem_minmax(0,1fr)] items-start gap-3">
            <CopyArt
              name={line.line.name}
              imageUrl={line.line.image_url}
              state={copy?.state ?? "here"}
            />
            <dl className="m-0 flex min-w-0 flex-col gap-1">
              <dt className="sr-only">Edition</dt>
              <dd className="m-0 wrap-anywhere">{editionText(line)}</dd>
              <dt className="sr-only">Card Type</dt>
              <dd className="m-0 text-meta text-text-muted">
                {kindText(line.line)}
              </dd>
              {line.line.identity_name !== line.line.name && (
                <>
                  <dt className="sr-only">Card Identity</dt>
                  <dd className="m-0 text-meta text-text-muted">
                    Counts as {line.line.identity_name}
                  </dd>
                </>
              )}
            </dl>
          </div>
          {/* Above "This copy" and the counts, which change when the Deck is read again after an edit: nothing that
              arrives late may move −1 and +1. */}
          {editing && (
            <div ref={editArea} className="flex flex-col gap-1">
              <DeckListStepper
                cardName={line.line.name}
                quantity={editing.quantity}
                unconfirmed={editing.unconfirmed}
                onChange={editing.onChange}
              />
              <EditFeedbackLine
                feedback={editing.feedback}
                since={editing.since}
              />
              {/* Always rendered and in the accessibility tree, with no height while empty (empty:-mt-1 takes back the
                  column's gap), so its words are announced politely when they arrive. */}
              <p
                role="status"
                data-edit-notice
                className="m-0 text-meta text-warning empty:-mt-1"
              >
                {editing.notice?.text ?? ""}
              </p>
              {editing.notice?.retry && (
                <Button
                  className="self-start"
                  onClick={() => {
                    // The button leaves with the notice: keep focus on the stepper rather than losing it.
                    editArea.current
                      ?.querySelector<HTMLElement>(
                        "[role='group'] button:last-of-type"
                      )
                      ?.focus();
                    editing.notice?.retry?.();
                  }}
                >
                  Try Again
                </Button>
              )}
              {editing.order && (
                <MoveButtons
                  reorder={editing.order.reorder}
                  group={editing.order.group}
                  id={line.line.edition_id}
                  disabled={editing.quantity === 0n}
                />
              )}
            </div>
          )}
          {copy && (
            <p className="m-0">
              This copy ({copy.ordinal} of {line.quantity.toString()}):{" "}
              <strong>{copyStateText(copy)}</strong>
            </p>
          )}
          <section
            aria-labelledby="copy-sheet-copies"
            className="flex flex-col gap-2"
          >
            <h3 id="copy-sheet-copies" className="m-0 text-meta font-semibold">
              {(editing?.quantity ?? line.quantity).toString()} on the Deck List
            </h3>
            <ul className="m-0 flex list-none flex-col gap-1 p-0">
              <li>
                {line.here.toString()} in this Deck
                {line.reservedFor.length + line.borrowedFrom.length > 0 && (
                  <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 pl-4 text-meta text-text-muted">
                    {[...line.reservedFor, ...line.borrowedFrom].map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                )}
              </li>
              <li>
                {line.elsewhere.toString()} owned elsewhere
                {line.elsewhere > 0n && line.places.length > 0 && (
                  <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 pl-4 text-meta text-text-muted">
                    {line.places.map((place, index) => (
                      <li key={index}>
                        {place.quantity.toString()} in {place.label}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
              {line.lent > 0n && (
                <li>
                  {line.lent.toString()} lent out
                  <ul className="m-0 mt-1 flex list-none flex-col gap-0.5 pl-4 text-meta text-text-muted">
                    {line.lentTo.map((note) => (
                      <li key={note}>{note}</li>
                    ))}
                  </ul>
                </li>
              )}
              <li>{(line.missing - line.lent).toString()} not owned</li>
            </ul>
          </section>
          {onGather && line.elsewhere > 0n && (
            <Button
              variant="primary"
              className="self-start"
              onClick={() => onGather(line.line.edition_id)}
            >
              Gather
            </Button>
          )}
          {cover && (
            <div className="flex flex-col gap-1">
              {cover.isCover && (
                <p className="m-0 text-meta text-text-muted">
                  This is the Deck's cover on My Decks.
                </p>
              )}
              <Button
                className="self-start"
                aria-disabled={cover.busy || undefined}
                onClick={cover.onToggle}
              >
                {cover.isCover ? "Remove as Cover" : "Set as Cover"}
              </Button>
              <p role="status" className="m-0 text-meta text-text-muted">
                {cover.message}
              </p>
            </div>
          )}
          {editing && (
            <SwapList
              key={line.line.edition_id}
              deckId={editing.deckId}
              editionId={line.line.edition_id}
              currentName={line.line.name}
              currentEdition={editionText(line)}
              cheapestEditionId={editing.cheapestEditionId}
              onSwap={editing.onSwap}
            />
          )}
        </div>
      )}
    </Dialog>
  );
}
