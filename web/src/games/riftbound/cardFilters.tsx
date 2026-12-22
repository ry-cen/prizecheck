import { useCallback, useMemo } from "react";
import { Button } from "../../ui/Button";
import type { FoldedFilter } from "../../ui/FoldedFilters";
import type { Limits } from "../../ui/RangeSlider";
import {
  failureKind,
  type CatalogReader,
  type CostRange,
  type Query,
} from "./catalog";
import { useRead } from "./read";

/** The filters on what a card is and costs. */
export type CardFilters = Pick<Query, "domain" | "type" | "energy" | "power">;

/** "Any" (off) first, then the loaded values. A chosen value the cards don't have keeps its place, so it can be seen and
 * turned off. No row while there is nothing to choose. */
function choiceFilter(
  label: string,
  loaded: readonly string[] = [],
  chosen: string,
  onChange: (value: string) => void
): FoldedFilter[] {
  const values =
    !chosen || loaded.includes(chosen) ? loaded : [...loaded, chosen];
  if (!values.length) return [];
  const options = [
    { value: "", label: "Any" },
    ...values.map((value) => ({ value, label: value })),
  ];
  return [{ label, options, value: chosen, off: "", onChange }];
}

/** The range with each end at or past its limit open, so a full slider hides nothing even when an older link names its
 * limits. */
function openAtLimits(range: CostRange, limits?: Limits | null): CostRange {
  if (!limits) return range;
  const min = range.min !== null && range.min > limits.min ? range.min : null;
  const max = range.max !== null && range.max < limits.max ? range.max : null;
  return min === range.min && max === range.max ? range : { min, max };
}

/**
 * Domain, Card Type, Energy Cost and Power Cost for a Filters panel, with choices and limits from the loaded cards: the
 * same in the Catalog and a deck builder's Library. The caller keeps `value` and lists cards by the `value` returned.
 */
export function useCardFilters({
  catalog,
  value: { domain, type, energy, power },
  onChange,
  active,
}: {
  catalog: CatalogReader;
  value: CardFilters;
  onChange: (patch: Partial<CardFilters>) => void;
  active: boolean;
}) {
  const facets = useRead(
    "riftbound:facets",
    useCallback((signal) => catalog.facets(signal), [catalog]),
    active
  );
  const loaded = facets.value;
  const value = useMemo(
    (): CardFilters => ({
      domain,
      type,
      energy: openAtLimits(energy, loaded?.energy),
      power: openAtLimits(power, loaded?.power),
    }),
    [domain, type, energy, power, loaded]
  );
  const filters: FoldedFilter[] = [
    ...choiceFilter("Domain", loaded?.domains, domain, (domain) =>
      onChange({ domain })
    ),
    ...choiceFilter("Card Type", loaded?.types, type, (type) =>
      onChange({ type })
    ),
    {
      label: "Energy Cost",
      limits: loaded?.energy ?? null,
      range: value.energy,
      onChange: (energy) => onChange({ energy }),
    },
    {
      label: "Power Cost",
      limits: loaded?.power ?? null,
      range: value.power,
      onChange: (power) => onChange({ power }),
    },
  ];
  // Signed out, the cards' own notice asks the collector to sign in.
  const notice = facets.failed && failureKind(facets.error) !== "denied" && (
    <div role="alert" className="flex items-center gap-3 text-body">
      <p className="m-0">Some filters couldn't be loaded.</p>
      <Button onClick={facets.retry}>Retry</Button>
    </div>
  );
  return { filters, value, notice };
}
