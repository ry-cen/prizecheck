# Riftbound Catalog read API (local and test only)

Issue [#661](https://github.com/ry-cen/prizecheck/issues/661), under umbrella #534. The smallest real step toward connected Catalog parity: a Riftbound backend entry that reads the Riftbound database and serves the Catalog. It is not deployed, no gateway reaches it and the browser cannot call it. The frontend is not connected in this slice.

## What exists

- Entry: `app.riftbound_main` builds the app with the shared builder (`app.core.app_builder.build_app`, from #630) over `app.games.riftbound.app` (`ROUTERS`, `LIFESPAN_HOOKS`). It mounts `/api/health` and the routes below, nothing else. `app.main` does not import it, and no compose, deploy, gateway, systemd or Docker file names it.
- Database: `RIFTBOUND_DATABASE_URL`, opened lazily per request (`app.games.riftbound.db`). `DATABASE_URL` is never read. The database is the one `scripts/migrate_riftbound.py` builds (core track, then `migrations/riftbound/`).
- Auth: every `/api/catalog/*` route needs the gateway's signed user, in the same `x-internal-user`, `x-internal-time` and `x-internal-signature` headers and HMAC message as `app.identity.verified_user`, but checked against `RIFTBOUND_INTERNAL_AUTH_SECRET` (ADR 0023: Riftbound has its own key). A missing secret, headers, a stale or future timestamp (over 30 seconds), a wrong signature and a request signed with Pokémon's `INTERNAL_AUTH_SECRET` all return 401. `app.identity` is untouched; the check is repeated in `app.games.riftbound.identity`, a candidate to consolidate into one core helper later. As in Pokémon's check, the query string is not signed.

## Endpoints (internal app paths, no public prefix chosen)

| Route | Result |
| --- | --- |
| `GET /api/catalog/sets` | `[{id, name, code}]` for sets with at least one visible Edition, ordered by name then id. `code` is the verified set code of the current generation's set id, or `''`. |
| `GET /api/catalog/editions?q=&set=&page=&owned=&type=&domain=&energy_min=&energy_max=&power_min=&power_max=&legal_in=` | `{editions, total, pages, catalog_empty}`. `q` (trimmed; blank means no filter) finds a card whose name contains its letters and digits, whatever the case, accents, spaces and punctuation, or whose collector number contains the text as typed, ignoring case. When no visible Edition matches either way, whatever the other filters, and `q` has at least five letters and digits, it finds the names spelled close to it, as Pokémon's Catalog does (`core/catalog/name_search.py`, #949). `set`: a set id, optional. `q` is at most 120 characters and `set` at most 80, the caps Pokémon's browse uses (`games/pokemon/catalog/catalog_browse.py`); neither may contain a NUL byte; `page`: from 1 to 100000 (outside that, or any over-limit input, is a 422), `PAGE_SIZE = 24` per page. `pages` is at least 1. A page past the end returns no Editions with the real `total`. `catalog_empty` is true only when no Edition is visible at all (no accepted generation, or none listed), whatever the filters. `type` and `domain` (at most 80 characters, no NUL byte) match one of the card's values exactly. A broad `type` takes in its subtypes too: Unit also finds Champion Unit and Signature Unit, Spell finds Signature Spell and Gear finds Signature Gear (`SUBTYPES` in `catalog/model.py`, for any read that groups by type). `card_types` stays exact. The cost bounds are whole numbers from 0 to 99, inclusive, and either end can be left out. A bound hides cards that have no such cost; without a bound they stay. |
| `GET /api/catalog/facets` | `{card_types, domains, energy_cost, power_cost}` over the visible Editions: the sorted distinct card types and domains, and the lowest and highest of each cost as `{min, max}`, or `null` when no visible card has that cost (#883). |
| `GET /api/catalog/editions/{edition_id}` | One Edition with its card's details, or 404 for an unknown, invisible or malformed id (#947). |

An Edition is `{id, printing_id, name, set: {id, name, code}, number, finish, art, card_types, domains, energy_cost, power_cost}`. `card_types` and `domains` are sorted lists, empty when the card has none, and a cost is `null` when the card has none. `finish` is the descriptor's `finish` (`normal`, `foil`, `metal`) or `unspecified`. `art` is the picture's address on Riftbound's own route, `/api/riftbound/art/{printing_id}/small`, or `null` (#935). Two finishes of one Printing are two Editions with the same `printing_id`. Order is the shared Card order (casefolded name, set name, natural collector number via `app.core.catalog.card_facts.number_order`), then finish, then Edition id. The list reads every match and sorts in Python so numbers sort naturally; it suits a small catalog and is to be revisited if it grows. `finish` stays a raw key; a future web adapter maps it to a display label. `PAGE_SIZE = 24` is a choice, not a contract.

The single read adds `rarity`, `owned`, `standing`, `might`, `rules_text` and `editions`. `rarity` and `might` are `null` when unknown. `rules_text` is a list of plain-text paragraphs, empty when unknown, with the source's markup and sellers' notes removed (`catalog/rules_text.py`). `owned` is the signed-in collector's own copies of that Edition as a decimal string. `editions` is every visible Edition of the same card, this one included, each with `rarity` and `owned`; labelled versions such as "(Metal)" are among them. Locations aren't here: the popup reads them from the Collection API.

**Standing in Standard ([#959](https://github.com/ry-cen/prizecheck/issues/959)).** `standing.standard` is `{status, reasons}`: `legal`, `not_legal` or `unknown` today in UTC, with the reasons it isn't legal, such as the day a ban began. Each Edition in `editions` has its own. `legal_in=standard` keeps only `legal` cards, so it leaves out unknown ones too; any other value is a 422. Both use the Deck check's own card rules (`formats/standings.py`): a card is legal when a Deck with one copy of it can be, and a Legend is judged as the one that leads the Deck.

Not returned, on purpose: orientation (D4), prices, source or provenance ids, fetch times, review state.

Paging is by number, not a signed cursor: core cursors read `INTERNAL_AUTH_SECRET` directly, and this slice does not change core.

## Visibility and grounding

Visible means all of: `catalog_state.active_generation` is that generation; `catalog_generation_edition` lists the Edition there with `active`; the Printing's `catalog_generation_printing` row in that generation is not `tombstoned`; `catalog_edition.printing_id` equals the generation row's `printing_id`. This is the rule of the shared `AVAILABLE` reader (`api/app/core/trading/trade_wants.py`; `docs/planning/shared-core/catalog-data-contract.md`, rows `catalog_state`, `catalog_generation_edition`, `catalog_generation_printing`). The Riftbound writer (`api/app/games/riftbound/catalog/writer.py`) only moves `active_generation` when it accepts a pull, so held (`group_pull_held` reviews), failed and unapproved pulls are never visible.

| Relation (migration `migrations/riftbound/001_catalog.sql` unless noted) | Columns read |
| --- | --- |
| `catalog_state` | `singleton`, `active_generation`; `revision` and `last_success` for the sets and facets, whose last answer each API process keeps until one of the three or a set code changes (#1080) |
| `catalog_generation_edition` | `generation_id`, `edition_id`, `printing_id`, `active` |
| `catalog_generation_printing` | `generation_id`, `printing_id`, `tombstoned`, `display_name`, `set_id`, `set_name`, `collector_number` (current accepted display, not the retained one) |
| `catalog_edition` | `id`, `printing_id`, `descriptor` (jsonb object; the writer's descriptors are `{"finish": ...}` or the unspecified one) |
| `catalog_set_code` (`001_catalog.sql`, primary key `set_id`; seeded by `003_set_codes.sql`) | `set_id`, `code`, left-joined on the current generation's `gp.set_id`; no row means `''`. The shared `catalog_printing_set_code` view is not used: it derives the code from the Printing's first, immutable retained `set_id`, so a Printing that moved sets would show the old set's code. |
| `riftbound_card_facts` (`007_card_facts.sql`, `010_format_facts.sql`, `011_card_details.sql`, primary key `printing_id`) | every column, left-joined on the Printing; the three `010` adds for the Format check are read only for `standing` and `legal_in`. `rules_source` is never returned as stored, only through `catalog/rules_text.py`. A visible card with no row lists with empty lists and `null` costs. The loader writes a card's row each time it accepts the card, and the migration filled it for the cards already loaded. |
| `catalog_printing`, `catalog_identity` | `id`, `identity_id`; `id`, `identity_key`: the card a Printing is of, for `standing` and `legal_in` |
| `riftbound_held_card` (`009_card_review.sql`) | `printing_id`, `group_id` and the `identity_key` in `card`, for `standing` and `legal_in`: a held Printing's standing is unknown |

`migrations/riftbound/README.md`: Riftbound's art views give the address `art` returns.

## Tests

Each read runs in one `REPEATABLE READ` transaction, so `total` and `catalog_empty` come from one snapshot. `api/tests/test_riftbound_catalog_read_api.py` runs the real migrations on a disposable database with synthetic rows: the auth matrix on every route (including the Pokémon key), an empty catalog, sets, name and number search, set filter, the card type, domain and cost filters, the facets, paging boundaries and totals, detail and 404, finishes as separate Editions, and invisibility of old, pending, held, retired and tombstoned rows. It also checks the entry mounts only health and the Riftbound routes with `DATABASE_URL` unset and that the entry is not wired into Pokémon or deploy files. `api/tests/riftbound_contract/` holds the Riftbound OpenAPI and route-table snapshots; Pokémon's snapshots (`api/tests/api_contract/`, `api/tests/app_builder_contract/`) are unchanged.

## Remaining gates before the frontend connects

1. Gateway routing is settled: the gateway maps `/api/riftbound/<rest>` to this backend's `/api/<rest>`, off unless `RIFTBOUND_API_ORIGIN` is set (ADR 0023, 2026-11-16 amendment; [public-routing.md](public-routing.md)).
2. Identity propagation is settled for the user id (#531; ADR 0023, amendment 3): the gateway signs the collector's user id with `RIFTBOUND_INTERNAL_AUTH_SECRET` over the rewritten path (#785). Handle and Display Name writes (IM-16) and owner facts wait for owner or social routes (#683 M8).
3. Key provisioning: creating, storing and rotating `RIFTBOUND_INTERNAL_AUTH_SECRET`, and the Riftbound database role and URL on a real host (owner approval).
4. A generated web client for the Riftbound OpenAPI, and a thin adapter from `snake_case` fields and `finish` keys to the `CatalogReader` shape in `web/src/games/riftbound/catalog.ts` (on the #660 frontend branch, not yet on `dev`).
5. Facets: card type, domain, energy cost and power cost are served (#883). Orientation is not.
6. Art: decided on 2026-12-21 (#935). Pictures are linked from TCGplayer ([ADR 0020](../../adr/0020-card-art-store.md)).
7. Deployment of the entry (compose, systemd or Docker), which this slice does not touch.
