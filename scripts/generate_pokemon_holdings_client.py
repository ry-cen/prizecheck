"""Generate Pokémon's Holding requests; their types and error come from the shared Holding client."""
import client_generator as gen

TARGET = "web/src/games/pokemon/holdings_generated.ts"
IMPORT = ("import { HoldingError, type LeafHoldings, type AddHolding, type AddResult, type BatchAdd, "
          "type BatchAddResult }")

FAILURE = """    const detail = payload?.detail;
    throw new HoldingError(response.status, detail?.code ?? 'HOLDING_REQUEST_FAILED',
      typeof detail?.edition_id === 'string' ? detail.edition_id : null);"""

BODY = """%(request)s
export type LeafFilters = { name?: string; set_id?: string; collector_number?: string; sort?: 'name' | 'quantity' };
export const getLeafHoldings = (locationId: string, cursor?: string, filters: LeafFilters = {}) => {
  const query = new URLSearchParams({ ...filters, ...(cursor ? { cursor } : {}) });
  return request<LeafHoldings>(`/api/holdings/${encodeURIComponent(locationId)}?${query}`);
};
export const addHolding = (body: AddHolding) => request<AddResult>('/api/holdings', 'POST', body);
export const batchAddHoldings = (body: BatchAdd) => request<BatchAddResult>('/api/holdings/batch', 'POST', body);
"""


def render(openapi):
    return gen.assemble([gen.header("generate_pokemon_holdings_client", source=False),
                         gen.import_from(TARGET, "generate_holdings_client", IMPORT),
                         BODY % {"request": gen.json_request(FAILURE, method="method = 'GET'")}])


if __name__ == "__main__":
    gen.main(__name__)
