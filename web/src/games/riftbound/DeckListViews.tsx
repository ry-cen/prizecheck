import {
  useContext,
  useId,
  type KeyboardEvent,
  type PointerEvent,
} from "react";
import { Minus, Plus } from "lucide-react";
import { Icon } from "../../ui/Icon";
import { IssueMark } from "../../ui/IssueMark";
import { EditionArt } from "../../ui/EditionTile";
import {
  ART,
  CopyMarkers,
  PileArt,
  ROOT,
  type CopyState,
} from "../../ui/CopyTile";
import {
  lineStepClass,
  lineStepsClass,
  type LineStepsPlace,
} from "../../ui/lineSteps";
import {
  GRIP_CLASS,
  GRIP_ROW_CLASS,
  REORDER_KEYS,
  lineAttributes,
  reorderLook,
  type LineReorder,
  type ReorderGroup,
} from "../../ui/useLineReorder";
import { surplusPileLabel, type SurplusCard } from "../../workspace/surplus";
import type { OpenPutAway } from "../../workspace/SurplusGroup";
import { LinePrice } from "../../prices/LinePrice";
import { place, type Edition } from "./catalog";
import { reorderGroup, type DeckGroup } from "./deckGroups";
import type { DeckLine } from "./decks";
import { RiftboundPrices } from "./EditionPrice";
import type { DeckLayout } from "./navigation";

/** An Edition's small artwork, or words saying it is unavailable. A `thumb` (a row's small image, beside the Edition's
 * name) leaves the words out and shows the plain artwork gradient. */
export function Art({
  edition,
  thumb = false,
}: {
  edition: Pick<Edition, "name" | "art">;
  thumb?: boolean;
}) {
  return (
    <span className={`${ART} relative [&_img]:object-contain`}>
      <EditionArt
        imageUrl={edition.art}
        unavailable={
          thumb ? null : (
            <span
              role="img"
              aria-label={`Artwork unavailable for ${edition.name}`}
              className="box-border flex h-full items-center justify-center p-2 text-center text-caption text-text-muted"
            >
              Artwork unavailable
            </span>
          )
        }
      />
    </span>
  );
}

/** Each copy's state, for a line short enough to draw as marks: the first in this Deck, then those owned elsewhere,
 * then the rest not owned. */
function copyStates(line: DeckLine, quantity: bigint): CopyState[] {
  const [here, away] = tally(line, quantity);
  return Array.from({ length: Number(quantity) }, (_, index) =>
    index < here ? "here" : index < here + away ? "elsewhere" : "missing"
  );
}

/** Rows draw a line's copies as marks up to this many; a longer line gives its counts in figures. */
const MARKER_LIMIT = 12;

/** A row's count column fits this many copies. A longer count widens it and wraps, as its price does, so neither covers
 * the card's name. */
const COUNT_LIMIT = 999;
const ROW_COLUMNS = {
  short:
    "grid-cols-[2.125rem_2.25rem_minmax(0,1fr)_auto_minmax(3.5rem,auto)] rows-narrow:grid-cols-[2.125rem_2.25rem_minmax(0,1fr)]",
  long: "grid-cols-[2.125rem_fit-content(11rem)_minmax(4rem,1fr)_auto_fit-content(11rem)] rows-narrow:grid-cols-[2.125rem_fit-content(5rem)_minmax(0,1fr)]",
};

const TILE_GRID = {
  spread: "grid-cols-[repeat(auto-fill,minmax(var(--tile-small),1fr))]",
  piles:
    "grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] phone:grid-cols-[repeat(auto-fill,minmax(5rem,1fr))]",
};

const NO_LINES: ReadonlySet<string> = new Set();

/**
 * The Deck List in one of its three views (#878), group by group (#950), each under a heading with its copy count. Lines
 * are drawn in the order given; nothing here sorts them.
 *
 * - Rows (the default): one row per line with a small card image, the quantity, the Edition, one mark per copy and the
 *   line's price;
 * - Spread: one tile per line with its art, the Edition, the quantity and its counts;
 * - Piles: one pile per line with a summary such as "×4 1↻ 1○".
 *
 * Every row, tile and pile opens the line's copy sheet, and Delete or Backspace on it takes one copy off; hovering or
 * focusing it shows the line's −1 and +1, which a row also shows on a phone or touch screen. With `reorder` (#880),
 * dragging one within its group (a row by its grip too, with a finger) or Alt+↑ and Alt+↓ on it moves its line there.
 */
export function DeckListBody({
  groups,
  ...props
}: Omit<GroupProps, "group" | "issueId"> & { groups: readonly DeckGroup[] }) {
  const idBase = useId();
  const issueId = `${idBase}-issue`;
  return (
    <div className="flex flex-col gap-5">
      <span id={issueId} hidden>
        Has a format issue: see the Standard result.
      </span>
      {groups.map((group) => {
        const copies = group.lines.reduce(
          (n, l) => n + props.quantity(l.edition.id),
          0n
        );
        const cards = copies === 1n ? "card" : "cards";
        const headingId = `${idBase}-${group.kind}`;
        return (
          <section key={group.kind} aria-labelledby={headingId}>
            <h3
              id={headingId}
              aria-label={`${group.title}, ${copies} ${cards}`}
              className="m-0 mb-2 flex items-baseline gap-2 text-meta font-semibold text-text-muted"
            >
              {group.title}
              <span className="tabular-nums text-text-subtle">
                <span className="sr-only">, </span>
                {copies}
                <span className="sr-only"> {cards}</span>
              </span>
            </h3>
            <GroupLines {...props} group={group} issueId={issueId} />
          </section>
        );
      })}
    </div>
  );
}

type GroupProps = {
  view: DeckLayout;
  group: DeckGroup;
  /** The line's quantity, with edits still saving. */
  quantity: (editionId: string) => bigint;
  /** Opens the copy sheet; `opener` is the control pressed, for focus return. */
  onOpen: (line: DeckLine, opener: HTMLElement) => void;
  onStep: Step;
  /** Lines (Edition ids) a card-level issue of the Standard result names: each is outlined and marked "!", and its
   * control is described as having a format issue. */
  flagged?: ReadonlySet<string>;
  reorder?: LineReorder;
  /** The element that says what a flagged line's mark means. */
  issueId: string;
};

/** One group's lines, in a list of their own. */
function GroupLines({
  view,
  group: shown,
  quantity,
  onOpen,
  onStep,
  flagged = NO_LINES,
  reorder,
  issueId,
}: GroupProps) {
  const idBase = useId();
  const prices = useContext(RiftboundPrices);
  const { lines } = shown;
  const group = reorderGroup(shown);
  const placeOf = (index: number): Place | undefined =>
    reorder && { reorder, group, index };
  if (view === "rows")
    return (
      <ul
        data-reorder-list={group.key}
        className="@container/deck-rows m-0 list-none p-0"
      >
        {lines.map((l, index) => {
          const q = quantity(l.edition.id);
          const long = q > COUNT_LIMIT;
          const tallyId = `${idBase}-${l.edition.id}`;
          const priceId = `${tallyId}-price`;
          const at = placeOf(index);
          const issue = flagged.has(l.edition.id);
          return (
            <li
              key={l.edition.id}
              {...(at && lineAttributes(group, l.edition.id, "y"))}
              className={`group/line relative grid grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center border border-t-0 border-border bg-surface first:rounded-t-panel first:border-t last:rounded-b-panel hover:bg-surface-raised${
                issue ? " outline -outline-offset-1 outline-danger-border" : ""
              }${
                at
                  ? GRIP_ROW_CLASS +
                    reorderLook(at.reorder.drag, l.edition.id, "y")
                  : ""
              }`}
            >
              {/* The first column is the row's leading edge, which holds the grip that reorders lines (#880). */}
              {at && (
                <span
                  aria-hidden="true"
                  title="Drag to move. Or press Alt+↑ or Alt+↓ on the row."
                  className={GRIP_CLASS}
                  onPointerDown={(event) =>
                    at.reorder.pointerDown(event, group, index, "grip")
                  }
                >
                  ⋮⋮
                </span>
              )}
              <button
                type="button"
                aria-label={`Edit ${l.edition.name} ${l.edition.finish}`}
                aria-describedby={`${tallyId} ${priceId}${issue ? ` ${issueId}` : ""}`}
                {...lineProps(l, onStep, at)}
                onClick={(e) => onOpen(l, e.currentTarget)}
                className={`col-start-2 m-0 box-border grid min-w-0 cursor-pointer items-center gap-x-2.5 gap-y-1 rounded-control border-0 bg-transparent py-1.5 pr-2.5 pl-0 text-left font-sans text-text ${
                  ROW_COLUMNS[long ? "long" : "short"]
                }`}
              >
                <span className="w-8.5 rows-narrow:row-span-2">
                  <Art edition={l.edition} thumb />
                </span>
                <span
                  className={`${long ? "wrap-anywhere" : "whitespace-nowrap"} text-control font-semibold tabular-nums rows-narrow:row-span-2`}
                >
                  {issue && (
                    <span className="mr-1 font-bold text-text-muted">!</span>
                  )}
                  ×{q}
                </span>
                <span className="min-w-0">
                  <span className="block truncate text-body">
                    {l.edition.name}
                  </span>
                  <span className="block truncate text-meta text-text-subtle">
                    {place(l.edition)} · {l.edition.finish}
                  </span>
                </span>
                {/* In a wide Deck List the marks and the price are the row's last two columns; in a narrow one they
                    share the line under the Edition, which leaves the name room. */}
                <span
                  className={`contents rows-narrow:col-start-3 rows-narrow:row-start-2 rows-narrow:flex rows-narrow:items-center rows-narrow:justify-between rows-narrow:gap-2${long ? " rows-narrow:flex-wrap" : ""}`}
                >
                  <span className="min-w-0 wrap-anywhere text-meta tabular-nums">
                    {q <= MARKER_LIMIT ? (
                      <CopyMarkers states={copyStates(l, q)} />
                    ) : (
                      counts(l, q)
                    )}
                  </span>
                  <LinePrice
                    prices={prices}
                    editionId={l.edition.id}
                    quantity={q}
                    id={priceId}
                    className={
                      long
                        ? "min-w-0 wrap-anywhere"
                        : "whitespace-nowrap rows-narrow:shrink-0"
                    }
                  />
                </span>
                <span id={tallyId} className="sr-only">
                  {tallyText(l, q)}
                </span>
              </button>
              <LineSteps
                line={l}
                onStep={onStep}
                place="row"
                className="col-start-3 pr-2"
              />
            </li>
          );
        })}
      </ul>
    );
  return (
    <ul
      data-reorder-list={group.key}
      className={`m-0 grid list-none gap-3 p-0 ${TILE_GRID[view]}`}
    >
      {lines.map((l, index) => {
        const issue = flagged.has(l.edition.id);
        const tallyId = `${idBase}-${l.edition.id}`;
        const describedBy = issue ? `${tallyId} ${issueId}` : tallyId;
        return (
          <li
            key={l.edition.id}
            {...(reorder && lineAttributes(group, l.edition.id, "x"))}
            className={`group/line relative rounded-card border${
              issue ? " border-danger-border" : " border-transparent"
            }${reorder ? reorderLook(reorder.drag, l.edition.id, "x") : ""}`}
          >
            {issue && <IssueMark />}
            {view === "spread" ? (
              <button
                type="button"
                aria-label={`Edit ${l.edition.name} ${l.edition.finish}`}
                aria-describedby={describedBy}
                {...lineProps(l, onStep, placeOf(index))}
                className={`${ROOT} w-full cursor-pointer text-left text-text`}
                onClick={(e) => onOpen(l, e.currentTarget)}
              >
                <Art edition={l.edition} />
                <span className="block p-2 wrap-anywhere text-caption">
                  <strong>{l.edition.name}</strong>
                  <span className="block">
                    {l.edition.set.code} {l.edition.number} · {l.edition.finish}
                  </span>
                  <span className="block">
                    {quantity(l.edition.id)} on Deck List
                  </span>
                  <span className="block">
                    ✓ {l.inDeck} · ↻ {l.elsewhere} · ○ {l.notOwned}
                  </span>
                </span>
                <span id={tallyId} className="sr-only">
                  {tallyText(l, quantity(l.edition.id))}
                </span>
              </button>
            ) : (
              <Pile
                line={l}
                quantity={quantity(l.edition.id)}
                tallyId={tallyId}
                describedBy={describedBy}
                onOpen={(opener) => onOpen(l, opener)}
                onStep={onStep}
                place={placeOf(index)}
              />
            )}
            <LineSteps
              line={l}
              onStep={onStep}
              place="over"
              className="absolute left-1 top-1 z-1 rounded-control bg-surface-raised p-1"
            />
          </li>
        );
      })}
    </ul>
  );
}

/** The surplus cards, drawn as the Deck List's own view draws its lines: one row, tile or pile per card, each opening Put
 * Away for that card. */
export function SurplusCards({
  cards,
  view,
  onPutAway,
}: {
  cards: readonly SurplusCard[];
  view: DeckLayout;
  onPutAway: OpenPutAway;
}) {
  const control = (card: SurplusCard) => ({
    type: "button" as const,
    "aria-label": surplusPileLabel(card),
    onClick: () => onPutAway([card.editionId]),
  });
  const art = (card: SurplusCard, thumb = false) => (
    <Art edition={{ name: card.name, art: card.imageUrl }} thumb={thumb} />
  );
  if (view === "rows")
    return (
      <ul className="m-0 list-none p-0">
        {cards.map((card) => (
          <li
            key={card.editionId}
            className="border border-t-0 border-border bg-surface first:rounded-t-panel first:border-t last:rounded-b-panel hover:bg-surface-raised"
          >
            <button
              {...control(card)}
              className="m-0 box-border grid w-full cursor-pointer grid-cols-[2.125rem_minmax(2.25rem,auto)_minmax(0,1fr)] items-center gap-x-2.5 rounded-control border-0 bg-transparent py-1.5 pr-2.5 pl-3.5 text-left font-sans text-text"
            >
              {art(card, true)}
              <span className="whitespace-nowrap text-control font-semibold tabular-nums">
                ×{card.quantity.toString()}
              </span>
              <span className="min-w-0">
                <span className="block truncate text-body">{card.name}</span>
                <span className="block truncate text-meta text-text-subtle">
                  {card.edition}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    );
  return (
    <ul className={`m-0 grid list-none gap-3 p-0 ${TILE_GRID[view]}`}>
      {cards.map((card) => (
        <li key={card.editionId} className="min-w-0">
          {view === "spread" ? (
            <button
              {...control(card)}
              className={`${ROOT} w-full cursor-pointer text-left text-text`}
            >
              {art(card)}
              <span className="block p-2 text-caption">
                <strong>{card.name}</strong>
                <span className="block">{card.edition}</span>
                <span className="block">
                  {card.quantity.toString()} surplus
                </span>
              </span>
            </button>
          ) : (
            <button
              {...control(card)}
              className="m-0 box-border flex w-full cursor-pointer flex-col gap-1 rounded-card border-0 bg-transparent p-0 text-left font-sans text-text"
            >
              <PileArt copies={card.quantity}>{art(card)}</PileArt>
              <span className="text-meta font-semibold tabular-nums">
                ×{card.quantity.toString()}
              </span>
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

/** "×4 1↻ 1○" in parts: the copies, then those owned elsewhere and not owned. */
function pileParts(line: DeckLine, quantity: bigint): string[] {
  const [, away, missing] = tally(line, quantity);
  return [
    `×${quantity}`,
    ...(away ? [`${away}↻`] : []),
    ...(missing ? [`${missing}○`] : []),
  ];
}

/** The line's copies in this Deck, owned elsewhere and not owned. The read's counts can be a change behind the line's
 * quantity (an edit not yet read back), so they are fitted to it: never more copies in a state than the line has left. */
function tally(line: DeckLine, quantity: bigint): [bigint, bigint, bigint] {
  const inDeck = BigInt(line.inDeck);
  const elsewhere = BigInt(line.elsewhere);
  const here = inDeck < quantity ? inDeck : quantity;
  const left = quantity - here;
  const away = elsewhere < left ? elsewhere : left;
  return [here, away, left - away];
}

/** "5 copies, 1 in this Deck, 2 owned elsewhere, 2 not owned": what a row's or pile's marks say, for a screen reader. */
export function tallyText(line: DeckLine, quantity: bigint): string {
  const [here, away, missing] = tally(line, quantity);
  return [
    `${quantity} ${quantity === 1n ? "copy" : "copies"}`,
    ...(here ? [`${here} in this Deck`] : []),
    ...(away ? [`${away} owned elsewhere`] : []),
    ...(missing ? [`${missing} not owned`] : []),
  ].join(", ");
}

/** A line's place in its group, for reordering it (#880). */
type Place = { reorder: LineReorder; group: ReorderGroup; index: number };

/** Delete or Backspace on a line's row, tile or pile takes one copy off, as its −1 does. At `place`, a press on it may
 * become a drag to another place, and Alt+↑ and Alt+↓ move its line one place. */
function lineProps(line: DeckLine, onStep: Step, place?: Place) {
  return {
    "aria-keyshortcuts": place
      ? `Delete Backspace ${REORDER_KEYS}`
      : "Delete Backspace",
    onKeyDown: (event: KeyboardEvent<HTMLElement>) => {
      if (place?.reorder.keyDown(event, place.group, place.index)) return;
      if (event.key !== "Delete" && event.key !== "Backspace") return;
      event.preventDefault();
      onStep(line, -1n, event.currentTarget);
    },
    onPointerDown: (event: PointerEvent<HTMLElement>) =>
      place?.reorder.pointerDown(event, place.group, place.index, "line"),
  };
}

type Step = (line: DeckLine, delta: bigint, control: HTMLElement) => void;

/** "8✓ 4↻ 2○": a long line's copies in figures. */
function counts(line: DeckLine, quantity: bigint): string {
  const [here, away, missing] = tally(line, quantity);
  return [here && `${here}✓`, away && `${away}↻`, missing && `${missing}○`]
    .filter(Boolean)
    .join(" ");
}

/** One pile per line: the art over the edges of the copies under it, and the summary. One button, so a phone's 44 px
 * tap area is the whole pile. */
function Pile({
  line,
  quantity,
  tallyId,
  describedBy,
  onOpen,
  onStep,
  place,
}: {
  line: DeckLine;
  quantity: bigint;
  tallyId: string;
  describedBy: string;
  onOpen: (opener: HTMLElement) => void;
  onStep: Step;
  place?: Place;
}) {
  return (
    <button
      type="button"
      aria-label={`Edit ${line.edition.name} ${line.edition.finish}`}
      aria-describedby={describedBy}
      {...lineProps(line, onStep, place)}
      onClick={(e) => onOpen(e.currentTarget)}
      className="m-0 box-border flex w-full cursor-pointer flex-col gap-1 rounded-card border-0 bg-transparent p-0 text-left font-sans text-text"
    >
      <PileArt copies={quantity}>
        <Art edition={line.edition} />
      </PileArt>
      <span className="flex flex-wrap gap-x-1 text-meta font-semibold tabular-nums">
        {pileParts(line, quantity).map((part) => (
          <span key={part} className="wrap-anywhere">
            {part}
          </span>
        ))}
      </span>
      <span id={tallyId} className="sr-only">
        {tallyText(line, quantity)}
      </span>
    </button>
  );
}

/** A line's −1 and +1, shown as `lineStepsClass` says: in a row's last column, or over a tile's or pile's art. */
function LineSteps({
  line,
  onStep,
  place,
  className,
}: {
  line: DeckLine;
  onStep: Step;
  place: LineStepsPlace;
  /** Where the pair is placed. */
  className: string;
}) {
  return (
    <span className={`${lineStepsClass(place)} ${className}`}>
      {([-1n, 1n] as const).map((delta) => (
        <button
          key={delta}
          type="button"
          aria-label={`${delta < 0n ? "Remove" : "Add"} one ${line.edition.name} ${line.edition.finish}`}
          className={lineStepClass(place)}
          onClick={(event) => onStep(line, delta, event.currentTarget)}
        >
          <Icon icon={delta < 0n ? Minus : Plus} />
        </button>
      ))}
    </span>
  );
}
