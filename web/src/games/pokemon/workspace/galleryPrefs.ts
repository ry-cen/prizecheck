import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { scopedPrefix, useFixedGame, type GameId } from "../../../gameScope";
import type { ElementalType } from "../collection_generated";
import {
  DEFAULT_DISPLAY,
  DEFAULT_SORT,
  SORT_OPTIONS,
  type DisplayPrefs,
  type GallerySort,
} from "../../../workspace/galleryModel";
import {
  CATEGORY_OPTIONS,
  ELEMENTAL_TYPES,
  NO_FILTERS,
  type CategoryFilter,
  type GalleryFilters,
} from "./collectionModel";
import {
  CARD_SIZE,
  LAYOUT,
  ON_OFF,
  accountPreferencesKey,
  changedFields,
  useAccountPreferences,
  type Fields,
  type PreferenceRules,
  type PreferencesPort,
} from "../../../workspace/accountPreferences";
import { getPreferences, setPreferences } from "../settings_generated";

/** What the workspace remembers for each signed-in user: sort, filter values and display choices. Sort and display
 * are kept on the account (#793), so every signed-in device starts from them; filters stay in this browser, since a
 * filter set on another device could make Collection look empty. Search text and selection are never stored. */
export type GalleryPrefs = {
  sort: GallerySort;
  filters: GalleryFilters;
  display: DisplayPrefs;
};

export const DEFAULT_PREFS: GalleryPrefs = {
  sort: DEFAULT_SORT,
  filters: NO_FILTERS,
  display: DEFAULT_DISPLAY,
};

/** The longest set id the listing accepts. */
const MAX_SET_ID = 80;

export const prefsStorageKey = (userId: string, game: GameId = "pokemon") =>
  game === "pokemon"
    ? `prizecheck:workspace:preferences:v1:${userId}`
    : `${scopedPrefix(game, "workspace-preferences:v1")}${userId}`;

const fields = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};

/** Stored preferences, field by field: anything missing, unknown or malformed takes its default,
 * and unknown keys are ignored. `display.prices` (ticket 111) is on only when stored as `true`. */
export function parsePrefs(raw: string | null): GalleryPrefs {
  let stored: Record<string, unknown> = {};
  try {
    stored = fields(JSON.parse(raw ?? "null"));
  } catch {
    stored = {};
  }
  const filters = fields(stored.filters);
  const display = fields(stored.display);
  const set =
    typeof filters.set === "string" && filters.set.length <= MAX_SET_ID
      ? filters.set.trim()
      : "";
  return {
    sort: SORT_OPTIONS.some((option) => option.value === stored.sort)
      ? (stored.sort as GallerySort)
      : DEFAULT_SORT,
    filters: {
      set,
      category: CATEGORY_OPTIONS.some(
        (option) => option.value === filters.category
      )
        ? (filters.category as CategoryFilter)
        : "",
      type: ELEMENTAL_TYPES.some((type) => type === filters.type)
        ? (filters.type as ElementalType)
        : "",
    },
    display: {
      layout: display.layout === "piles" ? "piles" : "spread",
      size: display.size === "medium" ? "medium" : "small",
      names: display.names === true,
      prices: display.prices === true,
    },
  };
}

/** The text to store: the known preferences written over whatever is stored now, so keys a newer
 * release added (at the top level, in `filters` or in `display`) survive this release's write. */
export function mergePrefs(raw: string | null, prefs: GalleryPrefs): string {
  let stored: Record<string, unknown> = {};
  try {
    stored = fields(JSON.parse(raw ?? "null"));
  } catch {
    stored = {};
  }
  return JSON.stringify({
    ...stored,
    ...prefs,
    filters: { ...fields(stored.filters), ...prefs.filters },
    display: { ...fields(stored.display), ...prefs.display },
  });
}

function readPrefs(userId: string, game: GameId): GalleryPrefs {
  try {
    return parsePrefs(
      window.localStorage.getItem(prefsStorageKey(userId, game))
    );
  } catch {
    return DEFAULT_PREFS;
  }
}

/** Collection's preferences on the account, by the names the API uses. */
const ACCOUNT_RULES: PreferenceRules = {
  sort: {
    default: DEFAULT_SORT,
    values: SORT_OPTIONS.map((option) => option.value),
  },
  layout: LAYOUT,
  card_size: CARD_SIZE,
  names: ON_OFF,
  prices: ON_OFF,
};

/** Pokémon's account preferences, for a signed-in collector. */
export const POKEMON_PREFERENCES: PreferencesPort = {
  read: getPreferences,
  write: setPreferences,
};

const accountFields = (prefs: GalleryPrefs): Fields => ({
  sort: prefs.sort,
  layout: prefs.display.layout,
  card_size: prefs.display.size,
  names: prefs.display.names,
  prices: prefs.display.prices,
});

/** The signed-in user's gallery preferences. They are read from this browser before the first render, so the first
 * listing request already uses them, and every change is written back. With `account`, sort and display then follow
 * the account from the first time the page is `active`. When storage is unavailable (private mode, quota) they last
 * only for this visit, or come from the account. `game` and `account` are fixed for this instance (see
 * `useFixedGame`). */
export function useGalleryPrefs(
  userId: string,
  game: GameId = "pokemon",
  account?: PreferencesPort,
  active = true
) {
  useFixedGame(game, "useGalleryPrefs");
  const [stored] = useState(() => readPrefs(userId, game));
  const [filters, setFilters] = useState(stored.filters);
  const [fields, changeFields] = useAccountPreferences(
    ACCOUNT_RULES,
    account,
    accountPreferencesKey(userId, game),
    () => accountFields(stored),
    active
  );
  const prefs = useMemo<GalleryPrefs>(
    () => ({
      sort: fields.sort as GallerySort,
      filters,
      display: {
        layout: fields.layout as DisplayPrefs["layout"],
        size: fields.card_size as DisplayPrefs["size"],
        names: fields.names as boolean,
        prices: fields.prices as boolean,
      },
    }),
    [fields, filters]
  );
  const latest = useRef(prefs);
  latest.current = prefs;
  useEffect(() => {
    try {
      const key = prefsStorageKey(userId, game);
      window.localStorage.setItem(
        key,
        mergePrefs(window.localStorage.getItem(key), prefs)
      );
    } catch {
      /* Preferences stay in memory for this visit. */
    }
  }, [userId, prefs]);
  const setPrefs = useCallback(
    (next: GalleryPrefs | ((previous: GalleryPrefs) => GalleryPrefs)) => {
      const previous = latest.current;
      const resolved = typeof next === "function" ? next(previous) : next;
      latest.current = resolved;
      setFilters(resolved.filters);
      changeFields(
        changedFields(accountFields(previous), accountFields(resolved))
      );
    },
    [changeFields]
  );
  return [prefs, setPrefs] as const;
}
