import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { Button } from "./Button";
import { Chip, RemoveChip } from "./Chip";

/** One filter in the Filters panel: a labelled row of chips with at most one chosen. */
export type FoldedFilter = {
  /** The row's label in the panel ("Show", "Format"); also its key, so unique among the filters. */
  label: string;
  options: readonly { value: string; label: string }[];
  value: string;
  /** The value the filter is off at (All, Any, or no option at all). Off shows no chip under the search, and
   * pressing the chosen chip again comes back to it. */
  off: string;
  onChange: (value: string) => void;
};

const SHOW = [
  { value: "owned", label: "Owned" },
  { value: "all", label: "All" },
] as const;

/** Show: Owned (only cards the collector holds a copy of) or All, off at All. The same in every game's Library. */
export function showFilter(
  owned: boolean,
  onChange: (owned: boolean) => void
): FoldedFilter {
  return {
    label: "Show",
    options: SHOW,
    value: owned ? "owned" : "all",
    off: "all",
    onChange: (value) => onChange(value === "owned"),
  };
}

/** The visible active-filter count. The control's accessible name carries it too ("Filters, 2 active"),
 * set through aria-label because the badge's box would otherwise add a space ("Filters , 2 active"). */
export function ActiveCount({ count }: { count: number }) {
  if (!count) return null;
  return (
    <span
      className="box-border inline-block h-4.5 min-w-4.5 rounded-round bg-accent px-1 text-center text-micro leading-4.5 font-bold text-on-accent tabular-nums"
      aria-hidden="true"
    >
      {count}
    </span>
  );
}

/**
 * A search box with a Filters button beside it (#876). The button counts the filters that are on and opens a panel
 * with every filter's chips; while the panel is closed, each filter that is on shows as a chip under the search, and
 * its × turns it off. So only the search and the button show until the collector asks for more. Focus moves from a
 * removed chip to the chip now in its place, or the one before it, or the Filters button when none is left.
 */
export function FoldedFilters({
  search,
  filters,
}: {
  search: ReactNode;
  filters: readonly FoldedFilter[];
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const toggle = useRef<HTMLButtonElement>(null);
  const chips = useRef<HTMLUListElement>(null);
  // The place of a chip just removed, whose focus goes on once the chips render without it.
  const removed = useRef<number | null>(null);
  useLayoutEffect(() => {
    const place = removed.current;
    if (place === null) return;
    removed.current = null;
    const left = chips.current?.querySelectorAll("button") ?? [];
    (left[Math.min(place, left.length - 1)] ?? toggle.current)?.focus();
  });
  const on = filters.flatMap((filter) => {
    const option =
      filter.value === filter.off
        ? undefined
        : filter.options.find((o) => o.value === filter.value);
    return option ? [{ filter, label: option.label }] : [];
  });
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 items-center gap-2">
        <div className="min-w-0 flex-1">{search}</div>
        <Button
          ref={toggle}
          className="shrink-0"
          aria-expanded={open}
          aria-controls={panelId}
          aria-label={on.length ? `Filters, ${on.length} active` : undefined}
          onClick={() => setOpen((shown) => !shown)}
        >
          Filters
          <ActiveCount count={on.length} />
        </Button>
      </div>
      <div
        id={panelId}
        hidden={!open}
        className="flex min-w-0 flex-col gap-3 rounded-control border border-border bg-bg p-3 phone:gap-2"
      >
        {filters.map((filter) => (
          <FilterRow key={filter.label} filter={filter} />
        ))}
      </div>
      {!open && on.length > 0 && (
        <ul
          ref={chips}
          aria-label="Filters on"
          className="m-0 flex min-w-0 list-none flex-wrap items-center gap-x-1.5 gap-y-1 p-0 phone:gap-y-0"
        >
          {on.map(({ filter, label }, place) => (
            <li key={filter.label}>
              <RemoveChip
                onRemove={() => {
                  removed.current = place;
                  filter.onChange(filter.off);
                }}
              >
                {label}
              </RemoveChip>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function FilterRow({ filter }: { filter: FoldedFilter }) {
  const labelId = useId();
  return (
    <div
      role="group"
      aria-labelledby={labelId}
      className="flex min-w-0 flex-col gap-1 phone:gap-0"
    >
      <p
        id={labelId}
        className="m-0 text-micro font-semibold tracking-[1.7px] text-text-subtle uppercase"
      >
        {filter.label}
      </p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1 phone:gap-y-0">
        {filter.options.map((option) => (
          <Chip
            key={option.value}
            selected={filter.value === option.value}
            onChange={(selected) =>
              filter.onChange(selected ? option.value : filter.off)
            }
          >
            {option.label}
          </Chip>
        ))}
      </div>
    </div>
  );
}
