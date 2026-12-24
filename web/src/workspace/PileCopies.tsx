import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
} from "react";
import { Button } from "../ui/Button";
import { CopyTile } from "../ui/CopyTile";
import {
  isTileSelected,
  type SelectableHolding,
  type Selection,
} from "./selectionModel";

/** Copies drawn at first and by each Show More Copies: a Holding can hold thousands. */
const STEP = 24;

const copiesText = (count: number) =>
  `${count} ${count === 1 ? "Copy" : "Copies"}`;

/** A pile's copies in its card sheet (#999): each toggles its place in the page's one selection, so the choice stays
 * after the sheet closes. Move and Remove act on this pile's selected copies alone. Key it by the Holding. */
export function PileCopies<H extends SelectableHolding>({
  holding,
  quantity,
  selected,
  onSelect,
  tile,
  onMove,
  onRemove,
  disabled,
}: {
  holding: H;
  /** The Holding's quantity as shown. */
  quantity: string;
  selected: Selection;
  /** `useSelection`'s setCopies. */
  onSelect: (
    holding: H,
    ordinal: number,
    copies: number,
    selected: boolean
  ) => void;
  /** One copy's tile: its art and names. */
  tile: (
    ordinal: number
  ) => Omit<ComponentProps<typeof CopyTile>, "names" | "selected" | "onClick">;
  /** Leave out what the pile's copies can't do. */
  onMove?: (opener: HTMLButtonElement) => void;
  onRemove?: (opener: HTMLButtonElement) => void;
  disabled?: boolean;
}) {
  const headingId = useId();
  const grid = useRef<HTMLUListElement>(null);
  const [drawn, setDrawn] = useState(STEP);
  const count = selected.get(holding.key)?.count ?? 0;
  const shown = Math.min(drawn, holding.copies);
  // Focus goes on to the first copy Show More Copies added, since the button moves or leaves.
  useLayoutEffect(() => {
    if (drawn > STEP)
      grid.current?.children[drawn - STEP]?.querySelector("button")?.focus();
  }, [drawn]);
  return (
    <section aria-labelledby={headingId} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h3 id={headingId} className="m-0 text-body font-semibold tabular-nums">
          {count} of {quantity} selected
        </h3>
        <div className="flex gap-2">
          <Button onClick={() => onSelect(holding, 0, holding.copies, true)}>
            Select All
          </Button>
          <Button onClick={() => onSelect(holding, 0, holding.copies, false)}>
            Clear
          </Button>
        </div>
      </div>
      <ul
        ref={grid}
        className="m-0 grid list-none grid-cols-[repeat(auto-fill,minmax(4.5rem,1fr))] gap-4 p-0"
      >
        {Array.from({ length: shown }, (_, ordinal) => {
          const picked = isTileSelected(selected, holding.key, ordinal);
          const { className, ...copy } = tile(ordinal);
          return (
            <li key={ordinal} className="min-w-0">
              <CopyTile
                {...copy}
                // Focus scrolls the copy clear of the actions below.
                className={`w-full scroll-mb-32 ${className ?? ""}`}
                names={false}
                selected={picked}
                onClick={() => onSelect(holding, ordinal, 1, !picked)}
              />
            </li>
          );
        })}
      </ul>
      {shown < holding.copies && (
        <Button
          className="self-start"
          onClick={() => setDrawn((previous) => previous + STEP)}
        >
          Show More Copies
        </Button>
      )}
      {/* Under the copies, so a label that grows never moves the copy just pressed; in reach while many copies scroll. */}
      {(onMove || onRemove) && (
        <div className="sticky bottom-0 z-1 flex flex-wrap items-center gap-2 bg-surface py-2">
          {onMove && (
            <Button
              disabled={disabled || count === 0}
              onClick={(event) => onMove(event.currentTarget)}
            >
              {count ? `Move ${copiesText(count)}…` : "Move…"}
            </Button>
          )}
          {onRemove && (
            <Button
              disabled={disabled || count === 0}
              onClick={(event) => onRemove(event.currentTarget)}
            >
              {count ? `Remove ${copiesText(count)}…` : "Remove…"}
            </Button>
          )}
          {count === 0 && (
            <span className="text-meta text-text-muted">
              Choose copies first.
            </span>
          )}
        </div>
      )}
    </section>
  );
}
