import {
  Fragment,
  useId,
  useRef,
  useState,
  type KeyboardEvent,
  type MouseEvent,
  type PointerEvent,
} from "react";
import { Minus, Plus } from "lucide-react";
import { Icon } from "../../../ui/Icon";
import { CopyArt, CopyMarkers, CopyTile } from "../../../ui/CopyTile";
import {
  lineStepClass,
  lineStepsClass,
  type LineStepsPlace,
} from "../../../ui/lineSteps";
import {
  GRIP_CLASS,
  GRIP_ROW_CLASS,
  REORDER_KEYS,
  lineAttributes,
  reorderLook,
  type LineReorder,
  type ReorderGroup,
} from "../../../ui/useLineReorder";
import { useEditionPriceRow } from "../EditionPrice";
import {
  copyLabel,
  editionText,
  lineLabel,
  lineTotal,
  pileParts,
  type DeckLine,
  type DeckView,
  type LineGroup,
} from "./deckListModel";

const CARD_STATUS_KEY = [
  { mark: "✓", meaning: "In This Deck" },
  { mark: "↻", meaning: "Owned Elsewhere" },
  { mark: "$", meaning: "Not Owned" },
  { mark: "!", meaning: "Format Issue" },
  { mark: "lent", meaning: "Lent Out" },
] as const;

/** Opens the copy sheet for a line, on one copy (Spread) or the whole line (Rows, Piles). `opener` is the
 * control that was pressed, for focus return. */
export type OpenSheet = (
  line: DeckLine,
  ordinal: number | null,
  opener: HTMLElement
) => void;

/** Editing a line from its controls (#177): Delete or Backspace takes one copy off, and a press may become a drag
 * onto the library (desktop, mouse or pen). */
export type LineEditing = {
  onRemove: (line: DeckLine, control: HTMLElement) => void;
  onDragStart: (line: DeckLine, event: PointerEvent<HTMLElement>) => void;
  /** A line's −1 or +1: one copy off or on. `control` is the button pressed. */
  onStep: (line: DeckLine, delta: bigint, control: HTMLElement) => void;
};

/** A line's place in its group, for reordering it (#880). */
type Place = { reorder: LineReorder; group: ReorderGroup; index: number };

/** The props every copy, pile and row control gets for editing: the keys, the drags and the line's Edition id (the
 * page finds a line's controls by it to keep focus on the line after a copy leaves). A press may become a drag onto the
 * library or, at `place`, to another place in the line's group; Alt+↑ and Alt+↓ move the line there one place. */
function editProps(
  line: DeckLine,
  editing: LineEditing | undefined,
  place?: Place
) {
  if (!editing) return {};
  return {
    "data-edition-id": line.line.edition_id,
    "aria-keyshortcuts": place
      ? `Delete Backspace ${REORDER_KEYS}`
      : "Delete Backspace",
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (place?.reorder.keyDown(event, place.group, place.index)) return;
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      event.preventDefault();
      editing.onRemove(line, event.currentTarget);
    },
    onPointerDown: (event: PointerEvent<HTMLElement>) => {
      editing.onDragStart(line, event);
      place?.reorder.pointerDown(event, place.group, place.index, "line");
    },
  };
}

/** A group's lines as a reorder names them. */
export function reorderGroup(group: LineGroup): ReorderGroup {
  return {
    key: group.key,
    lines: group.lines.map((line) => ({
      id: line.line.edition_id,
      name: line.line.name,
    })),
  };
}

type Props = {
  view: DeckView;
  groups: readonly LineGroup[];
  onOpen: OpenSheet;
  /** Lines (Edition ids) a card-level issue of the Target Format's result names (#178): each is outlined and
   * marked "!", and its controls are described as having a format issue. */
  flagged?: ReadonlySet<string>;
  /** Editing (#177): without it the controls only open the copy sheet. */
  editing?: LineEditing;
  /** Reordering lines within their group (#880), with editing. */
  reorder?: LineReorder;
};

const NO_LINES: ReadonlySet<string> = new Set();

/** The outline and the "!" mark on a line with a card-level format issue: the mark, not the colour, says it. */
function IssueMark() {
  return (
    <span
      aria-hidden="true"
      className="absolute -left-1.5 -top-1.5 z-1 box-border flex h-4 w-4 items-center justify-center rounded-round border border-border-strong bg-surface text-caption font-bold leading-none text-text-muted"
    >
      !
    </span>
  );
}

/**
 * The Deck List in one of its three views (#176, #878), group by group, each under a heading with its copy count. Lines
 * are drawn in the order given; nothing here sorts them.
 *
 * - Rows: one row per line with a small card image, the quantity, the Edition, one mark per copy and the line's price;
 * - Spread: one CopyTile per copy, each drawn in its own state (solid, dashed ↻, ghost $);
 * - Piles: one pile per line with a summary such as "×4 1↻ 1$".
 *
 * Every row, tile and pile opens the copy sheet. With `editing` (#177), Delete or Backspace on one takes a copy of its
 * line off the Deck List, dragging one onto the library does too, and hovering or focusing it shows its −1 and +1.
 * With `reorder` (#880), dragging one within its group (a row by its grip too, with a finger) or Alt+↑ and Alt+↓ on it
 * moves its line there.
 */
export function DeckListBody({
  view,
  groups,
  onOpen,
  flagged = NO_LINES,
  editing,
  reorder,
}: Props) {
  // Heading ids come from useId and the group's position: a group key holds a card name (spaces, apostrophes),
  // which is no valid id. The key stays React's key only.
  const base = useId();
  // One description every flagged control points at, so their accessible names stay as they are.
  const issueId = `${base}-issue`;
  // Each line's place in its group, for reordering it; none without editing.
  const named = groups.map(reorderGroup);
  const placeOf = (index: number, at: number): Place | undefined =>
    reorder && editing
      ? { reorder, group: named[index], index: at }
      : undefined;
  if (!groups.length)
    return (
      <p className="m-0 py-6 text-body text-text-muted">
        No cards on this Deck List yet.
      </p>
    );
  return (
    <div className="flex flex-col gap-5">
      <span id={issueId} hidden>
        Has a format issue: see the result next to the Target Format.
      </span>
      <div
        role="note"
        aria-label="Card status key"
        className="flex flex-wrap gap-x-4 gap-y-2 text-meta text-text-muted"
      >
        {CARD_STATUS_KEY.map(({ mark, meaning }) => (
          <span key={mark} className="inline-flex items-center gap-1.5">
            <span
              role="img"
              aria-label={meaning}
              className="font-semibold text-text"
            >
              {mark}
            </span>
            <span aria-hidden="true">{meaning}</span>
          </span>
        ))}
      </div>
      {groups.map((group, index) => (
        <section key={group.key} aria-labelledby={`${base}-group-${index}`}>
          <h3
            id={`${base}-group-${index}`}
            aria-label={`${group.title}, ${group.copies.toString()} ${group.copies === 1n ? "card" : "cards"}`}
            className="m-0 mb-2 flex items-baseline gap-2 text-meta font-semibold text-text-muted"
          >
            {group.title}
            <span className="tabular-nums text-text-subtle">
              <span className="sr-only">, </span>
              {group.copies.toString()}
              <span className="sr-only">
                {group.copies === 1n ? " card" : " cards"}
              </span>
            </span>
          </h3>
          {view === "rows" ? (
            <ul
              data-reorder-list={group.key}
              className="@container/deck-rows m-0 list-none p-0"
            >
              {group.lines.map((line, at) => (
                <Row
                  key={line.line.edition_id}
                  line={line}
                  onOpen={onOpen}
                  editing={editing}
                  place={placeOf(index, at)}
                  issueId={
                    flagged.has(line.line.edition_id) ? issueId : undefined
                  }
                />
              ))}
            </ul>
          ) : (
            <ul
              data-reorder-list={group.key}
              className="m-0 flex list-none flex-wrap items-start gap-x-4 gap-y-3 p-0"
            >
              {group.lines.map((line, at) => {
                const issue = flagged.has(line.line.edition_id)
                  ? issueId
                  : undefined;
                const place = placeOf(index, at);
                return (
                  <li
                    key={line.line.edition_id}
                    {...(place &&
                      lineAttributes(place.group, line.line.edition_id, "x"))}
                    className={`group/line relative flex flex-wrap gap-1 rounded-card border${
                      issue ? " border-danger-border" : " border-transparent"
                    }${place ? reorderLook(place.reorder.drag, line.line.edition_id, "x") : ""}`}
                  >
                    {issue && <IssueMark />}
                    {view === "spread" && line.copies ? (
                      <SpreadCopies
                        line={line}
                        issue={issue}
                        editing={editing}
                        place={place}
                        onOpen={onOpen}
                      />
                    ) : (
                      <Pile
                        line={line}
                        onOpen={onOpen}
                        issueId={issue}
                        editing={editing}
                        place={place}
                      />
                    )}
                    {editing && (
                      <LineSteps
                        line={line}
                        editing={editing}
                        place="over"
                        className="absolute left-1 top-1 z-1 rounded-control bg-surface-raised p-1"
                      />
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ))}
      {reorder?.announcer}
    </div>
  );
}

/** A line contributes one Tab stop; arrow keys reach its other copies. */
function SpreadCopies({
  line,
  issue,
  editing,
  place,
  onOpen,
}: {
  line: DeckLine;
  issue?: string;
  editing?: LineEditing;
  place?: Place;
  onOpen: OpenSheet;
}) {
  const copies = line.copies ?? [];
  const [active, setActive] = useState<number | null>(null);
  const current = copies.some((copy) => copy.ordinal === active)
    ? active
    : copies[0]?.ordinal;
  const edit = editProps(line, editing, place);
  const shortcuts =
    [
      edit["aria-keyshortcuts"] ?? "",
      copies.length > 1
        ? "ArrowLeft ArrowRight ArrowUp ArrowDown Home End"
        : "",
    ]
      .filter(Boolean)
      .join(" ") || undefined;
  return copies.map((copy, index) => (
    <CopyTile
      key={copy.ordinal}
      className="w-20 phone:w-16"
      label={copyLabel(line, copy)}
      title={copyLabel(line, copy)}
      name={line.line.name}
      setName={line.line.set_name}
      collectorNumber={line.line.collector_number}
      variant={line.variant}
      imageUrl={line.line.image_url}
      names={false}
      state={copy.state}
      aria-describedby={issue}
      {...edit}
      data-copy-ordinal={copy.ordinal}
      tabIndex={copy.ordinal === current ? 0 : -1}
      onFocus={() => setActive(copy.ordinal)}
      aria-keyshortcuts={shortcuts}
      onKeyDown={(event) => {
        if (place?.reorder.keyDown(event, place.group, place.index)) return;
        let target: number;
        switch (event.key) {
          case "ArrowRight":
          case "ArrowDown":
            target = Math.min(index + 1, copies.length - 1);
            break;
          case "ArrowLeft":
          case "ArrowUp":
            target = Math.max(index - 1, 0);
            break;
          case "Home":
            target = 0;
            break;
          case "End":
            target = copies.length - 1;
            break;
          default:
            edit.onKeyDown?.(event);
            return;
        }
        event.preventDefault();
        event.currentTarget
          .closest("li")
          ?.querySelectorAll<HTMLButtonElement>("[data-copy-ordinal]")
          [target]?.focus();
      }}
      onClick={(event: MouseEvent<HTMLButtonElement>) =>
        onOpen(line, copy.ordinal, event.currentTarget)
      }
    />
  ));
}

/** A line's −1 and +1, one pair per line, shown as `lineStepsClass` says. Spread and Piles anchor the pair over the
 * first card, in a top strip that leaves the card centre for opening and dragging; Rows give it the row's last
 * column. */
function LineSteps({
  line,
  editing,
  place,
  className,
}: {
  line: DeckLine;
  editing: LineEditing;
  place: LineStepsPlace;
  /** Where the pair is placed. */
  className: string;
}) {
  return (
    <span className={`${lineStepsClass(place)} ${className}`}>
      {([-1n, 1n] as const).map((delta) => (
        <button
          key={delta.toString()}
          type="button"
          aria-label={`${delta < 0n ? "Remove" : "Add"} one ${line.line.name}`}
          className={lineStepClass(place)}
          onPointerDown={(event) => event.stopPropagation()}
          onClick={(event) => {
            event.stopPropagation();
            editing.onStep(line, delta, event.currentTarget);
          }}
        >
          <Icon icon={delta < 0n ? Minus : Plus} />
        </button>
      ))}
    </span>
  );
}

/** One pile per line: the top copy's art over the edges of the copies under it, and the summary. One
 * button, so a phone's 44 px tap area is the whole pile. */
function Pile({
  line,
  onOpen,
  issueId,
  editing,
  place,
}: {
  line: DeckLine;
  onOpen: OpenSheet;
  issueId?: string;
  editing?: LineEditing;
  place?: Place;
}) {
  const label = lineLabel(line);
  // Lent copies (#253) are owned, out of the Deck: drawn as owned elsewhere, never as not owned.
  const top =
    line.missing > line.lent
      ? "missing"
      : line.elsewhere > 0n || line.lent > 0n
        ? "elsewhere"
        : "here";
  return (
    <button
      type="button"
      aria-label={label}
      aria-describedby={issueId}
      title={label}
      {...editProps(line, editing, place)}
      onClick={(event) => onOpen(line, null, event.currentTarget)}
      className="m-0 box-border flex w-24 cursor-pointer flex-col gap-1 rounded-card border-0 bg-transparent p-0 text-left font-sans text-text phone:w-20"
    >
      <span aria-hidden="true" className="relative block pb-2 pr-2">
        {line.quantity > 2n && (
          <span className="absolute bottom-0 left-2 right-0 top-2 rounded-card border border-border-strong bg-surface-raised" />
        )}
        {line.quantity > 1n && (
          <span className="absolute bottom-1 left-1 right-1 top-1 rounded-card border border-border-strong bg-surface-raised" />
        )}
        <CopyArt
          name={line.line.name}
          imageUrl={line.line.image_url}
          state={top}
        />
      </span>
      {/* Each part whole, wrapping between parts: "×4 1↻ 1 lent 1$" is wider than a phone's tile. The spaces keep the
          text "×4 1↻ 1 lent 1$"; the gap draws them. */}
      <span
        aria-hidden="true"
        className="flex flex-wrap gap-x-1 text-caption font-semibold tabular-nums"
      >
        {pileParts(line).map((part, index) => (
          <Fragment key={part}>
            {index > 0 && " "}
            <span className="whitespace-nowrap">{part}</span>
          </Fragment>
        ))}
      </span>
    </button>
  );
}

/** Rows draw a line's copies as marks up to this many; a longer line gives its counts in figures. */
const MARKER_LIMIT = 12;

/**
 * One Rows row (#878): a small card image, the quantity, the Edition (with any Loan notes), one mark per copy and the
 * line's price, all one button that opens the copy sheet; the line's −1 and +1 come after it. The row's first column
 * is its leading edge, which holds the grip that reorders lines (#880). On a phone the marks go under the Edition.
 */
function Row({
  line,
  onOpen,
  issueId,
  editing,
  place,
}: {
  line: DeckLine;
  onOpen: OpenSheet;
  issueId?: string;
  editing?: LineEditing;
  place?: Place;
}) {
  const priceId = useId();
  const label = lineLabel(line);
  const id = line.line.edition_id;
  return (
    <li
      {...(place && lineAttributes(place.group, id, "y"))}
      className={`group/line relative grid grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center border border-t-0 border-border bg-surface first:rounded-t-panel first:border-t last:rounded-b-panel hover:bg-surface-raised${
        issueId ? " outline -outline-offset-1 outline-danger-border" : ""
      }${place ? GRIP_ROW_CLASS + reorderLook(place.reorder.drag, id, "y") : ""}`}
    >
      {place && (
        <span
          aria-hidden="true"
          title="Drag to move. Or press Alt+↑ or Alt+↓ on the row."
          className={GRIP_CLASS}
          onPointerDown={(event) =>
            place.reorder.pointerDown(event, place.group, place.index, "grip")
          }
        >
          ⋮⋮
        </span>
      )}
      <button
        type="button"
        aria-label={label}
        title={label}
        aria-describedby={issueId ? `${priceId} ${issueId}` : priceId}
        {...editProps(line, editing, place)}
        onClick={(event) => onOpen(line, null, event.currentTarget)}
        className="col-start-2 m-0 box-border grid min-w-0 cursor-pointer grid-cols-[2.125rem_2.25rem_minmax(0,1fr)_auto_3.5rem] items-center gap-x-2.5 gap-y-1 rounded-control border-0 bg-transparent py-1.5 pr-2.5 pl-0 text-left font-sans text-text rows-narrow:grid-cols-[2.125rem_2.25rem_minmax(0,1fr)]"
      >
        <CopyArt
          name={line.line.name}
          imageUrl={line.line.image_url}
          className="w-8.5 rows-narrow:row-span-2"
        />
        <span className="whitespace-nowrap text-control font-semibold tabular-nums rows-narrow:row-span-2">
          {issueId && <span className="mr-1 font-bold text-text-muted">!</span>}
          ×{line.quantity.toString()}
        </span>
        <span className="min-w-0">
          <span className="block truncate text-body">{line.line.name}</span>
          <span className="block truncate text-meta text-text-subtle">
            {editionText(line)}
          </span>
          {line.loans.length > 0 && (
            <span className="block truncate text-meta text-text-muted">
              {line.loans.join(" · ")}
            </span>
          )}
        </span>
        {/* In a wide Deck List the marks and the price are the row's last two columns; in a narrow one (a phone, a
            tablet's two-column pane) they share the line under the Edition, which leaves the name room. */}
        <span className="contents rows-narrow:col-start-3 rows-narrow:row-start-2 rows-narrow:flex rows-narrow:items-center rows-narrow:justify-between rows-narrow:gap-2">
          <span className="min-w-0">
            {line.copies && line.copies.length <= MARKER_LIMIT ? (
              <CopyMarkers states={line.copies.map((copy) => copy.state)} />
            ) : (
              <CopyCounts line={line} />
            )}
          </span>
          <LinePrice
            line={line}
            id={priceId}
            className="rows-narrow:shrink-0"
          />
        </span>
      </button>
      {editing && (
        <LineSteps
          line={line}
          editing={editing}
          place="row"
          className="col-start-3 pr-2"
        />
      )}
    </li>
  );
}

/** A long line's copies in figures, such as "8✓ 4↻ 2$": in this Deck, owned elsewhere, lent out and not owned. */
function CopyCounts({ line }: { line: DeckLine }) {
  return (
    <span className="flex flex-wrap gap-x-1.5 whitespace-nowrap text-meta tabular-nums">
      {line.here > 0n && <span>{line.here.toString()}✓</span>}
      {line.elsewhere > 0n && (
        <span className="text-accent-strong">{line.elsewhere.toString()}↻</span>
      )}
      {line.lent > 0n && (
        <span className="text-text-muted">{line.lent.toString()} lent</span>
      )}
      {line.missing > line.lent && (
        <span className="text-text-muted">
          {(line.missing - line.lent).toString()}$
        </span>
      )}
    </span>
  );
}

/** The price of the line's copies at the Edition's cached price, or a dash when it has none. */
function LinePrice({
  line,
  id,
  className,
}: {
  line: DeckLine;
  id: string;
  /** Placement in the row. */
  className: string;
}) {
  const slot = useRef<HTMLSpanElement>(null);
  const settled = useEditionPriceRow(line.line.edition_id, slot);
  const row = settled?.kind === "row" ? settled.row : null;
  const quoted = row?.status === "quote" && row.amount !== null ? row : null;
  return (
    <span
      ref={slot}
      id={id}
      className={`text-right text-meta tabular-nums text-text-muted ${className}`}
      title={quoted ? `${line.quantity} × ${quoted.display_amount}` : undefined}
    >
      {!settled ? (
        <>
          <span aria-hidden="true">…</span>
          <span className="sr-only">Checking price</span>
        </>
      ) : quoted ? (
        lineTotal(quoted.amount!, line.line.quantity)
      ) : (
        <>
          <span aria-hidden="true">—</span>
          <span className="sr-only">No price</span>
        </>
      )}
    </span>
  );
}
