import React from "react";
import { Button } from "../ui/Button";
import { Select, SelectBox } from "../ui/Select";
import {
  SORT_OPTIONS,
  type DisplayPrefs,
  type GallerySort,
} from "./galleryModel";

/** A select with its label beside it, for the one-line desktop toolbar: the kit's control box (ui/control.ts)
 * at its own width. Every select here also carries aria-label: a name taken from a wrapping label would end
 * with the selected option ("Sort Name A–Z"), and the specs find each select by its exact name. */
const INLINE_FIELD =
  "inline-flex items-center gap-2 text-meta font-medium text-text-muted";
const INLINE_SELECT =
  "box-border m-0 h-control min-w-0 cursor-pointer appearance-none rounded-control border border-control-outline bg-bg pl-2 pr-7 font-sans text-control text-text phone:h-control-phone";

export function SortControl({
  sort,
  onChange,
  stacked = false,
}: {
  sort: GallerySort;
  onChange: (next: GallerySort) => void;
  stacked?: boolean;
}) {
  const options = SORT_OPTIONS.map((option) => (
    <option key={option.value} value={option.value}>
      {option.label}
    </option>
  ));
  const change = (event: React.ChangeEvent<HTMLSelectElement>) =>
    onChange(event.target.value as GallerySort);
  if (stacked)
    return (
      <Select label="Sort" aria-label="Sort" value={sort} onChange={change}>
        {options}
      </Select>
    );
  return (
    <label className={INLINE_FIELD}>
      <span>Sort</span>
      <SelectBox
        className={INLINE_SELECT}
        aria-label="Sort"
        value={sort}
        onChange={change}
      >
        {options}
      </SelectBox>
    </label>
  );
}

/** Card size, Names and Prices (ticket 111). Names and Prices are toggle buttons (aria-pressed). A game with no prices
 * passes `prices={false}` and gets no Prices toggle. */
export function DisplayControls({
  display,
  onChange,
  stacked = false,
  prices = true,
}: {
  display: DisplayPrefs;
  onChange: (next: DisplayPrefs) => void;
  stacked?: boolean;
  prices?: boolean;
}) {
  const sizes = (
    <>
      <option value="small">Small</option>
      <option value="medium">Medium</option>
    </>
  );
  const changeSize = (event: React.ChangeEvent<HTMLSelectElement>) =>
    onChange({
      ...display,
      size: event.target.value === "medium" ? "medium" : "small",
    });
  return (
    <>
      {stacked ? (
        <Select
          label="Card size"
          aria-label="Card size"
          value={display.size}
          onChange={changeSize}
        >
          {sizes}
        </Select>
      ) : (
        <label className={INLINE_FIELD}>
          <span>Card size</span>
          <SelectBox
            className={INLINE_SELECT}
            aria-label="Card size"
            value={display.size}
            onChange={changeSize}
          >
            {sizes}
          </SelectBox>
        </label>
      )}
      <Button
        className={stacked ? "w-full" : undefined}
        aria-pressed={display.names}
        onClick={() => onChange({ ...display, names: !display.names })}
      >
        Names
      </Button>
      {prices && (
        <Button
          className={stacked ? "w-full" : undefined}
          aria-pressed={display.prices}
          onClick={() => onChange({ ...display, prices: !display.prices })}
        >
          Prices
        </Button>
      )}
    </>
  );
}
