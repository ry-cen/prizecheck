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

/** The filters on whether a card is legal, and on what it is and costs. A list that can't ask for legal cards leaves
 * `legal` out, and with it the Format row. */
export type CardFilters = Pick<Query, "domain" | "type" | "energy" | "power"> &
  Partial<Pick<Query, "legal">>;

const FORMAT_OPTIONS = [
  { value: "", label: "Any" },
  { value: "standard", label: "Legal in Standard" },
];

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

/** The range on the slider's scale: an end past a limit comes back to it, and the low end at the lowest cost or the high
 * end at the highest is open, so a full slider hides nothing even when an older link names its limits. */
function onScale(range: CostRange, limits?: Limits | null): CostRange {
  if (!limits) return range;
  const low = range.min === null ? null : Math.min(range.min, limits.max);
  const high = range.max === null ? null : Math.max(range.max, limits.min);
  const min = low !== null && low > limits.min ? low : null;
  const max = high !== null && high < limits.max ? high : null;
  return min === range.min && max === range.max ? range : { min, max };
}

/**
 * Format, Domain, Card Type, Energy Cost and Power Cost for a Filters panel, with choices and limits from the loaded cards: the
 * same in the Catalog, a deck builder's Library and, without Format, the Collection. The caller keeps `value` and lists
 * cards by the `value` returned.
 */
export function useCardFilters({
  catalog,
  value: { legal, domain, type, energy, power },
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
  const energyShown = useMemo(
    () => onScale(energy, loaded?.energy),
    [energy, loaded?.energy]
  );
  const powerShown = useMemo(
    () => onScale(power, loaded?.power),
    [power, loaded?.power]
  );
  // The same object until a filter changes, so the choices arriving doesn't start the list of cards again.
  const value = useMemo(
    (): CardFilters => ({
      legal,
      domain,
      type,
      energy: energyShown,
      power: powerShown,
    }),
    [legal, domain, type, energyShown, powerShown]
  );
  const filters: FoldedFilter[] = [
    ...(legal === undefined
      ? []
      : [
          {
            label: "Format",
            options: FORMAT_OPTIONS,
            value: legal ? "standard" : "",
            off: "",
            onChange: (value: string) =>
              onChange({ legal: value === "standard" }),
          },
        ]),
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
