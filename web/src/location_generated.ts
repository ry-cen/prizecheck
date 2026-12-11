// Generated from FastAPI OpenAPI by scripts/generate_location_client.py. Do not edit.
export type TreeNode = { id: string; name: string; kind: string; parent_id: string | null; version: number; depth: number };
export type TreeLocation = { id: string; name: string; kind: string; parent_id: string | null; version: number; depth: number; copy_count: string; hidden: boolean; hidden_by: string | null; own_for_trade: boolean; for_trade: boolean; for_trade_by: string | null };
export type TreeResponse = { locations: TreeLocation[]; owner_revision: number; lent_copies: string; borrowed_copies: string };
export type LocationCommandResult = { location: TreeNode; owner_revision: number };
export type CreateLocation = { name: string; parent_id?: string | null; parent_version?: number | null; conversion?: string | null; idempotency_key: string };
export type NewLocation = { key: string; name: string; parent_id?: string | null; parent_key?: string | null; parent_version?: number | null; for_trade?: boolean };
export type CreateLocations = { locations: NewLocation[]; idempotency_key: string };
export type BatchLocation = { key: string; location: TreeNode; existed: boolean; for_trade: boolean };
export type CreateLocationsResult = { locations: BatchLocation[]; owner_revision: number };
export type EditLocation = { name?: string | null; parent_id?: string | null; parent_version?: number | null; conversion?: string | null; version: number; idempotency_key: string };
export type DeleteLocation = { name: string; version: number; idempotency_key: string };
export type DeleteLocationResult = { deleted_id: string; owner_revision: number };
export type SetLocationHidden = { hidden: boolean; version: number; idempotency_key: string };
export type LocationHiddenResult = { location: TreeNode; hidden: boolean; hidden_by: string | null };
export type SetLocationForTrade = { for_trade: boolean; version: number; idempotency_key: string };
export type LocationForTradeResult = { location: TreeNode; for_trade: boolean; for_trade_by: string | null };

export class LocationError extends Error {
  constructor(public status: number, public code: string) { super(code); }
}
