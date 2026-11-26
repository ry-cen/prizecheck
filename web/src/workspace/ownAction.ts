import type { SelectedHolding } from "./selectionModel";
import type { Committed } from "./useInventoryActions";

/** The collector's own Move or Inventory Removal of the card the address names, so that the card leaving the listing
 * through it closes the card without a notice. `pending` while the action runs; `armed` once it committed the linked
 * card's copies, until a listing at or after that commit's owner revision has been read. */
export type OwnAction =
  | {
      status: "pending";
      key: string;
      entry: Pick<SelectedHolding, "locationId" | "editionId" | "loanId">;
    }
  | { status: "armed"; key: string; revision: number };

/** The action has settled: armed only when a stage it committed itself moved or removed the linked card's selected
 * copies. A refusal, an unknown outcome or a stage that left the card alone clears it. */
export function settleOwnAction(
  own: Extract<OwnAction, { status: "pending" }>,
  committed: Committed
): OwnAction | null {
  const { entry } = own;
  const stage = entry.loanId
    ? committed.borrowed?.items.some(
        (item) =>
          item.loan_id === entry.loanId &&
          item.edition_id === entry.editionId &&
          item.from_location_id === entry.locationId
      )
      ? committed.borrowed
      : undefined
    : committed.owned?.items.some(
          (item) =>
            item.source_id === entry.locationId &&
            item.edition_id === entry.editionId
        )
      ? committed.owned
      : undefined;
  return stage
    ? { status: "armed", key: own.key, revision: stage.revision }
    : null;
}

/** A settled, complete listing for the addressed Location was read at `revision`. `missing` says what a linked card
 * absent from it means: `defer` while the action is still out (the listing may or may not hold its commit), `silent`
 * when the listing reflects the action's commit, otherwise `notice`. `next` is the marker to keep: an armed one is
 * consumed by the first listing that reflects its commit, whether or not the card survived it. */
export function readOwnAction(
  own: OwnAction | null,
  revision: number | null
): { next: OwnAction | null; missing: "defer" | "silent" | "notice" } {
  if (!own) return { next: null, missing: "notice" };
  if (own.status === "pending") return { next: own, missing: "defer" };
  if (revision !== null && revision >= own.revision)
    return { next: null, missing: "silent" };
  return { next: own, missing: "notice" };
}
