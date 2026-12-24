# Connected Riftbound Catalog: local proof (#661)

A local proof, not production identity (#531) and not a launch. It builds on `dev`: the #677 refresh landed through #682, and the per-game runtime seam (#685) and P-STATE (#684) are on `dev` too.

**Chain.** Catalog page → generated client (`web/src/games/riftbound/catalog_generated.ts`, from the Riftbound OpenAPI by `scripts/generate_riftbound_catalog_client.py`) → `/api/riftbound/catalog/...` → the gateway (session required, path rewritten to `/api/...`) → `app.riftbound_main` → the Riftbound database. `npm run check:client` fails when the generated file is stale.

**Adapter** (`connected/reader.ts`, loaded by `web/riftbound.html`; built into every image and served at `/riftbound` only where the gateway has Riftbound on, [deployment boundaries](../../deployment-boundaries.md)).

| API | Page |
| --- | --- |
| `finish` `normal`, `foil`, `metal`, `unspecified` | Normal, Foil, Metal, Unspecified Variant; any other key is title-cased |
| `art: null`, `set.code: ""` | no art ("Artwork unavailable"); tile label drops the empty code |
| `card_types`, `domains` | the facts line on the card, left out when both are empty |
| `/catalog/facets` | the Domain and Card Type choices and the reach of the Energy Cost and Power Cost sliders, in the Catalog and the deck builder's Library (`cardFilters.tsx`, #883); a failed read says so in the Filters panel, with Retry |
| `energy_min`, `energy_max`, `power_min`, `power_max` | sent only for a slider end moved off its limit, so a full slider keeps cards with no cost |
| no orientation | none invented |
| `page` past `pages` | one more read of the last page; the view shows the page returned |
| search over 120 characters | refused before any request |
| 401, 403 / 422 / 404 on detail / anything else, incl. network | denied / invalid / "not available" / unavailable |

**Copy.** Empty: "No cards in this catalog yet." Denied: "Sign in to see the Catalog." with Sign In, which comes back to the same address. Unavailable: "Cards couldn't be loaded." with Retry. Invalid: "That search is too long. Try a shorter one." with Clear search. No source, status code or service is named.

**Fixtures** stay in `local/` and run only from `npm run dev:riftbound`. The connected entry never imports them and never falls back to them.

**Identity.** The gateway signs the signed-in collector's user id with Riftbound's own key (ADR 0023, amendment 3; #785). The spec (`web/tests/riftbound-connected.spec.ts`, helper `web/tests/support/riftbound-stack.ts`) gives the gateway a key made per run and signs real collectors in through the fake OAuth sign-in; each `stack.signIn(page)` is a new collector. One test shows that a gateway with Riftbound on and no Riftbound key refuses to start (#786). The seed writes the accepted generation directly, so it proves reading an accepted snapshot, not ingestion acceptance.

**Run.** `TMPDIR=/tmp npm run verify:local -- --suite browser --shard 1/1 --browser-workers 1 -- web/tests/riftbound-connected.spec.ts`. It needs a database role that can create databases; it creates and drops one `tcg_rb_*` database per run.

**Recommendation for #531 (not implemented).** The gateway signs Riftbound requests with the same HMAC transport and a Riftbound-only key, over the rewritten path, method, body hash, the core account id and time, forwards no budget headers, and keeps dropping client `x-internal-*` headers. The backend accepts a current and a previous key during rotation. Provisioning the key needs the owner's approval.
