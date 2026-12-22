# Deployment boundaries pending provider selection

This is a proposed provider-independent topology, checked against the application at `a197edb` on 2026-10-06. It is preparation for ticket 15, not a provisioned environment or production proof. ADR 0002 leaves all vendors undecided.

## Same-origin request path

A TLS reverse proxy serves the Vite build from `dist/web` and routes `/auth/*` and `/api/*` to the Better Auth gateway on a private loopback listener. Other application routes, including `/published/<token>` and `/discover`, receive the SPA entry point. Configure `PUBLIC_ORIGIN` to the exact HTTPS origin. Better Auth uses secure cookies for non-localhost origins, 30-day sessions, and daily rolling refresh. Mutating authentication endpoints check the request Origin.

The gateway verifies the session and signs the method, path, body hash, account ID, and timestamp with `INTERNAL_AUTH_SECRET` before forwarding protected API requests to the private FastAPI listener. The API verifies the signature and a 30-second timestamp window. The reverse proxy must never expose FastAPI directly. Only explicitly configured proxy peer addresses may supply the gateway's client-IP header; strip client-supplied forwarding and internal identity headers at ingress. Keep PostgreSQL and process-control interfaces private.

Anonymous snapshot, discovery and sitemap GETs bypass session lookup and read the sanitized public projection, avoiding private database wakeups. The current filesystem adapter needs a shared writable local filesystem with locks and atomic replacement, outside the static root. It is not a remote object-storage adapter. A chosen provider must preserve atomic publication, discovery, visibility and permanent revocation semantics. See [public projections](public-projections.md).

## Riftbound page delivery

Riftbound is its own page, `web/riftbound.html`, and every web build contains it. Deploy prod reuses the images that Deploy dev built, so the server decides whether to serve the page (owner decision, 2026-12-21, [#922](https://github.com/ry-cen/prizecheck/issues/922)). `RIFTBOUND_API_ORIGIN` on the gateway is the only switch, for the page and for `/api/riftbound/*`.

nginx (`deploy/docker/nginx.conf`) serves the page at `/riftbound` and asks the gateway on every load, with `auth_request` to `GET /auth/riftbound`. The gateway answers 204 while Riftbound is on and 404 while it is off, without reading a session. Only a 2xx serves the page. A 401 or 403 would pass through with its own status, but the gateway gives neither here. Any other answer, or none within 3 seconds, makes `/riftbound` a 404. The page's file name, `/riftbound.html`, is always a 404. Riftbound's hashed files under `/assets/` are public in every environment, like all of `/assets/`; no other page links to them.

The Vite dev server (`web/vite-riftbound-plugin.ts`) and `scripts/release_runtime.py` follow the same rule. `tests/tooling/test_nginx_riftbound_page.py` runs `nginx.conf` in the real nginx with Riftbound on, off and with the gateway down. It needs Docker: CI pulls the web image's base, and the test fails there if Docker is missing. Elsewhere it skips unless that image is present or `PRIZECHECK_NGINX_IMAGE` names a local image built on it. `tests/tooling/test_nginx_card_images.py` checks the kept card images on the same terms.

## Card scanner delivery

The scanner ([spec](planning/card-scanner/spec.md), [ADR 0017](adr/0017-on-device-recognition-assets-and-the-scanner-index-job.md)) is its own page, `web/scan.html`, served at `/collection/scan` by its own nginx location (`deploy/docker/nginx.conf`). That page alone sends `Cross-Origin-Opener-Policy: same-origin` and `Cross-Origin-Embedder-Policy: require-corp`, which the threaded WASM runtime needs; no other HTML document does. `/assets/` and its nested `.mjs` location send `Cross-Origin-Embedder-Policy: require-corp` too, because the recognizer worker script and the runtime's glue are loaded by the isolated page and carry their own embedder policy. The `.mjs` location also answers `text/javascript`, since nginx's `mime.types` has no `mjs`. The reverse proxy in front of nginx must pass these headers through and add no `Cross-Origin-*` header of its own.

The pinned models are fetched at image build (`scripts/fetch-scanner-models.mjs` from `web/scanner-models.lock.json`, checked by size and sha256) and served under `/scanner/m/<sha256 prefix>/` with immutable caching and gzip. The build needs to reach `huggingface.co`.

If a Content-Security-Policy is ever added, the scanner needs:

- `script-src 'self' 'wasm-unsafe-eval'`
- `worker-src 'self' blob:` (the capability check probes module workers with a throwaway blob worker)
- `connect-src 'self'`
- `img-src 'self' data: blob:` (the scanner's card pictures come from `/api/art` on our origin; no scanner `<img>` loads from another host)

The deployment sets no `Permissions-Policy` today. If one is added it must keep `camera=(self)`; `getUserMedia` also needs HTTPS (Tailscale Serve on Unraid).

The fingerprint index job fetches `{image_url}/low.webp` from `assets.tcgdex.net` and `*.tcgdex.net` only, at most 5 requests a second with 4 workers, and identifies itself with `User-Agent: PrizeCheck-scanner-index/1 (+owner contact)`. The index is behind sign-in and never public; a public launch waits for the written rights check (spec "Ship blockers").

The API also stores TCGdex card art (ADR 0020). On the first signed-in request for a card picture it fetches `low.webp` or `high.webp` from `https://assets.tcgdex.net` only (no other host, no redirect to another host), at most 5 requests a second, identifying itself with `User-Agent: PrizeCheck-art/1 (+owner contact)`. It keeps the files under `ART_STORE_DIR` and serves them from `/api/art/{printing_id}/{size}` to signed-in collectors. nginx keeps each current image in memory for a day after its first request, at most 512 MB, and answers for the images it holds without checking sign-in. Saving deck lines also queues background fetches of the small art for that deck's printings, from the same host at the same rate limit; the files are regenerable and left out of backups.

## Jobs and recovery

The runtime must support detached Python imports surviving API restart, or supply an equivalent on-demand launcher whose exact-run and PostgreSQL ownership semantics are validated. A service manager must not terminate an import merely because it restarts the HTTP service. The import exits after one run; no permanently polling catalog worker is required. See ADR 0003.

Backups require a separate private storage namespace inaccessible from public projection routes. Daily scheduling, seven daily/four weekly retention, monthly disposable recovery, and an independent hourly backup-age watchdog must be connected to the selected runtime. A watchdog sharing only the backup process's lifetime cannot prove independence. Provider quotas and 70% warning thresholds must use actual selected allowances; unavailable metrics must remain unverified.

## Release and launch evidence still required

A provider implementation must bind a successful credential-free CI result to the exact release commit before secret-bearing deployment, serialize releases, verify compatible migrations and retain a previous compatible release. Local build/test success is insufficient to prove deployment, migration compatibility with an older application, or rollback.

The gateway currently admits only the configured owner email. Production real email delivery remains unimplemented: `deliverCode` only has local console/file adapters and rejects them in production. Selecting a provider and verifying its sending domain precede real owner/non-owner delivery and public signup. Never substitute local file-mail evidence for delivery proof.

Before provider selection is final, measure the agreed representative fixture and compare resources, idle and variable cost, region latency, storage, recovery, public projection consistency, import process lifetime, and operations responsibilities. Synthetic local fixture results must identify their deviations from the full English catalog and selected-host measurements. Tickets 15–18 remain open until their recorded decision and production gates are satisfied.
