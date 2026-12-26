import type { TreeNode } from "../../location_generated";
import type { LineMove } from "../../deckListOrder";
import type { PreparedList } from "../../exports/MassEntryPanel";
import type { MassEntryScope } from "../../exports/MassEntryScopeChoice";
import type { WantListCost } from "../../prices/WantListCost";
import type { PutAwayItem, SurplusCard } from "../../workspace/surplus";
import type { Edition } from "./catalog";
import type { SelectionResult, WriteOptions } from "./collection";
import { quantity, type Quantity } from "./quantity";
export type DeckSummary = {
  id: string;
  name: string;
  version: number;
  cardCount: Quantity;
  /** The card that leads the Deck's tile: the collector's pick, or else one chosen for them. Null for an empty Deck. */
  cover: { name: string; art: string | null } | null;
};
export type DeckLine = {
  edition: Edition;
  quantity: Quantity;
  inDeck: Quantity;
  elsewhere: Quantity;
  notOwned: Quantity;
};
/** The Decks index, with the owner revision it was read at. */
export type DeckIndex = { decks: DeckSummary[]; ownerRevision: number };
export type DeckDetail = {
  location: TreeNode;
  listRevision: number;
  lines: DeckLine[];
  /** The Edition the collector picked as the Deck's cover, or null while the cover is automatic. */
  coverId: string | null;
  /** The owner revision the Deck and its ownership were read at. A Deck List change never moves it. */
  ownerRevision: number;
};
/** A Deck List change's answer. The change never moves or renames the Deck, so `location` is only the Deck as the
 * answer saw it, when it did: the fixtures send it, and the Riftbound API's answer has none. It never says the cover,
 * which clears when its line leaves the list. */
export type DeckListState = Omit<
  DeckDetail,
  "location" | "ownerRevision" | "coverId"
> & {
  location?: TreeNode;
};
export interface DeckReader {
  readonly owner: string;
  decks(signal: AbortSignal): Promise<DeckIndex>;
  deck(id: string, signal: AbortSignal): Promise<DeckDetail | null>;
}
export type DeckChange = {
  deckId: string;
  listRevision: number;
  changes: { editionId: string; quantity: Quantity }[];
  /** Lines to move, in turn, after the changes (#880), in the wire's shape. */
  moves?: LineMove[];
};
export interface DeckWriter {
  readonly owner: string;
  createDeck(
    input: { name: string },
    options: WriteOptions
  ): Promise<{ location: TreeNode; ownerRevision: number }>;
  renameDeck(
    input: { id: string; name: string; version: number },
    options: WriteOptions
  ): Promise<{ location: TreeNode; ownerRevision: number }>;
  deleteDeck(
    input: { id: string; confirmName: string; version: number },
    options: WriteOptions
  ): Promise<{ ownerRevision: number }>;
  changeDeckList(
    input: DeckChange,
    options: WriteOptions
  ): Promise<DeckListState>;
  /** Picks the Deck's cover card, or clears the pick with a null `editionId`. It moves no revision. */
  setDeckCover(
    input: {
      deckId: string;
      editionId: string | null;
      expectedEditionId: string | null;
    },
    options: WriteOptions
  ): Promise<{ coverId: string | null }>;
}
const DECK_ERROR_CODES = [
  "STALE_DECK_LIST",
  "STALE_LOCATION",
  "EDITION_UNAVAILABLE",
  "INVALID_LOCATION_NAME",
  "LOCATION_NAME_CONFLICT",
  "IDEMPOTENCY_KEY_REUSED",
  "DECK_NOT_FOUND",
  "LOCATION_NAME_CONFIRMATION_MISMATCH",
  "UNSORTED_UNAVAILABLE",
  "QUANTITY_OVERFLOW",
  "NO_CHANGES",
  "DUPLICATE_EDITION",
  "INVALID_QUANTITY",
  "MOVE_ONTO_ITSELF",
  "LINE_NOT_ON_DECK_LIST",
  "STALE_DECK_COVER",
  "COVER_NOT_ON_DECK_LIST",
] as const;
export type DeckErrorCode = (typeof DECK_ERROR_CODES)[number];
export const isDeckErrorCode = (code: string): code is DeckErrorCode =>
  (DECK_ERROR_CODES as readonly string[]).includes(code);
export class DeckError extends Error {
  constructor(readonly code: DeckErrorCode) {
    super(code);
  }
}
export const deckKey = (owner: string, id = "") =>
  JSON.stringify(["riftbound", "decks", owner, id]);
/** No Loans in these fixtures. Lent is zero, never folded into notOwned. */
export function ownership(listed: bigint, held: bigint, outside: bigint) {
  const inDeck = listed < held ? listed : held;
  const left = listed - inDeck;
  const elsewhere = left < outside ? left : outside;
  return {
    inDeck: quantity(inDeck),
    elsewhere: quantity(elsewhere),
    notOwned: quantity(left - elsewhere),
  };
}
/** A card as the Want List shows it: its name, its set, collector number and finish, and its small artwork or null. */
export type WantCard = {
  editionId: string;
  name: string;
  place: string;
  art: string | null;
};
/** Another version of a Deck List line's card, with copies the Deck can count. */
export type OwnedVersion = WantCard & {
  /** The copies a switch moves onto it. */
  count: Quantity;
  /** Its quantity on the Deck List now; zero when a switch adds its line. */
  listed: Quantity;
};
/** A Deck List line that still needs copies from outside the Collection. */
export type WantLine = WantCard & {
  quantity: Quantity;
  need: Quantity;
  /** Copies counted for the line: in this Deck, spare, and (one Deck at a time) in other Decks. */
  held: Quantity;
  spare: Quantity;
  countedFrom: { deckId: string; quantity: Quantity }[];
  owned: Quantity;
  /** The versions of the card the line can switch to, most copies first. */
  versions: OwnedVersion[];
};
export type WantSection = {
  deckId: string;
  name: string;
  /** The Deck List revision the section was read at. */
  listRevision: number;
  toGet: Quantity;
  lines: WantLine[];
};
/** One card of the combined total, with the Decks that need it. */
export type WantRow = WantCard & {
  need: Quantity;
  decks: { deckId: string; need: Quantity }[];
};
/** What the collector's Decks still need, oldest Deck first; `deckId` is the one Deck it is scoped to, or null. */
export type WantList = {
  counting: "all_at_once" | "one_at_a_time";
  deckId: string | null;
  decks: { id: string; name: string }[];
  sections: WantSection[];
  combined: WantRow[];
  toGet: Quantity;
  /** The owner revision the Want List was read at. */
  ownerRevision: number;
  /** The settings revision its counting was read at, and which Deck Lists it covers, at which revisions. */
  settingsRevision: number;
  listsDigest: string;
};
/** TCGplayer Mass Entry lists, with the state they were prepared for. One link can't name a finish for each card, so the
 * Foils of cards that also come in Normal are a list of their own, null when there are none. */
type BuyLists = {
  main: PreparedList;
  foil: PreparedList | null;
  ownerRevision: number;
  settingsRevision: number | null;
};
export type DeckBuy = BuyLists & { listRevision: number | null };
export type WantListBuy = BuyLists & Pick<WantList, "deckId" | "listsDigest">;
/** A Location that holds copies of a Deck List line's card outside the Deck. */
export type PickSource = {
  locationId: string;
  /** Its full path, since Location names are unique only among siblings. */
  path: string;
  /** Another Deck, which a pick can leave short for its own Deck List. */
  deck: boolean;
  available: Quantity;
  /** Copies another Deck's own Deck List counts on; zero for loose storage. */
  committed: Quantity;
  version: number;
  /** Copies the suggestion takes from here. */
  suggested: Quantity;
  /** Copies the suggestion leaves that Deck short. */
  shortBy: Quantity;
};
/** A Deck List line with copies owned elsewhere. */
export type PickRow = {
  editionId: string;
  elsewhere: Quantity;
  sources: PickSource[];
};
export type PickList = { listRevision: number; rows: PickRow[] };
export type GatherItem = {
  sourceId: string;
  editionId: string;
  quantity: Quantity;
  expectedVersion: number;
};
/** A confirmed Gather: one Move, with its Undo record while Undo can reach it. */
export type GatherResult = SelectionResult & {
  copies: Quantity;
  sources: number;
};
export type PutAwayInput = {
  deckId: string;
  items: readonly PutAwayItem[];
  destinationId: string;
};
/** A confirmed Put Away: one Move, with its Undo record while Undo can reach it. */
export type PutAwayResult = SelectionResult & { copies: Quantity };
/** The API refused a Gather and moved nothing: the cards or the Deck List changed since the Pick List was read, or
 * the outcome of an earlier attempt under the same key can no longer be told. */
export class GatherRefused extends Error {
  constructor(readonly code: string) {
    super(code);
  }
}
/** The Want List, what it and a Deck would buy on TCGplayer, a Deck's Pick List and Gather, and its surplus copies and
 * Put Away. */
export interface DeckWants {
  readonly owner: string;
  /** Null when the Deck it is scoped to doesn't exist. */
  wantList(
    deckId: string | null,
    signal: AbortSignal
  ): Promise<WantList | null>;
  /** What the Want List of that Deck, or of every Deck, costs now. It names the Want List it was captured with. */
  wantListCost(
    deckId: string | null,
    signal: AbortSignal
  ): Promise<WantListCost>;
  /** The copies the Deck still needs, or its whole Deck List. */
  buyDeck(
    deckId: string,
    scope: MassEntryScope,
    signal: AbortSignal
  ): Promise<DeckBuy>;
  /** What the Want List shows for the same Deck, or for every Deck. */
  buyWantList(deckId: string | null, signal: AbortSignal): Promise<WantListBuy>;
  pickList(deckId: string, signal: AbortSignal): Promise<PickList>;
  gather(
    input: { deckId: string; listRevision: number; items: GatherItem[] },
    options: WriteOptions
  ): Promise<GatherResult>;
  /** The copies the Deck holds beyond its Deck List, one card per Edition, in the order they are listed. */
  surplus(deckId: string, signal: AbortSignal): Promise<SurplusCard[]>;
  /** Moves surplus copies out of the Deck. Copies its Deck List needs by now don't move. A refusal is a MoveError; after
   * any other failure the outcome is unknown, and the same key retries it safely. */
  putAway(input: PutAwayInput, options: WriteOptions): Promise<PutAwayResult>;
  /** What became of a Put Away whose answer never came, sent under its own key: its result, or null when it moved
   * nothing. It moves nothing itself. */
  earlierPutAway(
    input: PutAwayInput,
    options: WriteOptions
  ): Promise<PutAwayResult | null>;
}
