# Identity propagation from the gateway to a game backend

**Status:** decided by the owner on 2026-12-05, for [#531](https://github.com/ry-cen/prizecheck/issues/531) (O1) and the
M7 milestone of [#683](https://github.com/ry-cen/prizecheck/issues/683), which [#772](https://github.com/ry-cen/prizecheck/issues/772)
is blocked on. The record is the third amendment to [ADR 0023](../../adr/0023-split-core-and-games-by-composition.md),
proposed until this document's pull request merges. This document changes no code, creates no key and touches no
database.

**Owner decision, 2026-12-05.** Ryan answered each [owner question](#owner-questions) with the recommended answer:

1. Option A. The gateway signs Riftbound requests with the existing `x-internal-*` headers under
   `RIFTBOUND_INTERNAL_AUTH_SECRET`, through one upstream path shared with Pokémon. Pokémon requests stay byte-identical.
2. The gateway refuses to start when Riftbound is on and its key is missing, short, or equal to `INTERNAL_AUTH_SECRET`
   or `BETTER_AUTH_SECRET`. The deploy preflight checks first, and the startup refusal is the backstop.
3. O1 carries the user id only. No owner fact, Handle or Display Name. IM-3, IM-4, IM-5, IM-7, IM-16 and IM-17 wait
   for M8 owner or social routes.
4. O1 keeps the 16 KiB cap. Collection Import limit parity is its own ticket.
5. The record is a third amendment to ADR 0023.
6. Rotate the key by replacing it in the dev env file and restarting the gateway and `riftbound-api` together, accepting
   one 400 `INVALID_CURSOR` on open pages. Creating the key stays with O2 and D3.

The follow-up tickets are [#785](https://github.com/ry-cen/prizecheck/issues/785) (O1 transport and relay removal),
[#786](https://github.com/ry-cen/prizecheck/issues/786) (key-separation checks) and
[#787](https://github.com/ry-cen/prizecheck/issues/787) (Collection Import limit parity). They cite `dev` at `18736ef1`,
where the Riftbound branch of `auth/src/server.ts` and the preflight key checks sit at new line numbers. The analysis
below is unchanged and keeps its `b8322377` citations.

**Evidence:** `dev` at `b8322377b1911713f894b27261d442b71790483a`. Every `path:line` citation is at that commit. No
database was read, so schema facts come from migration text.

**Earlier records.** [identity-migration-decisions.md](identity-migration-decisions.md) (IM-1 to IM-18, slices S1 to
S10) describes `dev` at `434f5b7a` and is kept as history. The old work packages WP-A, WP-C, WP-D and WP-E, and
[split-map](split-map.md) section 5's "Design B", are historical options, not approved architecture. The
[design brief](design-brief.md) is history too. [ADR 0023](../../adr/0023-split-core-and-games-by-composition.md) and its
2026-11-09 and 2026-11-16 amendments are current. This document reuses the earlier framing where the code still matches
it and says where the code has moved on.

## Summary

- **What is blocked.** The gateway forwards no identity to the Riftbound backend (`auth/src/server.ts:634-638`), so every
  signed-in Riftbound read answers 401. M7 cannot ship a working Riftbound page on the dev host until the gateway sends a
  signed collector id.
- **What Riftbound needs is small.** The Riftbound backend asks for one fact, the collector's user id, signed with its
  own key. It serves no owner routes and no Handle or Display Name routes, and its database holds no sign-in tables. So
  O1 can be decided on its own. The shared-identity questions (who writes Handles, how a backend proves the owner, a
  change feed) are needed only when Riftbound gains social routes, which #683 puts in M8, or owner routes.
- **Recommendation, approved 2026-12-05.** Option A, below. The gateway signs Riftbound requests with the existing
  `x-internal-*` scheme under `RIFTBOUND_INTERNAL_AUTH_SECRET`, through one upstream transport that Pokémon and Riftbound
  share. Key separation is checked at gateway startup and in the deploy preflight. The Riftbound verifier already
  implements this scheme, and Pokémon's requests stay byte-identical.

## As built

### Identity tables

Two databases exist in code. The gateway and the Pokémon API share one (`DATABASE_URL`, `auth/src/auth.ts:15`, `compose.deploy.yml:24`). The Riftbound backend has its
own (`RIFTBOUND_DATABASE_URL`, `api/app/games/riftbound/db.py:8-10`), built by its own entry from the core and Riftbound
tracks (`scripts/migrate_riftbound.py:17-25`).

| Object | Pokémon database (root track) | Riftbound database (core and riftbound tracks) |
| --- | --- | --- |
| `"user"`, `session`, `account`, `verification` | `migrations/002_auth.sql:1-13`. Better Auth owns them | Absent. The core baseline leaves auth objects out (`migrations/core/000_baseline.sql:12-14`) |
| `owner_binding` | Singleton, foreign key to `inventory_owner` (`migrations/001_inventory.sql:16-20`) | Absent (`000_baseline.sql:12-13`) |
| `auth_send_event` | `001_inventory.sql:21-28` | Absent |
| `auth_rate_event` | `migrations/040_auth_rate_event.sql:5-13` | Absent |
| `operations_counter` | `migrations/019_operations.sql:20`, names widened in `040_auth_rate_event.sql:15-16` | Present, same shape (`000_baseline.sql:679-684`). Nothing in the gateway writes it |
| `inventory_owner` | `001_inventory.sql:1-4` | Present (`000_baseline.sql:339`) |
| `collector_profile` (Handle, Display Name) | `migrations/100_collector_profile.sql:8-14`, with later game columns | Present (`000_baseline.sql:177-188`) |
| `released_handle` | `100_collector_profile.sql:18-21` | Present (`000_baseline.sql:749`) |
| Trigger: `"user"` insert makes `inventory_owner` and Unsorted | `migrations/020_signup.sql:1-12` | Absent |
| Trigger: `inventory_owner` insert makes a profile with a random Handle | `100_collector_profile.sql:89-96` | Present (`000_baseline.sql:1109-1127`, `:2857`) |

Better Auth's `"user".id` is the collector id everywhere. Pokémon's `inventory_owner.user_id` holds it, and so does
Riftbound's. Riftbound has no foreign key to `"user"`, so its rows key on an opaque id that only the gateway can vouch
for.

### Handle and Display Name writes

| Write | Where | Notes |
| --- | --- | --- |
| Display Name change | `api/app/core/social/profile.py:178-194`, `UPDATE` at `:191` | Under the owner lock, idempotent by key |
| Handle change | `profile.py:213-272`, `UPDATE`s at `:236` and `:264` | Format, filter, 30-day limit, hourly attempt limit (`handle_lookup_event`, `:250`), then the taken check against `collector_profile` and `released_handle` (`:254-256`) |
| Released Handle hold and prune | `profile.py:260-263` | 30 days |
| Generated Handle and placeholder Display Name `Collector` | `create_collector_profile`, `000_baseline.sql:1109-1127`, through the `inventory_owner` trigger | Runs on first touch in both databases |

The profile routes are mounted by the Pokémon app only (`api/app/games/pokemon/app.py:55`, `:90`). The Riftbound app
mounts its Catalog routes and the core capability routes (`api/app/games/riftbound/app.py:9`,
`api/app/games/riftbound/runtime.py:28-30`), none of them social. So a Riftbound database makes a local random Handle on
first touch (`api/app/core/inventory/locations.py:29`, `api/app/core/inventory/holdings.py:106`), and nothing reads or
shows it.

### Owner authorization

- **Pokémon API.** `require_owner` reads the singleton `owner_binding` on the game connection and answers 403 otherwise
  (`api/app/identity.py:35-39`). The signed request carries no owner fact. Callers include the operations panel
  (`api/app/operations.py:61`) and the Card Report admin routes (`api/app/core/social/reports.py:353`, `:372`).
- **Binding.** `scripts/bind_owner.py:10-15` checks `"user"`, then inserts `inventory_owner` and `owner_binding` in the
  Pokémon database.
- **Gateway.** The sign-up gate reads `owner_binding` joined to `"user"` (`auth/src/auth.ts:134-148`). This is the
  gateway reading a table the API also owns.
- **Riftbound backend.** No route calls `require_owner`, and its database has no `owner_binding`. A Riftbound owner
  route would deny everyone today.

### The gateway's signed headers to the Pokémon API

- **When.** Every `/api/` request except `/api/public/*` and `/api/health` needs a session (`auth/src/server.ts:693-700`).
  The gateway builds a fresh header map, so client `x-internal-*` headers never pass (`:719-724`).
- **What is signed.** `HMAC-SHA256(INTERNAL_AUTH_SECRET, METHOD \n path \n sha256(body) \n user_id \n unix_seconds)`, hex
  (`server.ts:710-718`). Headers `x-internal-user`, `x-internal-time` and `x-internal-signature` (`:721-723`). The
  path is the upstream path, after the `/api/pokemon` rewrite (`:343-347`). The query string is not signed.
- **No nonce, no audience.** A captured request verifies for 30 seconds on any backend that holds the same key.
- **How the API verifies.** `verified_user` recomputes the message from `request.url.path` and the body, allows 30
  seconds of skew in either direction, and compares in constant time (`api/app/identity.py:10-32`).
- **Budget signature.** Budgeted routes carry a second, separately prefixed signature under the same key:
  `budget \n METHOD \n path \n body hash \n caller \n ms \n epoch_ms` (`server.ts:727-747`), checked by
  `trusted_budget` with a 30-second window (`api/app/core/prices/price_budget.py:29`, `:74-75`, `:82-102`). It shows the
  pattern for adding a fact without changing the identity message.
- **Edge stripping.** nginx blanks every `X-Internal-*` identity and budget header (`deploy/docker/nginx.conf:41-47`),
  and only `web` publishes a port (`compose.deploy.yml:151`).
- **Key checks.** The gateway refuses to start without `INTERNAL_AUTH_SECRET` (`server.ts:49-58`). The deploy preflight
  requires it set, not a placeholder, and at least 32 characters (`deploy/host/prizecheck-deploy.sh:699-709`). The same
  key also signs Pokémon's pagination cursors.

### What the Riftbound backend expects

- `app.riftbound_main` is local and test only, reads `RIFTBOUND_DATABASE_URL` and `RIFTBOUND_INTERNAL_AUTH_SECRET`, and
  never reads `DATABASE_URL` or `INTERNAL_AUTH_SECRET` (`api/app/riftbound_main.py:1-5`).
- Its verifier is the Pokémon scheme with Riftbound's key: same three headers, same message, 30-second skew, plus
  stricter header parsing (`api/app/games/riftbound/identity.py:17-46`). Core routes reach it through
  `GameRuntime.verify` (`api/app/core/game_runtime.py:70-77`, `runtime.py:25`). The Catalog router requires it on every
  route (`api/app/games/riftbound/catalog/browse.py:31`).
- Its cursor key is HMAC-SHA256 of its gateway key over a fixed label (`runtime.py:20`, `:26`), so a cursor never crosses
  games even when both keys are equal (`api/tests/test_game_runtime.py:273-275`).
- Its tests already refuse a request signed with Pokémon's key, a stale or future stamp, another path and another method
  (`api/tests/test_riftbound_catalog_read_api.py:101-105`).

So the backend half of option A exists and is tested. Only the gateway half is missing.

### The gateway's Riftbound branch today

`server.ts:611-660` is a separate branch ahead of the generic `/api/` branch. It is off unless `RIFTBOUND_API_ORIGIN`
parses (`:44`, `:614-619`), requires same-origin for writes and a session for every path (`:620-628`), caps bodies at
16 KiB (`:629-633`), rewrites `/api/riftbound/<rest>` to `/api/<rest>` with the query kept (`:642-646`), and relays the
answer as text (`:647-659`). It sends no identity on purpose (`:634-638`), and `auth/tests/riftbound-gateway.test.ts:232-246`
pins that. An upstream failure falls to the shared catch and answers 503 (`:881-885`).

It does not share the generic branch's per-route handling. Riftbound's Collection Import start is therefore capped at
16 KiB at the gateway, where Pokémon's takes 5 MiB, and its attachment downloads are relayed as text
(`api/app/core/imports/collection_import_routes.py:55-58`). That gap is outside O1, but a shared transport is the place
to close it ([question 4](#owner-questions)).

### The test relay

`web/tests/support/riftbound-stack.ts` stands in for the missing hop (`:4-8`). The real gateway points
`RIFTBOUND_API_ORIGIN` at a relay (`:349`), and the relay:

- refuses any request that already carries an `x-internal-*` header (`:246-253`);
- signs `relay.principal`, a synthetic id the spec chooses, not the signed-in collector's id (`:275`);
- signs the percent-decoded path, as Starlette reads it, with the Pokémon message format (`:265-281`);
- uses a per-run random key that only the backend receives (`:190`, `:222-225`); the gateway never gets a Riftbound key
  (`:77-83`).

Five specs set the principal to act as a chosen collector, for example `web/tests/riftbound-connected-stale.spec.ts:40`
and `:272-283`, and one runs the relay unsigned to prove the 401 (`web/tests/riftbound-connected.spec.ts:386`).

### Gateway counters

| Counter | Where it lives | Who reads it |
| --- | --- | --- |
| Sign-in sends (`auth_send_event`) | Pokémon database, written by `allowedSend` (`server.ts:238-279`) | Pokémon operations panel (`operations.py:75`) |
| Sign-up and start limits (`auth_rate_event`) | Pokémon database (`auth/src/rateLimits.ts:58-69`) | Pokémon operations panel (`operations.py:76`) |
| `sign_in_delivered`, `sign_in_failed`, `too_many_sign_ups` in `operations_counter` | Pokémon database (`server.ts:281-291`, `rateLimits.ts:34-35`) | Pokémon operations panel (`operations.py:77`) |
| Public read limits | Gateway memory, per process (`auth/src/publicReads.ts:3-9`) | Nobody. Riftbound has no public routes |
| API request counts | Each game's own `OperationCounter` (`runtime.py:27`) | That game |

None of these move or change under O1. Riftbound requests add no gateway counter.

### Cross-database dependencies

These would break if the identity tables and a game's data lived in different databases. None of them blocks O1,
because O1 keeps sign-in where it is and Riftbound already runs in its own database.

| Dependency | Where | Effect of a split |
| --- | --- | --- |
| Sign-up creates `inventory_owner` and Unsorted in the same transaction as `"user"` | `020_signup.sql:1-12` | Riftbound never had it. It creates both lazily on first touch (`locations.py:29-32`, `holdings.py:106`) |
| First touch generates a local Handle | `100_collector_profile.sql:89-96`, `000_baseline.sql:2857` | Harmless while Riftbound serves no social routes. It becomes the IM-5 and IM-17 problem when it does |
| `owner_binding` references `inventory_owner` | `001_inventory.sql:16-20` | Riftbound has neither the table nor owner routes |
| The operations panel reads auth tables in the same statement as game tables | `operations.py:69-76` | Pokémon only. Breaks only if auth leaves the Pokémon database (IM-2) |
| The gateway's sign-up gate reads `owner_binding` | `auth.ts:134-148` | Pokémon only. Breaks only if auth leaves the Pokémon database |
| One `pg_dump` is one consistent snapshot of sign-in and Pokémon data | deploy backup | Riftbound's data is a second dump with no shared snapshot. Acceptable, because its rows reference the collector id only. OPS-3 tracks the dump |
| Account deletion | None exists | A future deletion must reach every game database. Out of scope here |

## The options

All options share these requirements:

- **One transport.** Pokémon and Riftbound requests go through one upstream code path in `server.ts`, picked from a
  small table of upstreams: origin, key, path mapping, and which per-route features apply. The separate Riftbound
  `fetch` and relay at `:629-659` go away. The namespace refusal (`:145-162`) and the off switch stay.
- **Sign what the backend sees.** The signed path is the rewritten `/api/<rest>`, as the backend's `request.url.path`
  reads it. Starlette decodes percent-escapes in that path, while the gateway's `URL.pathname` keeps them. Riftbound's
  path parameters are UUIDs today, so the two agree. A test must pin the rule (not verified with a non-ASCII path).
- **Pokémon tables stay Pokémon's.** The budget, import, art and public tables match upstream paths literally, so a
  rewritten Riftbound path such as `/api/decks/{id}/cost` could match one. Each upstream gets its own per-route features;
  Riftbound starts with none.
- **Key separation.** `RIFTBOUND_INTERNAL_AUTH_SECRET` must never equal `INTERNAL_AUTH_SECRET`. See
  [Key separation](#key-separation-under-every-option).

### Option A: the existing signed headers, with Riftbound's key

The gateway sends `x-internal-user`, `x-internal-time` and `x-internal-signature` to Riftbound, with today's message,
signed with `RIFTBOUND_INTERNAL_AUTH_SECRET`. The gateway reads that key only when `RIFTBOUND_API_ORIGIN` is set.

- **Backend change.** None. `api/app/games/riftbound/identity.py` already verifies this.
- **Pokémon change.** None. The Pokémon message, key and headers stay byte-identical, and
  `riftbound-gateway.test.ts:285-311` already checks Pokémon signing with Riftbound on and off.
- **Replay exposure.** As Pokémon's today. A captured request verifies for 30 seconds on Riftbound only, and its query
  string can be changed. Capturing one needs access inside the compose network, because nginx strips the headers at the
  edge and only `web` publishes a port. Riftbound's writes carry idempotency keys (for example `holdings.py:33`, `:51`), so a replayed write returns
  the stored answer and applies nothing twice.
- **Audience.** Given by the key alone. With distinct keys, a Riftbound request fails on Pokémon and the reverse. With
  equal keys, a request to `/api/catalog/sets` would verify on both, so the separation checks below are load-bearing.

### Option B: a replay-hardened message

The gateway signs a versioned message with more of the request in it, for Riftbound only or for both games:
`prizecheck-identity-v1 \n audience \n METHOD \n path \n query \n sha256(body) \n user_id \n unix_seconds \n request_id`.

| Addition | What it stops | Cost |
| --- | --- | --- |
| Version prefix and audience (`riftbound`) | Cross-backend replay even with equal keys | A second message format in the gateway and verifier |
| Query string | Changing a captured read's filters | Canonical query encoding in both languages, tested |
| Request id with a seen-id store | Any replay inside the window | State. See below |

- **Nonce store.** In memory, it is per process. The API image runs one uvicorn process (`deploy/docker/api.Dockerfile:34`),
  but a restart empties the store, and a second process would not share it. In the Riftbound database, it adds a write
  to every read, a table to prune, and a hard dependency that turns a slow write into failed reads.
- **Pokémon change.** None if B covers Riftbound only. If B covers both, `api/app/identity.py`, the budget signature
  and the 17 API test files that sign requests change (`rg -l x-internal-signature api/tests`), and a dual-accept window
  is needed for the rollout.
- **Backend change.** A new verifier in `api/app/games/riftbound/identity.py` and new cases in its tests. Cheap now,
  because nothing deployed verifies Riftbound requests yet.

### Option C: a short-lived signed token per request

The gateway mints a compact token (JWT-like: `sub`, `aud`, `iat`, `exp`, `jti`) and sends it in one header.

- **If the token is not bound to the request,** it is a bearer token, replayable on any Riftbound route until `exp`.
  That is weaker than A.
- **If it is bound** (method, path, body hash in the claims), it is option B in a different encoding, with a JOSE parser
  in Python and TypeScript to keep in step.
- **Asymmetric keys** (Ed25519, backend holds the public key) would stop a compromised backend from minting tokens. With
  one key per backend, a compromised Riftbound backend can only forge requests to itself, so this buys nothing today.

### Other options considered and rejected

| Option | Why not |
| --- | --- |
| The backend reads the session table | The Riftbound role would need credentials on the Pokémon database, and Python would have to verify Better Auth's signed cookie with `BETTER_AUTH_SECRET`. That breaks the database separation in ADR 0023's 2026-11-09 amendment and `riftbound_main.py:3-4`. A Pokémon database outage would take Riftbound down |
| The backend asks the gateway (session introspection) | Every backend receives the session cookie, a sign-in credential. Adds an internal route and a round trip per request |
| An unsigned `x-internal-user` on the private network | Any container on the network could claim any collector |
| A signed owner flag or Handle in the message (Design B's `x-internal-owner`) | Riftbound has no owner or social routes to use it. It belongs to the later identity work, not O1 |

### Failure modes

| Event | A | B | C |
| --- | --- | --- | --- |
| Gateway restart | No effect. Stateless | No effect. A nonce store lives in the backend | No effect with a configured key. A key generated at startup would void tokens in flight |
| Backend restart | No effect | An in-memory nonce store empties, so requests captured before the restart replay for up to 30 s | No effect |
| Clock skew over 30 s | Every Riftbound request 401. Gateway and backend share one host clock today; separate servers need NTP | Same | Same, against `exp` |
| Key missing at the gateway | Refuse to start (proposed, [question 2](#owner-questions)) | Same | Same |
| Key missing at the backend | Every request 401 (`api/app/games/riftbound/identity.py:31-32`); proposed startup refusal | Same | Same |
| Keys mismatched | Every request 401. The page loads and every read fails. The planned D8 smoke check catches it | Same | Same |
| Keys equal | Cross-backend replay possible for 30 s. Refused by the checks below | Audience stops it | `aud` stops it |
| Backend down | Gateway answers 503 (`server.ts:881-885`) after the session check | Same | Same |
| Key rotation | Restart gateway and Riftbound backend together. Riftbound cursors fail once with 400 `INVALID_CURSOR` | Same | Same |

### Key separation under every option

`RIFTBOUND_INTERNAL_AUTH_SECRET` must never equal `INTERNAL_AUTH_SECRET`. Nothing checks this today. Proposed checks:

1. **Gateway startup.** When `RIFTBOUND_API_ORIGIN` parses, require `RIFTBOUND_INTERNAL_AUTH_SECRET` of at least 32
   characters, different from `INTERNAL_AUTH_SECRET` and `BETTER_AUTH_SECRET`, or refuse to start, as `server.ts:49-58`
   does for the required keys. When it is unset, the key is not read and a Pokémon-only host is unchanged.
2. **Riftbound backend startup.** Refuse to start without a key of at least 32 characters. It cannot compare keys,
   because it never receives Pokémon's (`riftbound_main.py:3-4`). Keep it that way.
3. **Deploy preflight.** When the `riftbound` profile is on, extend `prizecheck-deploy.sh:699-709`: the key is set, not a
   placeholder, at least 32 characters, and differs from `INTERNAL_AUTH_SECRET` and `BETTER_AUTH_SECRET`. The deploy stops
   before anything changes. This lands with #772 part 2.
4. **Compose test.** A `tests/tooling` check that `riftbound-api` receives only the Riftbound key, the Pokémon `api` never
   receives it, and only the gateway receives both.

### How each option is tested

| Layer | A | B | C |
| --- | --- | --- | --- |
| API unit | Existing Riftbound verifier cases (`test_riftbound_catalog_read_api.py:101-105`) unchanged | New cases: wrong audience, changed query, reused request id, old format | New cases: bad `aud`, expired, unbound token on another route |
| Auth suite | Flip `riftbound-gateway.test.ts:232-246` to assert headers signed with the Riftbound key for the session's user over the rewritten path; spoofed headers still dropped; Pokémon headers byte-identical; startup refusal with a missing, short or equal key | As A, plus the new message | As A, plus token minting |
| Cross-language | One fixed vector (method, path, body, user, stamp, key) checked in an auth test and an API test | Vectors including query encoding | Vectors for the token encoding |
| Browser | Replace the relay: point `RIFTBOUND_API_ORIGIN` at the backend and give the gateway the run's key. Specs sign in as real collectors instead of setting `relay.principal`; the unsigned-relay case becomes a gateway-without-key startup case | Same | Same |
| Smoke | D8 (`scripts/riftbound_dev_smoke.py`): signed out 401, signed in `GET /api/riftbound/catalog/sets` 200 | Same | Same |

The browser change is the largest. Specs that switch principal mid-test (for example
`riftbound-connected-collection.spec.ts:920-932`) need a second signed-in collector, and fixtures that seed data for a
synthetic principal must seed it for the signed-in collector's id.

### Recommendation, approved 2026-12-05

**Option A, through one shared transport, with the four key-separation checks.**

- Both sides already implement it. Pokémon's requests use it today, and the Riftbound verifier and its tests exist.
  The only new code is the gateway half and the checks.
- Pokémon is untouched. Its message, key and headers stay byte-identical, which the auth suite already pins.
- What B adds defends against an attacker already inside the compose network, who can read responses directly. Distinct
  keys give the audience separation, and the checks make distinct keys a startup condition, not a convention.
- A nonce store adds state, a restart gap and a per-read write for that marginal gain.
- C adds a token format to two languages for no property A or B lacks here.

If Ryan wants defence in depth anyway, the cheaper step is B's audience and query lines for Riftbound only, without a
nonce, done now while nothing deployed verifies Riftbound requests.

## Migration tracks and rollback: done and open

#531 asks for these designs. They are listed here as status, not executed. O1 needs none of them: sign-in stays in the
Pokémon database, and Riftbound already has its own.

| #531 item | Done at `b8322377` | Still open |
| --- | --- | --- |
| Migration tracks | Decided in ADR 0023's 2026-11-09 amendment (IM-11, IM-12). `scripts/migration_tracks.py` applies tracks, records path-qualified names and refuses nested files (`:1-24`). Pokémon's entry runs root to the `162` cutoff, records core, then the rest (`scripts/migrate.py:22-27`). Riftbound's runs core, then `migrations/riftbound/` (`scripts/migrate_riftbound.py:17`). Tests: `api/tests/test_migration_tracks.py`, `tests/tooling/test_migration_tracks.py`, `api/tests/test_riftbound_migrate.py` | No auth track: `migrations/auth/` does not exist. Riftbound migrate, health and rollback on a host (OPS-2, OPS-6) |
| Existing migrations stay immutable | `compatible()` refuses a changed or removed file across every track (`scripts/release.py:105-127`). Duplicate numbers are refused, with the `161` pair allowed (`scripts/check_guardrails.py:394-397`) | None found |
| Fresh core baseline | `migrations/core/000_baseline.sql` and its manifest, proved against Pokémon's history by `api/tests/test_core_baseline.py` (`000_baseline.sql:1-18`) | None in code |
| Populated-database upgrade | Pokémon records the baseline without running it after the manifest check (`migrate.py:22-27`). The deploy reads pending files through the tracks (`prizecheck-deploy.sh:1494-1504`) | Whether dev and production have recorded `core/000_baseline.sql` (needs a read-only ledger query by Ryan) |
| Cutover verification | Nothing. No auth database exists, and S8's copy, verify and copy-back tooling was never built | All of it, and only if an auth database is approved |
| Rollback | Pokémon: previous images on the newer schema, or the pre-release dump (unchanged). O1: unset `RIFTBOUND_API_ORIGIN` (404 again) or revert the gateway; no data changes | Per-game rollback pointers and game-aware backup and restore (OPS-3, OPS-4, OPS-6) |

The remaining identity decisions from [identity-migration-decisions.md](identity-migration-decisions.md) stay open and
off the M7 path: IM-1 and IM-2 (seam, checker, counters), IM-3, IM-4 and IM-16 (shared Handle and Display Name writes),
IM-5 and IM-17 (change feed and mirror), IM-7 (owner proof in a second backend), IM-8 to IM-10 and IM-18 (deletion and
restore), and IM-15 (rollback window). IM-6, IM-11, IM-12, IM-13 and IM-14's hosting half were decided on 2026-11-09.

## Owner questions

1. **Transport scheme for O1.** A: existing signed headers with Riftbound's key. B: a hardened message (audience and
   query, with or without a request-id store), for Riftbound only or both games. C: a signed token per request.
   *Recommended:* A. **Answered 2026-12-05:** A.
2. **Key separation and what a bad key does.** (a) The gateway refuses to start when Riftbound is on and its key is
   missing, short or equal to `INTERNAL_AUTH_SECRET` or `BETTER_AUTH_SECRET`; the deploy preflight catches the same
   first. (b) The gateway keeps `/api/riftbound` off (404) and logs, so sign-in keeps working. *Recommended:* (a). It
   matches how the gateway treats its other required keys, and the preflight stops a bad env file before any container
   restarts, so the startup refusal is a backstop. With Riftbound off, nothing changes either way. **Answered
   2026-12-05:** (a).
3. **Scope of O1.** Approve O1 as the collector id only, with no owner fact and no Handle or Display Name, as enough for
   M7, and leave IM-3, IM-4, IM-5, IM-7, IM-16 and IM-17 for when Riftbound gains owner or social routes (M8)?
   *Recommended:* yes. **Answered 2026-12-05:** yes.
4. **Riftbound's per-route gateway features.** Through the shared transport, Riftbound could keep today's 16 KiB text
   relay, or get Pokémon's Collection Import limits (5 MiB start, 64 KiB changes) and attachment streaming. Today the
   Riftbound page refuses a file over 16 KiB before upload (`web/src/games/riftbound/connected/collectionImport.ts:16-18`). *Recommended:* keep 16 KiB in the O1 ticket and file the parity as its own ticket, so the
   identity change reviews alone. **Answered 2026-12-05:** keep 16 KiB in O1. Parity is
   [#787](https://github.com/ry-cen/prizecheck/issues/787).
5. **Where the decision is recorded.** A third amendment to ADR 0023, which already holds the per-game keys and lists
   identity propagation as undecided (`0023:45-47`, `:80-81`), or a new ADR 0028. *Recommended:* an ADR 0023 amendment.
   **Answered 2026-12-05:** a third ADR 0023 amendment.
6. **Key rotation.** Rotate `RIFTBOUND_INTERNAL_AUTH_SECRET` by replacing it in the dev env file and restarting the
   gateway and `riftbound-api` together, accepting that open Riftbound pages fail one cursor read with 400
   `INVALID_CURSOR`. *Recommended:* yes. Creating the key stays with O2 and D3. **Answered 2026-12-05:** yes.

## Proposed follow-up tickets

The answers above unblock tickets 1 to 5. Each filed ticket is gated on ADR 0023's third amendment merging.

- Tickets 1 and 3 are [#785](https://github.com/ry-cen/prizecheck/issues/785).
- Tickets 2 and 4, with the gateway startup refusal, are [#786](https://github.com/ry-cen/prizecheck/issues/786). Its
  preflight and compose parts wait for O9 and #772 part 2.
- Ticket 5 is [#787](https://github.com/ry-cen/prizecheck/issues/787). Its 5 MiB start also needs an nginx location, a
  deploy file.
- Ticket 6 stays in [#533](https://github.com/ry-cen/prizecheck/issues/533).

1. **Gateway: one upstream transport that signs Riftbound requests** (after questions 1, 2, 3 and 5). Fold the Riftbound
   branch into the generic upstream path with a per-upstream table. Sign the rewritten path for the session's user with
   `RIFTBOUND_INTERNAL_AUTH_SECRET`. Add the startup refusal. Acceptance: the auth-suite cases in the test table; Pokémon
   headers byte-identical; with `RIFTBOUND_API_ORIGIN` unset, every existing gateway test passes unchanged and the
   Riftbound key is never read. Rollback: revert, or unset `RIFTBOUND_API_ORIGIN`.
2. **Riftbound backend: refuse to start without a 32-character key.** Acceptance: `app.riftbound_main` fails at startup
   with no key or a short one; the existing verifier tests pass. Can land with ticket 1.
3. **Browser stack: replace the signing relay with the real gateway** (after ticket 1). Acceptance: no relay in
   `riftbound-stack.ts`; every `riftbound-connected*.spec.ts` passes signed in as real collectors; the gateway receives
   the run's Riftbound key and the backend never receives Pokémon's.
4. **Deploy key checks** (part of #772 part 2, under O9). The preflight and compose checks from
   [Key separation](#key-separation-under-every-option), points 3 and 4.
5. **Riftbound gateway limits and downloads** (question 4 said so). Give Riftbound its own import limits and
   attachment streaming through the shared transport.
6. **Later, not M7.** The identity ownership slices in #533 (identity-migration-decisions S1 to S9), when Riftbound owner
   or social routes are scheduled.

## Not verified

- Signature agreement for a percent-encoded or non-ASCII Riftbound path. Read from code, not run.
- Whether dev or production has recorded `core/000_baseline.sql` in `schema_migration`.
- Clock behaviour if the games move to separate servers, as ADR 0023's 2026-11-09 amendment allows.
- The count of specs and fixture changes the relay removal needs, beyond the call sites named above.
