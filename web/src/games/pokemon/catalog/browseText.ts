import type {
  BrowseFormat,
  BrowseKind,
  BrowseSearch,
} from "../catalog_browse_generated";
import { FORMAT_LONG_NAMES, POKEMON_FORMATS } from "../formats";

/** The format chips, Any first (spec "Catalog": a format chip hides only not_legal cards). */
export const FORMATS: readonly { value: BrowseFormat; label: string }[] =
  POKEMON_FORMATS.map(({ value, short }) => ({ value, label: short }));

/** The type chips. A Trainer whose Trainer Type is unknown matches none of them. */
export const KINDS: readonly { value: BrowseKind; label: string }[] = [
  { value: "pokemon", label: "Pokémon" },
  { value: "supporter", label: "Supporter" },
  { value: "item", label: "Item" },
  { value: "tool", label: "Tool" },
  { value: "stadium", label: "Stadium" },
  { value: "energy", label: "Energy" },
];

export const FORMAT_NAMES: Record<BrowseFormat, string> = FORMAT_LONG_NAMES;

/** A search refused because the Format Standings are being rebuilt (FORMAT_STANDING_BUSY). */
export const STANDING_BUSY =
  "Card legality is being updated. Retry in a moment.";

/** What to type, before the first answer arrives. */
export const SEARCH_EXAMPLE =
  "Type a card name, or a set code and number such as PAL 185.";

/** The search hint: which search the server ran for the words typed (spec "Catalog": a hint names the mode). */
export function searchHint(search: BrowseSearch | null): string {
  if (!search || search.mode === "all") return SEARCH_EXAMPLE;
  if (search.mode === "set_number")
    return `Set and number: ${search.set_name} (${search.set_code}) number ${search.number}.`;
  if (search.mode === "fuzzy") return closeSpellings(search.text);
  return `Name: cards whose name contains “${search.text}”.`;
}

/** A close-spelling search (mode "fuzzy"): no card's name contains the words typed, so names spelled close to them
 * are shown. Catalog's hint and the deck builder library's status both say it. */
export function closeSpellings(text: string): string {
  return `No exact matches. Showing close spellings of “${text}”.`;
}
