# Riftbound public routing through the gateway

Issue [#534](https://github.com/ry-cen/prizecheck/issues/534). Owner decision, 2026-11-16: Riftbound gets its own `/api/riftbound` prefix through the existing gateway, and Pokémon's URLs stay unchanged. Recorded in the 2026-11-16 amendment to [ADR 0023](../../adr/0023-split-core-and-games-by-composition.md). Identity and key setup are separate decisions and are not started here.

## Mapping

The gateway (`auth/src/server.ts`) answers `/api/riftbound/<rest>` and forwards it to the Riftbound backend as `/api/<rest>`, query string kept. The internal routes come from the local Riftbound Catalog read API (draft PR #677, `docs/planning/riftbound-backend/catalog-read-api.md` there) and the core Collection, Location and Deck routes the Riftbound runtime declares (#683 WP-B, WP-C and WP-E1, `docs/planning/shared-core/game-runtime.md`). The gateway forwards every path under the prefix; the table lists the ones the backend serves.

| Public path (browser to gateway) | Riftbound backend path |
| --- | --- |
| `GET /api/riftbound/catalog/sets` | `GET /api/catalog/sets` |
| `GET /api/riftbound/catalog/editions?q=&set=&page=` | `GET /api/catalog/editions?q=&set=&page=` |
| `GET /api/riftbound/catalog/editions/{id}` | `GET /api/catalog/editions/{id}` |
| `GET /api/riftbound/collection/holdings?location_id=&sort=&name=&set_id=&type=&domain=&energy_min=&energy_max=&power_min=&power_max=&cursor=` | `GET /api/collection/holdings?…` |
| `GET /api/riftbound/collection/editions/{id}`, `/collection/sets?location_id=`, `/collection/revision` | the same paths under `/api/collection/` |
| `GET /api/riftbound/location-tree` | `GET /api/location-tree` |
| `POST /api/riftbound/holdings/batch` | `POST /api/holdings/batch` |
| `POST /api/riftbound/moves/manifests`; `PUT /api/riftbound/moves/manifests/{id}/items`; `DELETE /api/riftbound/moves/manifests/{id}`; `POST /api/riftbound/moves/manifests/{id}/commit` and `/remove` | the same paths under `/api/moves/` |
| `POST /api/riftbound/moves/sort` | `POST /api/moves/sort` |
| `GET /api/riftbound/moves/undo`; `POST` and `DELETE /api/riftbound/moves/undo/{id}` | the same paths under `/api/moves/` |
| `POST /api/riftbound/location-tree` and `/location-tree/batch`; `PATCH` and `DELETE /api/riftbound/location-tree/{id}` | the same paths under `/api/location-tree` |
| `GET` and `POST /api/riftbound/decks`; `GET`, `PATCH` and `DELETE /api/riftbound/decks/{id}`; `PUT /api/riftbound/decks/{id}/cover`; `POST /api/riftbound/decks/{id}/deck-list/changes` | the same paths under `/api/decks` |
| `GET /api/riftbound/decks/{id}/format-checks?as_of=` | `GET /api/decks/{id}/format-checks?as_of=` |
| `GET`, `POST`, `PUT` and `DELETE /api/riftbound/decks/{id}/publication`; `PATCH /api/riftbound/decks/{id}/publication/visibility` | the same paths under `/api/decks` |
| `GET /api/riftbound/publications`; `DELETE /api/riftbound/publications/{token}`; `PATCH /api/riftbound/publications/{token}/visibility` | the same paths under `/api/publications` |
| `GET /api/riftbound/public/decks/{token}`, `…/versions/{version}/format-checks` and `…/versions/{version}/cost`; `GET /api/riftbound/public/art/{printing_ref}/{size}`, all without a session | the same paths under `/api/public/` |
| `/api/riftbound` and `/api/riftbound/` (bare, with or without the trailing slash) | 404, no upstream call |

The branch runs before the generic `/api/` branch, so a `/api/riftbound` path never reaches the Pokémon upstream.

**One namespace, read twice.** The URL parser resolves dot segments and reads a backslash as a slash, so the gateway decides whether a request is in the `/api/riftbound` namespace on the raw request target and again on the normalised path. If the two disagree, or the raw target is in the namespace and carries a dot segment (`.` or `..`, raw or percent-encoded in any case), an encoded slash (`%2f`) or backslash (`%5c`, or a literal `\`), the answer is 404 before any same-origin check, session lookup, body read or upstream call. So `/api/riftbound/%2e%2e/loans` and `/api/riftbound\..\loans` never reach the Pokémon upstream, and `/api/catalog/%2e%2e/riftbound/x` never reaches Riftbound. An absolute-form target (`GET http://host/api/riftbound/x`) is read the same way, on the raw path after its authority (cut out by string parsing that neither decodes nor normalises). Riftbound routes are origin-form only: an absolute-form target that is in the namespace on either reading is answered 404, whatever it contains, so `http://host/api/riftbound/%2E%2e/loans` and `http://host/api/catalog/%2e%2e/riftbound/x` are refused and so is the clean `http://host/api/riftbound/x`. Other absolute-form targets, and `*` and authority-form targets, are handled as before. Other targets are handled as before; `/api//riftbound/x` is a Pokémon path, and `/api/riftbound//x` is forwarded as `/api//x`. Paths that only contain the word deeper in, such as `/api/catalog/search?q=riftbound`, or that merely begin with it, such as `/api/riftboundx/…`, are Pokémon paths and behave as before. The nginx location `^/(api|auth)/` already sends the prefix to the gateway, so no proxy change is needed.

When on, the gateway applies the checks the generic `/api/` branch applies to a non-public path: a non-GET/HEAD request must be same-origin (403 otherwise), and a session is required (401 otherwise). [Public paths](#public-paths-1086) are the exception. The response is relayed as the generic text path does it: status, content type and body text, `cache-control: no-store`. Since #1081 only JSON and plain text are relayed, text or CSV from the listed download routes, and a linked card picture's redirect; any other type is answered 503, and the gateway sets `nosniff`. Request bodies are limited to 16,384 bytes (counted in bytes, not characters) and refused with 413 beyond that, before the upstream is contacted.

## Public paths (#1086)

A Riftbound path is public when the path its backend reads starts with `/api/public/`. The gateway decides this on the decoded path, after the refusals above, and sends the backend exactly the path it decided on. So a spelling can't be public to the gateway and private to the backend.

- **No session and no identity.** The gateway never looks up a session, whatever cookies arrive, and sends no `x-internal-*` header.
- **`GET` only.** Any other method answers 405 before a lookup, a body read or an upstream call, whichever origin sent it. Pokémon's public paths still answer 403 to another origin first.
- **Its own limits.** 120 reads and 600 pictures a minute for each visitor (an IPv4 address or an IPv6 /64 network), counted apart from Pokémon's. Past a limit the answer is 429 with `Retry-After`.
- **One redirect.** A public picture's redirect goes on to the browser only at TCGplayer's exact address shape, as for signed-in pictures.
- **No link in the log.** The gateway logs the route's template, or a fixed name when the backend gave none.

## Off by default

`RIFTBOUND_API_ORIGIN` names the Riftbound backend's origin. The gateway keeps only the origin of the value (`new URL(value).origin`, http or https), so a trailing slash or a path in the setting cannot change the upstream path. Unset, empty or unparsable (the default is unset), every `/api/riftbound` path answers 404 `{ "error": "Not found" }`, the gateway contacts no upstream and makes no session lookup. The setting appears in no compose, systemd, Docker, nginx, env-example, GitHub workflow or other deploy file, nor in `scripts/release_runtime.py` (`tests/tooling/test_proxy_config.py` checks `deploy/`, `.github/workflows/`, that script, the compose files and `.env*`); only tests set it, with a synthetic origin.

The setting name, the 404 body (the gateway's existing not-found shape) and requiring a session are reversible choices made in this slice, not owner decisions. So are these two:

- Every ambiguous or disagreeing target (see "One namespace, read twice") is refused with 404, instead of being normalised and routed.
- Empty segments are forwarded as they are: `/api/riftbound//x` becomes `/api//x`.

Known limit: a double-encoded dot (`%252e`) and a matrix-style dot segment (`..;`) are not dot segments to the gateway, so they stay inside the Riftbound namespace and are forwarded as they are. That is only a risk if a proxy that understands path parameters or decodes twice is ever placed in front of the Riftbound backend.

## No identity is forwarded yet

The gateway sends the Riftbound backend no `x-internal-user`, `x-internal-time`, `x-internal-signature` or budget header, drops any such header the client sends, and never signs with `INTERNAL_AUTH_SECRET` (Pokémon's key). It reads or creates no Riftbound key. The backend checks a signed user on every Catalog route, so it answers 401 and the gateway relays that. The route is therefore not usable until identity propagation is decided. The gateway still requires a session first, so an anonymous caller is refused before the backend is contacted.

## Next decisions (not started)

1. Identity propagation (#531, IM-16): how the signed user reaches the Riftbound backend, and what the gateway then signs.
2. Key provisioning: creating, storing and rotating `RIFTBOUND_INTERNAL_AUTH_SECRET`, with the owner's approval.
3. A generated web client for the Riftbound OpenAPI and a thin frontend adapter (below).
4. Facets: card type, domain, energy cost and power cost are served (#883). Orientation (D4) is not.
5. Deployment: setting `RIFTBOUND_API_ORIGIN` on a real host, and running the Riftbound entry there.

## Future web adapter must handle

The adapter turns the real API into the `CatalogReader` shape in `web/src/games/riftbound/catalog.ts` (the #660 frontend branch).

- **Unsupported filter hash fields.** Done (#883): the API takes every filter the address holds. A value it would refuse is dropped rather than sent.
- **Missing metadata.** `art` can be null, a set `code` can be an empty string, and an Edition can have no domain, type or cost. The adapter and screens must render without them.
- **A stale page position with a positive total.** A page past the end returns no Editions with the real `total`. When `total > 0` and `page > pages`, clamp to the last page, as the fixture view does, and read that page.
- **Finish key labelling.** `finish` is a raw key (`normal`, `foil`, `metal`, or `unspecified`). The adapter maps it to a display label; two finishes of one Printing are two Editions with the same `printing_id`.
