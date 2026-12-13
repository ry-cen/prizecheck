import { Minus, Plus } from "lucide-react";
import { Icon } from "../../ui/Icon";
import { ART, CopyMarkers, ROOT, type CopyState } from "../../ui/CopyTile";
import { place, type Edition } from "./catalog";
import type { DeckLine } from "./decks";
import type { DeckLayout } from "./navigation";

/** An Edition's artwork, or words saying it is unavailable. */
export function Art({ edition }: { edition: Edition }) {
  return (
    <span className={`${ART} relative block`}>
      {edition.art ? (
        <img
          src={edition.art}
          alt=""
          className="h-full w-full object-contain"
        />
      ) : (
        <span
          aria-label={`Artwork unavailable for ${edition.name}`}
          className="flex h-full items-center justify-center p-2 text-caption text-text-muted"
        >
          Artwork unavailable
        </span>
      )}
    </span>
  );
}

/**
 * Each copy's state for a line of `quantity` copies: the first in this Deck, then those owned elsewhere, then the rest
 * not owned. The read's counts can be a change behind the line's quantity (an edit not yet read back), so they are
 * fitted to it: never more copies in a state than the line has left.
 */
export function copyStates(
  quantity: number,
  inDeck: number,
  elsewhere: number
): CopyState[] {
  const here = Math.min(inDeck, quantity);
  const away = Math.min(elsewhere, quantity - here);
  return Array.from({ length: quantity }, (_, index) =>
    index < here ? "here" : index < here + away ? "elsewhere" : "missing"
  );
}

/** Rows draw a line's copies as marks up to this many; a longer line gives its counts in figures. */
const MARKER_LIMIT = 12;

/**
 * The Deck List in one of its three views (#878), in the order the lines are given; nothing here sorts them.
 *
 * - Rows (the default): one row per line with a small card image, the quantity, the Edition and one mark per copy;
 * - Spread: one tile per line with its art, the Edition, the quantity and its counts;
 * - Piles: one pile per line with a summary such as "×4 1↻ 1○".
 *
 * Every row, tile and pile opens the line's copy sheet; hovering or focusing it shows the line's −1 and +1.
 */
export function DeckListBody({
  view,
  lines,
  quantity,
  onOpen,
  onStep,
}: {
  view: DeckLayout;
  lines: readonly DeckLine[];
  /** The line's quantity, with edits still saving. */
  quantity: (editionId: string) => number;
  /** Opens the copy sheet; `opener` is the control pressed, for focus return. */
  onOpen: (line: DeckLine, opener: HTMLElement) => void;
  onStep: (line: DeckLine, delta: number, control: HTMLElement) => void;
}) {
  if (view === "rows")
    return (
      <ul className="m-0 list-none p-0">
        {lines.map((l) => {
          const q = quantity(l.edition.id);
          return (
            <li
              key={l.edition.id}
              className="group/line grid grid-cols-[0.875rem_minmax(0,1fr)_auto] items-center border border-t-0 border-border bg-surface first:rounded-t-panel first:border-t last:rounded-b-panel hover:bg-surface-raised"
            >
              {/* The first column is the row's leading edge, left empty for the drag grip that reorders lines (#880). */}
              <button
                type="button"
                aria-label={`Edit ${l.edition.name} ${l.edition.finish}`}
                onClick={(e) => onOpen(l, e.currentTarget)}
                className="col-start-2 m-0 box-border grid min-w-0 cursor-pointer grid-cols-[2.125rem_2.25rem_minmax(0,1fr)_auto] items-center gap-x-2.5 gap-y-1 rounded-control border-0 bg-transparent py-1.5 pr-2.5 pl-0 text-left font-sans text-text phone:grid-cols-[2.125rem_2.25rem_minmax(0,1fr)]"
              >
                <span className="w-8.5 phone:row-span-2">
                  <Art edition={l.edition} />
                </span>
                <span className="whitespace-nowrap text-control font-semibold tabular-nums phone:row-span-2">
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
                <span className="min-w-0 text-meta tabular-nums phone:col-start-3 phone:row-start-2">
                  {q <= MARKER_LIMIT ? (
                    <CopyMarkers
                      states={copyStates(q, l.inDeck, l.elsewhere)}
                    />
                  ) : (
                    counts(l, q)
                  )}
                </span>
              </button>
              <LineSteps
                line={l}
                onStep={onStep}
                className="col-start-3 pr-2"
              />
            </li>
          );
        })}
      </ul>
    );
  return (
    <ul
      className={`m-0 grid list-none gap-3 p-0 ${
        view === "spread"
          ? "grid-cols-[repeat(auto-fill,minmax(var(--tile-small),1fr))]"
          : "grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] phone:grid-cols-[repeat(auto-fill,minmax(5rem,1fr))]"
      }`}
    >
      {lines.map((l) => (
        <li key={l.edition.id} className="group/line relative">
          {view === "spread" ? (
            <button
              aria-label={`Edit ${l.edition.name} ${l.edition.finish}`}
              className={`${ROOT} w-full cursor-pointer text-left text-text`}
              onClick={(e) => onOpen(l, e.currentTarget)}
            >
              <Art edition={l.edition} />
              <span className="block p-2 text-caption">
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
            </button>
          ) : (
            <Pile
              line={l}
              quantity={quantity(l.edition.id)}
              onOpen={(opener) => onOpen(l, opener)}
            />
          )}
          <LineSteps
            line={l}
            onStep={onStep}
            className="absolute left-1 top-1 z-1 rounded-control bg-surface-raised p-1"
          />
        </li>
      ))}
    </ul>
  );
}

/** "×4 1↻ 1○" in parts: the copies, then those owned elsewhere and not owned, each drawn whole. */
function pileParts(line: DeckLine, quantity: number): string[] {
  const [, away, missing] = tally(line, quantity);
  return [
    `×${quantity}`,
    ...(away ? [`${away}↻`] : []),
    ...(missing ? [`${missing}○`] : []),
  ];
}

/** The line's copies in this Deck, owned elsewhere and not owned, fitted to its quantity. */
function tally(line: DeckLine, quantity: number): [number, number, number] {
  const states = copyStates(quantity, line.inDeck, line.elsewhere);
  const count = (state: CopyState) =>
    states.filter((each) => each === state).length;
  return [count("here"), count("elsewhere"), count("missing")];
}

/** "8✓ 4↻ 2○": a long line's copies in figures. */
function counts(line: DeckLine, quantity: number): string {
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
  onOpen,
}: {
  line: DeckLine;
  quantity: number;
  onOpen: (opener: HTMLElement) => void;
}) {
  return (
    <button
      type="button"
      aria-label={`Edit ${line.edition.name} ${line.edition.finish}`}
      onClick={(e) => onOpen(e.currentTarget)}
      className="m-0 box-border flex w-full cursor-pointer flex-col gap-1 rounded-card border-0 bg-transparent p-0 text-left font-sans text-text"
    >
      <span aria-hidden="true" className="relative block pb-2 pr-2">
        {quantity > 2 && (
          <span className="absolute bottom-0 left-2 right-0 top-2 rounded-card border border-border-strong bg-surface-raised" />
        )}
        {quantity > 1 && (
          <span className="absolute bottom-1 left-1 right-1 top-1 rounded-card border border-border-strong bg-surface-raised" />
        )}
        <Art edition={line.edition} />
      </span>
      <span className="flex flex-wrap gap-x-1 text-meta font-semibold tabular-nums">
        {pileParts(line, quantity).map((part) => (
          <span key={part} className="whitespace-nowrap">
            {part}
          </span>
        ))}
      </span>
    </button>
  );
}

/** A line's −1 and +1, shown while its row, tile or pile (the `group/line` around it) is hovered or holds focus.
 * Opacity keeps the pair in keyboard order after the line's control; focus-within reveals it before a Tab reaches it. A
 * phone has no hover: the copy sheet's −1 and +1 serve it. */
function LineSteps({
  line,
  onStep,
  className,
}: {
  line: DeckLine;
  onStep: (line: DeckLine, delta: number, control: HTMLElement) => void;
  /** Where the pair sits. */
  className: string;
}) {
  return (
    <span
      className={`pointer-events-none flex gap-1 opacity-0 group-hover/line:pointer-events-auto group-hover/line:opacity-100 group-focus-within/line:pointer-events-auto group-focus-within/line:opacity-100 phone:hidden [@media(hover:none)]:hidden ${className}`}
    >
      {([-1, 1] as const).map((delta) => (
        <button
          key={delta}
          type="button"
          aria-label={`${delta < 0 ? "Remove" : "Add"} one ${line.edition.name} ${line.edition.finish}`}
          className="m-0 inline-flex size-quick cursor-pointer items-center justify-center rounded-control border border-border-strong bg-surface-raised p-0 text-text hover:border-control-outline hover:bg-surface-selected"
          onClick={(event) => onStep(line, delta, event.currentTarget)}
        >
          <Icon icon={delta < 0 ? Minus : Plus} />
        </button>
      ))}
    </span>
  );
}
