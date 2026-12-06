import type {
  BatchLocation,
  NewLocation,
  TreeNode,
} from "../location_generated";
import type { LocationIndex } from "./locationTree";

/** Starter Locations (Scan sorting spec, Starter Locations sets): ready-made Locations a collector creates in one
 * step. Every set is top level, beside Unsorted. */
export type StarterSetId = "binder-and-bulk" | "simple";
export type StarterLocation = Readonly<{
  /** Names the entry in the batch; stable when the collector renames it. */
  key: string;
  name: string;
  forTrade: boolean;
}>;
export type StarterSet = Readonly<{
  id: StarterSetId;
  label: string;
  locations: readonly StarterLocation[];
}>;

const TRADE_BINDER: StarterLocation = {
  key: "trade-binder",
  name: "Trade binder",
  forTrade: true,
};
const BULK_BOX: StarterLocation = {
  key: "bulk-box",
  name: "Bulk box",
  forTrade: false,
};

export const STARTER_SETS: readonly StarterSet[] = [
  {
    id: "binder-and-bulk",
    label: "Binder and bulk",
    locations: [
      { key: "binder", name: "Binder", forTrade: false },
      BULK_BOX,
      TRADE_BINDER,
      { key: "deck-staging", name: "Deck staging", forTrade: false },
      { key: "valuable", name: "Valuable", forTrade: false },
    ],
  },
  {
    id: "simple",
    label: "Simple",
    locations: [
      { key: "keep", name: "Keep", forTrade: false },
      TRADE_BINDER,
      BULK_BOX,
    ],
  },
];

/** One row of the review: a starter Location as the collector has renamed and ticked it. */
export type StarterDraft = StarterLocation & { picked: boolean };

export const draftsFor = (set: StarterSet): StarterDraft[] =>
  set.locations.map((location) => ({ ...location, picked: true }));

/** What creating a row would do. "exists" uses the top-level Location of that name as it is; `notForTrade` when the
 * row asks for For trade and that Location isn't. "invalid" rows stop the batch. */
export type StarterRowReview =
  | { kind: "skipped" }
  | { kind: "new" }
  | { kind: "exists"; location: TreeNode; notForTrade: boolean }
  | { kind: "invalid"; reason: "name" | "deck" | "duplicate" };

export type StarterReview = {
  rows: StarterRowReview[];
  /** The batch to send, or null while a row is invalid or none is ticked. */
  batch: NewLocation[] | null;
};

// The server's rules: names are trimmed, 1 to 120 characters with no control characters, and match ignoring case
// as Python's casefold does. Upper then lower case folds "ß" to "ss" as casefold does, where lower case alone
// doesn't; the first lower case turns "ẞ" into "ß" so it folds to "ss" too.
const cleaned = (name: string) => name.trim();
const validName = (name: string) =>
  name.length >= 1 && name.length <= 120 && !/[\u0000-\u001f]/.test(name);
const fold = (name: string) => name.toLowerCase().toUpperCase().toLowerCase();

/** Reviews the drafts against the top level of the collector's tree, as `POST /api/location-tree/batch` would treat
 * them: a name that matches an existing top-level Location uses it, a Deck's name is refused, and two rows may not
 * share a name. */
export function reviewStarter(
  drafts: readonly StarterDraft[],
  index: LocationIndex
): StarterReview {
  const topLevel = new Map(
    index.children(null).map((node) => [fold(node.name), node])
  );
  const counts = new Map<string, number>();
  for (const draft of drafts)
    if (draft.picked) {
      const name = fold(cleaned(draft.name));
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
  const rows = drafts.map((draft): StarterRowReview => {
    if (!draft.picked) return { kind: "skipped" };
    const name = cleaned(draft.name);
    if (!validName(name)) return { kind: "invalid", reason: "name" };
    if (counts.get(fold(name))! > 1)
      return { kind: "invalid", reason: "duplicate" };
    const existing = topLevel.get(fold(name));
    if (!existing) return { kind: "new" };
    if (existing.kind === "deck") return { kind: "invalid", reason: "deck" };
    return {
      kind: "exists",
      location: existing,
      notForTrade:
        draft.forTrade && index.forTrade(existing.id).kind === "none",
    };
  });
  const ready =
    rows.some((row) => row.kind !== "skipped") &&
    rows.every((row) => row.kind !== "invalid");
  return {
    rows,
    batch: ready
      ? drafts
          .filter((draft) => draft.picked)
          .map((draft) => ({
            key: draft.key,
            name: cleaned(draft.name),
            for_trade: draft.forTrade,
          }))
      : null,
  };
}

const locations = (count: number) =>
  count === 1 ? "1 Location" : `${count} Locations`;

/** The line Collection shows once a batch is answered. */
export function starterNotice(answer: readonly BatchLocation[]): string {
  const created = answer.filter((entry) => !entry.existed).length;
  const existed = answer.length - created;
  if (created === 0)
    return existed === 1
      ? "This Location already exists."
      : "These Locations already exist.";
  return existed === 0
    ? `Created ${locations(created)}.`
    : `Created ${locations(created)}. ${locations(existed)} already existed.`;
}
