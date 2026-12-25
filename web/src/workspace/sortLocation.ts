import { casefold, cleanLocationName } from "./locationNames";
import {
  inTreeOrder,
  isFolder,
  isStockedLeaf,
  type LocationIndex,
  type StockedNode,
} from "./locationTree";

/** Sort Unsorted (scan sorting spec, "Sort Unsorted on the web"): where each Pile's copies land, and the one sort
 * command that moves them. The game supplies the ready-made Sorting Setups, each with the rule that says which Pile a
 * copy goes to. */

export const PILE_MARKS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;
export type PileMark = (typeof PILE_MARKS)[number];

/** `POST /api/moves/sort` takes at most this many (Card Edition, destination) pairs. */
export const SORT_ITEM_LIMIT = 300;
/** `POST /api/location-tree/batch` creates at most this many Locations. */
export const BATCH_LIMIT = 100;

/** One Holding in the source Location. Each game adds what its setups route by. */
export type SortCard = {
  editionId: string;
  version: number;
  copies: bigint;
  setName: string;
  imageUrl: string | null;
  facts: { set_id: string };
};

export type SortPile = {
  mark: PileMark;
  /** What the Pile takes, in the collector's words. */
  label: string;
  /** "each_set": one Location per set, under the Pile's Location. */
  into: "one" | "each_set";
  /** The top-level Location the Pile starts with. */
  location_name: string;
  /** Its copies are for Decks, so the sort counts them apart. */
  forDecks?: boolean;
};

/** A ready-made Sorting Setup. `route` sends every copy of a card to a Pile, by the Pile's index in `piles`. */
export type SortSetup<C extends SortCard = SortCard> = {
  name: string;
  piles: readonly SortPile[];
  route(card: C): readonly { pile: number; copies: bigint }[];
};

/** The source's cards, all read at one owner revision. */
export type SortSource<C extends SortCard = SortCard> = {
  revision: number;
  cards: C[];
};

/** Thrown when the pages kept naming different owner revisions: the Collection is changing as it is read. */
export class CollectionChanging extends Error {}

/** Runs `read` until every page it reports names one owner revision, at most three times. `changed` says whether an
 * error means the Collection changed between pages, so the read starts again. */
export async function readAtOneRevision<C extends SortCard>(
  read: (page: (ownerRevision: number) => void) => Promise<C[]>,
  changed: (error: unknown) => boolean
): Promise<SortSource<C>> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const revisions = new Set<number>();
    try {
      const cards = await read((revision) => revisions.add(revision));
      if (revisions.size === 1) return { revision: [...revisions][0], cards };
    } catch (error) {
      if (!changed(error)) throw error;
    }
  }
  throw new CollectionChanging();
}

/** Where a Pile's copies go: an existing Location, or the top-level Location with this name, made when it is missing.
 * For a set Pile it is the parent its set Locations go under. */
export type PileTarget = { id: string } | { name: string };
export type PileChoice = { picked: boolean; target: PileTarget };

/** A destination: an existing Location, or one `PlannedLocation` creates. */
export type Dest = { id: string } | { key: string };
export type PlannedLocation = {
  key: string;
  name: string;
  parent: Dest | null;
};
export type PlannedItem = {
  editionId: string;
  version: number;
  quantity: bigint;
  to: Dest;
};

export type PileProblem =
  "name" | "gone" | "deck" | "folder" | "stocked" | "taken" | "set-folder";

export type PileState =
  | { kind: "moves"; dest: Dest; created: boolean }
  | { kind: "stays" } // its Location is the source
  | { kind: "skipped" } // unticked
  | { kind: "invalid"; problem: PileProblem };

export type PileReview = {
  copies: bigint;
  /** A few of its cards' images, in listing order. */
  images: string[];
  /** For a set Pile: how many sets, one Location each. */
  sets: number;
  state: PileState;
};

export type SortPlan = {
  piles: PileReview[];
  /** The first SORT_ITEM_LIMIT pairs of the Piles that move, in Pile order and then listing order. */
  items: PlannedItem[];
  /** The Locations the items need that don't exist yet, each parent before its children. */
  create: PlannedLocation[];
  /** Copies the items move. */
  moving: bigint;
  /** Copies past the limit: they stay in the source for the next sort. */
  left: bigint;
  /** Copies the items move to a Pile for Deck need. */
  deckNeed: bigint;
  /** False while a ticked Pile with copies has a problem: the sort waits until the collector fixes it. */
  ready: boolean;
};

const IMAGES = 4;

const total = (counts: readonly bigint[]) =>
  counts.reduce((sum, count) => sum + count, 0n);

const findByName = (
  index: LocationIndex<StockedNode>,
  parentId: string | null,
  name: string
) => {
  const folded = casefold(name);
  return index
    .children(parentId)
    .find((node) => casefold(node.name) === folded);
};

/** True for root Unsorted, which never gains children (the server's UNSORTED_FIXED). */
const isRootUnsorted = (node: StockedNode) =>
  node.parent_id === null && node.name === "Unsorted";

/** Locations a Pile may send cards to: Storage Leaves that aren't Decks, in tree order. */
export function leafChoices(index: LocationIndex<StockedNode>) {
  return inTreeOrder(index, { into: isFolder }).filter(
    (node) => node.kind === "storage_leaf"
  );
}

/** Locations a set Pile may put its set Locations under: folders, and Storage Leaves that hold no cards. */
export function parentChoices(index: LocationIndex<StockedNode>) {
  return inTreeOrder(index, { into: isFolder }).filter(
    (node) =>
      node.kind !== "deck" && !isStockedLeaf(node) && !isRootUnsorted(node)
  );
}

/** Plans one sort of `cards` (the source's Holdings) under `setup` with the collector's `choices`, one per Pile. */
export function planSort<C extends SortCard>(
  setup: SortSetup<C>,
  choices: readonly PileChoice[],
  cards: readonly C[],
  sourceId: string,
  index: LocationIndex<StockedNode>
): SortPlan {
  const create: PlannedLocation[] = [];
  // New Locations by parent and folded name, so two Piles naming one Location share it.
  const keys = new Map<string, string>();
  const newLocation = (name: string, parent: Dest | null): Dest => {
    const at = `${parent === null ? "" : "id" in parent ? parent.id : parent.key}/${casefold(name)}`;
    let key = keys.get(at);
    if (!key) {
      key = `n${keys.size + 1}`;
      keys.set(at, key);
      create.push({ key, name, parent });
    }
    return { key };
  };
  const destKey = (dest: Dest) => ("id" in dest ? dest.id : `+${dest.key}`);

  const leaf = (target: PileTarget): Dest | PileProblem => {
    if ("id" in target) {
      const node = index.byId.get(target.id);
      if (!node) return "gone";
      if (node.kind === "deck") return "deck";
      return isFolder(node) ? "folder" : { id: node.id };
    }
    const name = cleanLocationName(target.name);
    if (name === null) return "name";
    const node = findByName(index, null, name);
    if (!node) return newLocation(name, null);
    if (node.kind === "deck") return "deck";
    return isFolder(node) ? "folder" : { id: node.id };
  };
  const parent = (target: PileTarget): Dest | PileProblem => {
    let node: StockedNode | undefined;
    if ("id" in target) {
      node = index.byId.get(target.id);
      if (!node) return "gone";
    } else {
      const name = cleanLocationName(target.name);
      if (name === null) return "name";
      node = findByName(index, null, name);
      if (!node) return newLocation(name, null);
    }
    if (node.kind === "deck") return "deck";
    if (isStockedLeaf(node) || isRootUnsorted(node)) return "stocked";
    return { id: node.id };
  };

  // Each card's copies per Pile, routed once.
  const routed = cards.map((card) => setup.route(card));
  // Resolve the Piles' Locations in Pile order, so a set Pile's parent can't also be another Pile's Location.
  const leafDests = new Set<string>();
  const targets = setup.piles.map((pile, at) => {
    const choice = choices[at];
    if (pile.into === "each_set") return parent(choice.target);
    const dest = leaf(choice.target);
    if (typeof dest !== "string" && choice.picked) leafDests.add(destKey(dest));
    return dest;
  });

  const piles: PileReview[] = [];
  // Pairs in Pile order and then listing order; one Card Edition appears once per destination.
  // Each pair also counts its copies routed by a Pile for Deck need: two Piles can share a Location.
  const pairs = new Map<string, PlannedItem & { deckNeed: bigint }>();
  setup.piles.forEach((pile, at) => {
    const choice = choices[at];
    const mine = cards.flatMap((card, row) => {
      const copies =
        routed[row].find((count) => count.pile === at)?.copies ?? 0n;
      return copies ? [{ card, copies }] : [];
    });
    const copies = total(mine.map((entry) => entry.copies));
    const images = [
      ...new Set(mine.flatMap(({ card }) => card.imageUrl ?? [])),
    ].slice(0, IMAGES);
    const sets = new Set(mine.map(({ card }) => card.facts.set_id)).size;
    const review = (state: PileState): void => {
      piles.push({
        copies,
        images,
        sets: pile.into === "each_set" ? sets : 0,
        state,
      });
    };
    if (!choice.picked) return review({ kind: "skipped" });
    let target = targets[at];
    if (
      typeof target !== "string" &&
      pile.into === "each_set" &&
      leafDests.has(destKey(target))
    )
      target = "taken";
    if (typeof target === "string")
      return review({ kind: "invalid", problem: target });
    if ("id" in target && target.id === sourceId)
      return review({ kind: "stays" });
    const add = (card: SortCard, quantity: bigint, to: Dest) => {
      if ("id" in to && to.id === sourceId) return;
      const key = `${destKey(to)}|${card.editionId}`;
      const pair = pairs.get(key) ?? {
        editionId: card.editionId,
        version: card.version,
        quantity: 0n,
        to,
        deckNeed: 0n,
      };
      pair.quantity += quantity;
      if (pile.forDecks) pair.deckNeed += quantity;
      pairs.set(key, pair);
    };
    if (pile.into !== "each_set") {
      for (const { card, copies: quantity } of mine)
        add(card, quantity, target);
      return review({ kind: "moves", dest: target, created: "key" in target });
    }
    // One Location per set under the parent, named after the set.
    const parentDest = target;
    const children = new Map<string, Dest | PileProblem>();
    const childFor = (setName: string): Dest | PileProblem => {
      const name = cleanLocationName(setName) ?? "Other set";
      const folded = casefold(name);
      let child = children.get(folded);
      if (child) return child;
      const node =
        "id" in parentDest ? findByName(index, parentDest.id, name) : undefined;
      child = !node
        ? newLocation(name, parentDest)
        : node.kind === "storage_leaf"
          ? { id: node.id }
          : "set-folder";
      children.set(folded, child);
      return child;
    };
    const problem = mine
      .map(({ card }) => childFor(card.setName))
      .find((child): child is PileProblem => typeof child === "string");
    if (problem) return review({ kind: "invalid", problem });
    for (const { card, copies: quantity } of mine)
      add(card, quantity, childFor(card.setName) as Dest);
    review({ kind: "moves", dest: parentDest, created: "key" in parentDest });
  });

  const ready = piles.every(
    (pile) => pile.state.kind !== "invalid" || pile.copies === 0n
  );
  const all = [...pairs.values()];
  const taken = all.slice(0, SORT_ITEM_LIMIT);
  const left = total(all.slice(SORT_ITEM_LIMIT).map((pair) => pair.quantity));
  // Only the Locations the taken items reach, with the parents they need.
  const needed = new Set<string>();
  const need = (dest: Dest) => {
    if (!("key" in dest) || needed.has(dest.key)) return;
    needed.add(dest.key);
    const planned = create.find((entry) => entry.key === dest.key);
    if (planned?.parent) need(planned.parent);
  };
  for (const pair of taken) need(pair.to);
  return {
    piles,
    items: taken.map(({ deckNeed: _deckNeed, ...item }) => item),
    create: create.filter((entry) => needed.has(entry.key)),
    moving: total(taken.map((pair) => pair.quantity)),
    left,
    deckNeed: total(taken.map((pair) => pair.deckNeed)),
    ready,
  };
}

/** A Pile's default choice: ticked, to the Location its ready-made setup names. */
export const defaultChoices = (setup: Pick<SortSetup, "piles">): PileChoice[] =>
  setup.piles.map((pile) => ({
    picked: true,
    target: { name: pile.location_name },
  }));

// ---------------------------------------------------------------------------------------------------------------
// The last Sorting Setup used on this device (until #793 keeps setups on the account)

export type RememberedSetup = { setup: string; choices: PileChoice[] };

const parseTarget = (x: unknown): PileTarget | null => {
  if (typeof x !== "object" || x === null) return null;
  const { id, name } = x as Record<string, unknown>;
  return typeof id === "string"
    ? { id }
    : typeof name === "string"
      ? { name }
      : null;
};

/** The remembered setup, or null when there is none or it no longer matches a ready-made setup. */
export function parseRemembered(
  raw: unknown,
  setups: readonly Pick<SortSetup, "name" | "piles">[]
): RememberedSetup | null {
  if (typeof raw !== "object" || raw === null) return null;
  const { setup, choices } = raw as Record<string, unknown>;
  // Ignores case, so a choice remembered under an earlier casing of the name still applies.
  const known = setups.find(
    (entry) => entry.name.toLowerCase() === String(setup).toLowerCase()
  );
  if (!known || !Array.isArray(choices)) return null;
  const parsed = choices.flatMap((choice): PileChoice[] => {
    const target = parseTarget(choice?.target);
    return target && typeof choice.picked === "boolean"
      ? [{ picked: choice.picked, target }]
      : [];
  });
  return parsed.length === known.piles.length
    ? { setup: known.name, choices: parsed }
    : null;
}
