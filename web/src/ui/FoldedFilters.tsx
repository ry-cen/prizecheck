import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type Ref,
} from "react";
import { Button } from "./Button";
import { PickerChip, RadioChips, RemoveChip, type ChoiceOption } from "./Chip";
import {
  RangeSlider,
  isOpen,
  type Limits,
  type RangeValue,
} from "./RangeSlider";
import { ScrollArea } from "./ScrollArea";
import { SelectBox } from "./Select";

type Shared = {
  /** The row's label in the panel ("Show", "Format"); also its key, so unique among the filters. */
  label: string;
  value: string;
  /** The value the filter is off at (All, Any). Off shows no chip under the search; a chip's × comes back to it. */
  off: string;
  onChange: (value: string) => void;
  /** Only a RangeFilter has one, which tells the kinds apart. */
  range?: undefined;
};
/** A short list: a row of chips with exactly one chosen, `off` among them. */
export type ChoiceFilter = Shared & { options: readonly ChoiceOption[] };
/** A long list (Riftbound's sets): one chip naming the choice, which opens the caller's picker dialog. */
export type PickerFilter = Shared & {
  /** The chosen value's name, or "Any set" while off; kept by the caller, so it shows when the list can't be read. */
  chosen: string;
  pick: () => void;
  /** The picker chip, for the dialog to give focus back to. */
  pickerRef: Ref<HTMLButtonElement>;
};
/** A long list the platform's own picker handles (Collection's sets): a select, `off` among its options. */
export type SelectFilter = Shared & {
  options: readonly ChoiceOption[];
  select: true;
};
/** A slider with a low and a high handle (Riftbound's costs), off while both ends are open. */
export type RangeFilter = {
  label: string;
  /** How far the handles reach; null while unknown, which leaves the row out of the panel. */
  limits: Limits | null;
  range: RangeValue;
  onChange: (range: RangeValue) => void;
};
/** One filter in the Filters panel. */
export type FoldedFilter =
  ChoiceFilter | PickerFilter | SelectFilter | RangeFilter;

/** "Energy Cost 2–5", "Energy Cost 2+" or "Energy Cost up to 5". */
function rangeName({ label, range: { min, max } }: RangeFilter): string {
  if (min === null) return `${label} up to ${max}`;
  if (max === null) return `${label} ${min}+`;
  return `${label} ${min === max ? min : `${min}–${max}`}`;
}

/** The name a filter that is on shows under the search, or null while it is off. */
function onName(filter: FoldedFilter): string | null {
  if (filter.range) return isOpen(filter.range) ? null : rangeName(filter);
  if (filter.value === filter.off) return null;
  if ("chosen" in filter) return filter.chosen;
  return filter.options.find((o) => o.value === filter.value)?.label ?? null;
}

function turnOff(filter: FoldedFilter) {
  if (filter.range) filter.onChange({ min: null, max: null });
  else filter.onChange(filter.off);
}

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
  notice,
  onClear,
  open: held,
  onOpen,
}: {
  search: ReactNode;
  filters: readonly FoldedFilter[];
  /** Shown at the top of the panel: why some filters are missing. */
  notice?: ReactNode;
  /** Adds Clear Filters to the panel, which turns every filter off at once. */
  onClear?: () => void;
  /** Whether the panel is open, for a caller that brings it back as it was; without it the panel starts closed. */
  open?: boolean;
  onOpen?: (open: boolean) => void;
}) {
  const [own, setOwn] = useState(false);
  const open = held ?? own;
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
    const label = onName(filter);
    return label === null ? [] : [{ filter, label }];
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
          onClick={() => (onOpen ?? setOwn)(!open)}
        >
          Filters
          <ActiveCount count={on.length} />
        </Button>
      </div>
      {/* Pinned with the search, the panel scrolls on its own past half the screen, so it never pushes the cards (or
        its own last row) off a short screen. */}
      <div id={panelId} hidden={!open}>
        <ScrollArea
          className="max-h-[50dvh] rounded-control border border-border bg-bg"
          viewportClassName="flex flex-col gap-3 p-3 overscroll-contain phone:gap-2"
        >
          {notice}
          {filters.map((filter) => (
            <FilterRow key={filter.label} filter={filter} />
          ))}
          {onClear && (
            <Button
              className="self-start phone:self-stretch"
              disabled={!on.length}
              onClick={() => {
                onClear();
                // The button is disabled once nothing is on, which would drop focus to the page.
                toggle.current?.focus();
              }}
            >
              Clear Filters
            </Button>
          )}
        </ScrollArea>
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
                  turnOff(filter);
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
  if (filter.range && !filter.limits) return null;
  return (
    <div className="flex min-w-0 flex-col gap-1 phone:gap-0">
      <p
        id={labelId}
        className="m-0 text-micro font-semibold tracking-[1.7px] text-text-subtle uppercase"
      >
        {filter.label}
      </p>
      {filter.range ? (
        filter.limits && (
          <div role="group" aria-labelledby={labelId}>
            <RangeSlider
              label={filter.label}
              limits={filter.limits}
              value={filter.range}
              onChange={filter.onChange}
            />
          </div>
        )
      ) : "chosen" in filter ? (
        <div role="group" aria-labelledby={labelId}>
          <PickerChip
            active={filter.value !== filter.off}
            buttonRef={filter.pickerRef}
            onClick={filter.pick}
          >
            {filter.chosen}
          </PickerChip>
        </div>
      ) : "select" in filter ? (
        <div className="max-w-80">
          <SelectBox
            aria-label={filter.label}
            value={filter.value}
            onChange={(event) => filter.onChange(event.target.value)}
          >
            {filter.options.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </SelectBox>
        </div>
      ) : (
        <RadioChips
          labelledBy={labelId}
          options={filter.options}
          value={filter.value}
          onChange={filter.onChange}
        />
      )}
    </div>
  );
}
