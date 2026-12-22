# Split the backend into a game-free core and games, by composition

**Status:** accepted 2026-10-29 (branch `refactor/shared-core`, issue [#421](https://github.com/ry-cen/prizecheck/issues/421)). Design: [design brief](../planning/shared-core/design-brief.md) D11 to D13. Module map: [split map](../planning/shared-core/split-map.md). The identity design is not decided here.

**Context.** `api/app` has one game, Pokémon, and a second one is planned: Riftbound. Pokémon content is spread through the flat module list: catalog, price marketplace mapping, format rules, imports and exports, and Pokémon values inside otherwise generic code such as the TCGdex source, `'USD'`, the allowed art hosts and the `CardKind` types. A second game cannot reuse the generic parts without copying them or editing them in place. Earlier drafts solved this with a `GAME` setting, a registry, and protocols that each game implements. They designed for a second game that does not exist yet.

**Decision.**

- **Core is a library.** `api/app/core/**` holds game-free pure functions, SQL building blocks and Pydantic models. It never imports a game, a root module or a module still marked mixed, and it holds no game literals. It has no `current()` and knows nothing about the active game.
- **The game composes.** `api/app/games/pokemon/**` owns every route that needs a Pokémon value. It imports core pieces and passes game values in as arguments or SQL fragments at the call site: the price source and currency, the allowed art hosts, card-kind lists, facet SQL and format check results. A core function that needs a game value takes it as a keyword-only parameter with no default, so a missed call site fails loudly.
- **A route goes where its wiring is.** A route module that needs any Pokémon value moves its whole router to the game, so router-internal route order does not change. Core keeps the game-free functions, models and SQL it uses. A Pydantic model with a Pokémon-typed field lives with its Pokémon route. Class names do not change, so the OpenAPI component names do not.
- **No registry, no `GAME` setting, no protocols** (D12). `main.py` mounts the Pokémon app (`app.games.pokemon.app`: `ROUTERS` in today's registration order, and `LIFESPAN_HOOKS`). When Riftbound arrives, `main.py` chooses which game's app to mount. Extract only code that already exists and is game-free; invent nothing for a second game.
- **Root shims keep old names working** (D11). Entry points that tests, scripts or deploy files name by dotted path stay at the `app.<name>` root as thin shims that run the real module when started with `-m`: `app.catalog_import`, `app.catalog_refresh`, `app.price_runner` and `app.host_readiness`. Alias shims at the root keep other old import names working for callers that cannot change, such as the unedited Playwright specs. A root shim may import anything and re-exports nothing else. The root `app.quote_contract` shim binds the Pokémon source and currency.
- **Phasing** (D13). Now: the contract snapshots and the boundary checker, the Pokémon-only files, the splits that composition needs (marketplace prices, quote source, art sources, collection import and the deck-import group, the deck routes, publishing and discovery), and docs. Later, with Riftbound: moving the remaining pure core modules, the reprint rules, `host_readiness`, the migration tracks and identity.
- **Every `/api` path, request and response shape, and the router order are unchanged.** Snapshots of the OpenAPI document and the route table, in match order, are the proof. A change to either is a change to the API contract and needs the owner's approval.
- **The boundary is checked, not remembered.** `scripts/check_python_boundaries.py` fails on an import from core into a game, a root module or a mixed module, and from one game into another. Remaining edges sit in an allow-list that can only shrink. See [verification](../agents/verification.md#python-boundaries).

**Out of scope.** Identity: moving sign-in, sessions and Handles to an auth database, and how Handle writes and the owner flag reach each backend. Split-map section 5 compares two designs and recommends the gateway writing Handles and signing the owner flag (Design B), to be decided when the identity work resumes for Riftbound. The Riftbound game itself, its routes and its gateway routing are not built. The web app is not split.

**Consequences.**

- A move or split changes imports, not behaviour. Tests keep their assertions; only import lines and patch strings change, except for the targeted edits the owner approved.
- Core is game-agnostic in imports only. Its SQL still names Pokémon catalog relations (`catalog_edition`, `catalog_printing` and others), and some modules still carry Pokémon literals until their package lands. A second game must provide relations with those names and shapes, or a later phase puts a contract in front of them.
- `games/pokemon` is the only place that knows Pokémon values. Adding a game adds `games/<game>` and a mount in `main.py`; it does not edit core.
- Migrations are not split. The Pokémon track stays the existing files; migration tracks for core wait for the second game.
- Docs that name a module by path follow it to its new location. The allow-list holds what is left of the old imports (no edges remain; the identity-table SQL lines wait for the identity work) and only shrinks.

**Amendment (2026-11-09, #534): one entry per game, migration tracks, databases and keys.** The owner approved the following on 2026-11-09. Option numbers and IM-, A- and R-IDs refer to the open draft pull requests [#563](https://github.com/ry-cen/prizecheck/pull/563) (`backend-readiness.md`) and [#564](https://github.com/ry-cen/prizecheck/pull/564) (`identity-migration-decisions.md`), which are not yet on `dev`.

_Entry points._

- The backend is composed from a shared core app builder plus a separate application entry point per game, in code. Each entry lists its game's routes and configuration explicitly, and the shape allows more games later.

_Migration tracks._

- Pokémon's existing migration files and history are kept as they are. New databases get separate core and game-specific tracks, and no database runs every game's migrations. Tooling and tests must prove each resulting schema (IM-11).
- Each database gets its own explicit migration command over a shared runner. No runtime setting picks a game (IM-12).
- A clean core baseline is cut now from the existing schema, with automated checks that it matches the intended shared schema and seed data. A new game's database does not replay Pokémon history (IM-13).

_Databases._

- Riftbound gets its own database and its own database role on the same PostgreSQL server as Pokémon. Separation must be tested; how is not decided (IM-14).
- The owner asked to keep a note that the games may later move to separate PostgreSQL servers.

_Keys._

- Pokémon keeps its current gateway-to-backend key, which also signs its pagination cursors. Riftbound gets its own key. Both are separate from the login-session secret (IM-6). No key is created or configured.

_Unchanged today._ The single Pokémon entry, its behaviour and every existing database stay as they are until an implementation slice lands. This amendment changes no code and applies nothing to any live database.

_Supersedes_ these lines of this ADR:

- `:12`, "`main.py` chooses which game's app to mount", and "invent nothing for a second game" as far as the core baseline is concerned, which is cut now;
- `:14`, the migration tracks listed under "Later, with Riftbound";
- `:24`, "a mount in `main.py`";
- `:25`, "Migrations are not split".

It also supersedes the wording in #563 that `main.py` picks the game (`backend-readiness.md` A6 and R13; #563 is not edited), and `docs/planning/shared-core/catalog-data-contract.md:6-7`, "Migrations remain one track" (not edited). The rest of the ADR holds, including no runtime game setting, no registry and no protocols (`:12`).

_Not decided here._

- Public URL prefixes and gateway routing; no `/api/pokemon` or `/api/riftbound` scheme is chosen.
- Deployment topology beyond the database choice above.
- Identity propagation (IM-16), and any auth track or auth install steps.
- The track layout, numbering and guardrail details of #564 IM-11.
- The test harness layout for the databases (the other half of IM-14).
- Generation promotion (#563 C8).
- Provisioning, credentials and live database access each need the owner's separate approval.

**Amendment (2026-11-16, #534): Riftbound's public prefix.** Ryan approved on 2026-11-16: "Riftbound gets its own `/api/riftbound` prefix through the existing gateway; Pokémon's URLs stay unchanged. Identity and key setup are separate."

_Decided._

- Riftbound's public prefix is `/api/riftbound`, served by the existing gateway. Every Pokémon URL stays as it is.
- The gateway maps `/api/riftbound/<rest>` to the Riftbound backend's `/api/<rest>`. The route is off unless the gateway setting `RIFTBOUND_API_ORIGIN` is set, answers 404 when off, and is configured nowhere in deploy files. Details: [public-routing.md](../planning/riftbound-backend/public-routing.md).
- The gateway forwards no identity to the Riftbound backend yet, so that backend answers 401.

_Still not decided._

- Identity propagation (#531, IM-16): how the signed user reaches the Riftbound backend.
- Key provisioning: creating, storing and rotating `RIFTBOUND_INTERNAL_AUTH_SECRET`.
- The generated web client and the frontend adapter.
- D4 facets (domain, type, orientation).
- Deployment and production enablement.

This supersedes the first line under "Not decided here" in the 2026-11-09 amendment, "Public URL prefixes and gateway routing", for the Riftbound prefix and its gateway routing only.

**Amendment (2026-12-05, #531): how a collector's identity reaches Riftbound.** Status: proposed 2026-12-05, accepted when [#776](https://github.com/ry-cen/prizecheck/pull/776) merges. Ryan answered the six owner questions in [identity-propagation-options.md](../planning/shared-core/identity-propagation-options.md#owner-questions) on 2026-12-05, each with the recommended answer, and chose this amendment over a new ADR. That document holds the evidence and the options compared.

_Decided._

- **Transport.** The gateway signs Riftbound requests with the existing `x-internal-user`, `x-internal-time` and `x-internal-signature` headers and message, under `RIFTBOUND_INTERNAL_AUTH_SECRET`, over the rewritten `/api/<rest>` path. Pokémon and Riftbound requests go through one upstream code path, and the separate Riftbound branch goes away. Pokémon's requests stay byte-identical.
- **A bad key stops the process.** With `RIFTBOUND_API_ORIGIN` set, the gateway refuses to start when the Riftbound key is missing, shorter than 32 characters, or equal to `INTERNAL_AUTH_SECRET` or `BETTER_AUTH_SECRET`. The deploy preflight checks the same first, and the startup refusal is the backstop. The Riftbound backend refuses to start without a 32-character key. With the origin unset, the gateway never reads the key.
- **User id only.** The signed request carries the collector's user id. It carries no owner fact, Handle or Display Name.
- **The 16 KiB cap stays** for Riftbound in this change. Collection Import limit parity is a separate ticket.
- **Rotation.** Replace the key in the dev env file and restart the gateway and `riftbound-api` together. Open Riftbound pages then fail one cursor read with 400 `INVALID_CURSOR`, which is accepted.

_Unchanged today._ This amendment changes no code, creates no key and edits no deploy file. The work is [#785](https://github.com/ry-cen/prizecheck/issues/785) (transport), [#786](https://github.com/ry-cen/prizecheck/issues/786) (key checks) and [#787](https://github.com/ry-cen/prizecheck/issues/787) (import limits), under #533.

_Supersedes_ these lines of this ADR, for Riftbound's user id only:

- `:64`, "Identity propagation (IM-16)";
- `:80`, "Identity propagation (#531, IM-16)";
- `:81`, "rotating `RIFTBOUND_INTERNAL_AUTH_SECRET`";
- `:76`, "The gateway forwards no identity to the Riftbound backend yet", once #785 lands.

_Still not decided._

- IM-16 itself, what a backend must prove to change shared identity, with IM-3, IM-4, IM-5, IM-7 and IM-17. They wait for Riftbound owner or social routes (#683 M8).
- Creating and storing the Riftbound key (O2 and D3 in #683 M7).
- The deploy-file changes, under O9.

**Amendment (2026-12-10, #801): what stays at the top of `api/app/`.** The owner decided on 2026-12-10 that `app.db` stays at `api/app/db.py`, as a documented exception to moving game-free modules into `app.core`.

_Decided._

- `app.db` opens the database in `DATABASE_URL`, which holds Pokémon's tables and the identity tables. Core modules may import it, as they do today. Riftbound doesn't: its core routes connect through `GameRuntime.connect`.
- With it, the top of `api/app/` holds only:
  - the entry points `main` and `riftbound_main`;
  - the root shims `catalog_import`, `catalog_refresh`, `catalog_targets`, `public_catalog` and `public_prices` (`:13`);
  - the identity exceptions `identity`, `operations` and `host_readiness`, until the identity work. `host_readiness` is also a root shim.

A new game-free module goes in `app.core`, and a game's module in its game folder. This amendment moves no code.

**Amendment (2026-12-21, #772): Riftbound on the dev host.** The owner can turn Riftbound on for dev with `PRIZECHECK_RIFTBOUND=on` in the host's env file. The deploy script refuses that value on production.

_Decided._

- `compose.riftbound.yml` holds the Riftbound services and the gateway's `RIFTBOUND_API_ORIGIN` and `RIFTBOUND_INTERNAL_AUTH_SECRET`. The deploy script loads it only when the switch is on. A profile inside `compose.deploy.yml` was rejected because Compose requires a disabled service's `${VAR:?}` variables too, and because production renders that file.
- Riftbound's role and database, both `prizecheck_riftbound`, sit on the PostgreSQL server the dev stack already has. No Pokémon database lets the role connect. Pokémon's own role on that server is the superuser, so PostgreSQL cannot refuse it.
- A deploy starts Pokémon first and Riftbound last. Riftbound records its own last good release, so its failure never rolls Pokémon back.

This supersedes "and is configured nowhere in deploy files" (`:75`) for the dev host. [Turn Riftbound on for dev](../operations/riftbound-dev-enablement.md) has the steps.
