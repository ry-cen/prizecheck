import { useEffect, useId, useRef, useState } from "react";
import { Button } from "../ui/Button";
import { FIELD_LABEL } from "../ui/control";
import { useOverlayScrollbars } from "../ui/overlayScrollPolicy";
import { Segmented } from "../ui/Segmented";
import { Select } from "../ui/Select";
import {
  SORT_OPTIONS,
  type DisplayPrefs,
  type GalleryLayout,
  type GallerySort,
} from "./galleryModel";

/** Every select here also carries aria-label: a name taken from a wrapping label would end with the selected option
 * ("Sort Name A–Z"), and the specs find each select by its exact name. */
export function SortControl({
  sort,
  onChange,
}: {
  sort: GallerySort;
  onChange: (next: GallerySort) => void;
}) {
  return (
    <Select
      label="Sort"
      aria-label="Sort"
      value={sort}
      onChange={(event) => onChange(event.target.value as GallerySort)}
    >
      {SORT_OPTIONS.map((option) => (
        <option key={option.value} value={option.value}>
          {option.label}
        </option>
      ))}
    </Select>
  );
}

const LAYOUT_OPTIONS: readonly { value: GalleryLayout; label: string }[] = [
  { value: "spread", label: "Spread" },
  { value: "piles", label: "Piles" },
];

/** Layout (#999), card size, Names and Prices (ticket 111). Names and Prices are toggle buttons (aria-pressed). A game with no prices
 * passes `prices={false}` and gets no Prices toggle. */
export function DisplayControls({
  display,
  onChange,
  prices = true,
}: {
  display: DisplayPrefs;
  onChange: (next: DisplayPrefs) => void;
  prices?: boolean;
}) {
  const layoutLabel = useId();
  const rail = useOverlayScrollbars();
  return (
    <>
      {/* With a mouse the Segmented row keeps room for a scroll rail it never needs here. */}
      <div
        className={`${FIELD_LABEL} ${rail ? "-mb-(--scroll-rail-size)" : ""}`}
      >
        <span id={layoutLabel}>Layout</span>
        <Segmented
          mode="choice"
          label="Layout"
          labelledBy={layoutLabel}
          options={LAYOUT_OPTIONS}
          value={display.layout}
          onChange={(layout) => onChange({ ...display, layout })}
        />
      </div>
      <Select
        label="Card Size"
        aria-label="Card Size"
        value={display.size}
        onChange={(event) =>
          onChange({
            ...display,
            size: event.target.value === "medium" ? "medium" : "small",
          })
        }
      >
        <option value="small">Small</option>
        <option value="medium">Medium</option>
      </Select>
      <Button
        className="w-full"
        aria-pressed={display.names}
        onClick={() => onChange({ ...display, names: !display.names })}
      >
        Names
      </Button>
      {prices && (
        <Button
          className="w-full"
          aria-pressed={display.prices}
          onClick={() => onChange({ ...display, prices: !display.prices })}
        >
          Prices
        </Button>
      )}
    </>
  );
}

/** The toolbar's View button (#896): Sort and the display choices stay folded until asked for. The panel opens over
 * the page from the button's right edge, so place the button at the right of its row. Escape closes it and gives
 * focus back to the button; a press or focus outside closes it too. */
export function ViewButton({
  sort,
  onSortChange,
  display,
  onDisplayChange,
  prices = true,
}: {
  sort: GallerySort;
  onSortChange: (next: GallerySort) => void;
  display: DisplayPrefs;
  onDisplayChange: (next: DisplayPrefs) => void;
  prices?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const wrapper = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (!wrapper.current?.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);
  return (
    <div
      ref={wrapper}
      className="relative"
      onKeyDown={(event) => {
        if (!open || event.key !== "Escape") return;
        // Taken here, so document-level Escape handlers (Collection's selection) leave it alone.
        event.preventDefault();
        setOpen(false);
        toggle.current?.focus();
      }}
      onBlur={(event) => {
        const next = event.relatedTarget;
        if (next && !event.currentTarget.contains(next)) setOpen(false);
      }}
    >
      <Button
        ref={toggle}
        aria-expanded={open}
        aria-controls={panelId}
        onClick={(event) => {
          // WebKit doesn't focus a clicked button, and Escape must reach the panel.
          event.currentTarget.focus();
          setOpen((shown) => !shown);
        }}
      >
        View
      </Button>
      <div
        id={panelId}
        hidden={!open}
        className="absolute top-full right-0 z-(--layer-panel) mt-1"
      >
        {open && (
          <div
            role="group"
            aria-label="View"
            className="box-border flex w-56 flex-col gap-3 rounded-panel border border-border-strong bg-surface-raised p-3"
          >
            <SortControl sort={sort} onChange={onSortChange} />
            <DisplayControls
              display={display}
              onChange={onDisplayChange}
              prices={prices}
            />
          </div>
        )}
      </div>
    </div>
  );
}
