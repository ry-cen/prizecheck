import type { DeckFormatChecks, FormatCheck } from "../format_checks_generated";
import {
  FORMAT_SHORT_NAMES,
  POKEMON_FORMATS,
  type PokemonFormat,
} from "../formats";

/**
 * The Deck's Target Format (#178, ADR 0011): the one Format its advisory check runs against, Standard unless the
 * collector chooses another, and whose `legal` result publishing needs.
 */
export type TargetFormat = PokemonFormat;

export const TARGET_FORMATS: readonly { value: TargetFormat; label: string }[] =
  POKEMON_FORMATS.map(({ value, long }) => ({ value, label: long }));

export function formatLabel(format: string): string {
  return (
    TARGET_FORMATS.find((entry) => entry.value === format)?.label ?? format
  );
}

/** The Format's short name, for a deck card's Pill ("GLC"). */
export function formatShortLabel(format: TargetFormat): string {
  return FORMAT_SHORT_NAMES[format];
}

/** The result for `format` in a format-checks body, picked by name: never by position. */
export function resultFor(
  checks: DeckFormatChecks | null | undefined,
  format: string
): FormatCheck | null {
  return checks?.results.find((result) => result.format === format) ?? null;
}

export { flaggedLines, issueCount, statusOf } from "../../../ui/formatResult";
