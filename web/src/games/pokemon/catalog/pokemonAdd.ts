import {
  addWith,
  type AddCommand,
  type AddItem,
  type AddOutcome,
  type AddSender,
} from "../../../catalog/cardActions";
import { HoldingError } from "../../../holdings_generated";
import { batchAddHoldings } from "../holdings_generated";

/**
 * The CardPopup's add (#174), kept apart so a later ticket swaps what it sends without touching the popup: #175 moved
 * it onto batch add (POST /api/holdings/batch, one Undo record per add), which the add bar's Add N cards shares.
 */

/** What Pokémon's batch add answers beside the items it added. */
export type AddReceipt = {
  copies: number;
  editions: number;
  ownerRevision: number;
  /** The add's one Inventory Undo record (an "add"). */
  undoId: string;
};

export type PokemonAddOutcome = AddOutcome<AddReceipt>;

const pokemon: AddSender<AddReceipt> = {
  async send(command) {
    const result = await batchAddHoldings({
      location_id: command.locationId,
      idempotency_key: command.key,
      items: command.items.map((item) => ({
        edition_id: item.editionId,
        quantity: String(item.quantity),
      })),
    });
    return {
      copies: Number(result.copy_count),
      editions: result.edition_count,
      ownerRevision: result.owner_revision,
      undoId: result.undo_id,
    };
  },
  refusal(cause) {
    const failure = cause instanceof HoldingError ? cause : null;
    return {
      code: failure?.code ?? "",
      editionId: failure?.editionId ?? null,
    };
  },
};

/** Adds copies of up to 200 Card Editions to one Storage Leaf or Deck in one batch add (POST /api/holdings/batch):
 * all or nothing, one owner revision, and one Undo record. A copy is a physical card: the owner revision moves, so an
 * open browse cursor answers 409 afterwards. A batch that may have completed is replayed first (addWith). */
export function addCards(
  locationId: string,
  path: string,
  items: readonly AddItem[],
  pending: { current: AddCommand | null },
  onSubmitting?: (items: readonly AddItem[], command: AddCommand) => void
): Promise<PokemonAddOutcome> {
  return addWith(pokemon, locationId, path, items, pending, onSubmitting);
}

/** The popup's Add N: `quantity` copies of one Card Edition, as a batch add of one item. */
export function addToCollection(
  locationId: string,
  path: string,
  editionId: string,
  quantity: number,
  pending: { current: AddCommand | null }
): Promise<PokemonAddOutcome> {
  return addCards(locationId, path, [{ editionId, quantity }], pending);
}
