---
name: verify-prizecheck
description: Drive Prizecheck's web app (Playwright specs against fresh local stacks) and its API (PostgreSQL-backed pytest) through the repository's own verification runner, with synthetic fixtures and a disposable local database. Use to prove a web or API change works the way a collector uses it, to reproduce a browser or API failure, or when a pstack playbook asks for proof.
---

# Verify Prizecheck

Prizecheck has one test runner, `npm run verify` (`scripts/verify.py`, which runs `scripts/ci.sh`). Each run copies the working tree, makes its own databases, ports and application stacks (database, API, auth gateway, web), drives them, writes evidence under `.scratch/verification/<run>/` and removes its processes and databases. There is no long-lived instance to start or attach to, so every drive below is one runner invocation. [docs/agents/verification.md](../../../docs/agents/verification.md) is the reference for the runner and its acceptance rule; [docs/agents/local-testing.md](../../../docs/agents/local-testing.md) covers dependencies and the database. This skill is the short path through them. The feature map is in [features/README.md](features/README.md).

Everything here is local and synthetic: sign-in goes through the OAuth fake (`auth/testing/oauth-fake`), mail goes to a file, the catalog comes from a fixture, and requests to real provider hosts are aborted. Never point a run at a production host, real data or real credentials.

## Launch

A worktree needs its own dependencies and hooks once (never a symlink to another checkout's):

```sh
HUSKY=0 npm ci
uv venv --python 3.14 .venv            # macOS system python3 (3.9) is too old for .venv
uv pip install --python .venv/bin/python -r api/requirements.txt
python3 scripts/local_test_db.py hooks
```

On Linux, `docs/agents/local-testing.md` wraps the installs in `python3 scripts/local_admission.py exec --`; use that form there.

The database server comes from `scripts/local_test_db.py`: a disposable PostgreSQL 16 on 127.0.0.1 with a random test password, native or in Docker (`postgres:16-alpine`). `run` starts it if needed, passes its URL to the command as `TEST_ADMIN_DATABASE_URL` and leaves it running for the next run. It never pulls the image unless you add `--allow-pull`, which is the host owner's call.

- macOS: `python3 scripts/local_test_db.py run --backend docker -- npm run verify -- <verify arguments>`. Host admission (`verify:local`) is Linux-only.
- Linux: `npm run verify:local -- <verify arguments>`, which also takes a host admission slot. API runs there need `--pytest-workers 1` or `2`.

Ready means the runner printed `Verification run: <id>` and got past `scripts/ci.sh`'s stack health check. A run that ends in `curl: (22) The requested URL returned error: 500` before any spec ran had a stack that never answered; rerun with `--browser-workers 1`.

For the Prizecheck app there is no one-command launcher with synthetic data: `npm run dev` starts only the auth gateway and Vite, without the API, database migrations or catalog fixture. Drive it through Playwright specs, not a hand-started stack.

### Driving Riftbound by hand

The one surface you can drive by hand is the Riftbound fixture app (`web/src/games/riftbound/local/`): Catalog, Collection and Decks for Riftbound, served by Vite from in-memory fixtures, with no API, database or sign-in. It makes no `/api` or `/auth` requests and loads no remote art. It covers Riftbound only; anything Pokémon or server-side still goes through a spec.

`npm run dev:riftbound` is the owner's form; it opens the system browser. An agent starts Vite directly. Shell variables do not survive between Bash tool calls, so the PID goes in a file. Run each block below as its own Bash call.

Check the port is free; if anything listens on 5199, stop and pick another port rather than drive someone else's server:

```sh
mkdir -p .scratch
if lsof -nP -iTCP:5199 -sTCP:LISTEN; then echo "port 5199 is taken" >&2; exit 1; fi
```

Start Vite and record its PID:

```sh
node_modules/.bin/vite --config web/vite.config.ts --port 5199 --strictPort > .scratch/riftbound-vite.log 2>&1 &
echo $! > .scratch/riftbound-vite.pid
```

Wait until the entry answers, for at most about 30 seconds, failing early if Vite has exited:

```sh
for i in $(seq 1 30); do
  kill -0 "$(cat .scratch/riftbound-vite.pid)" 2>/dev/null || { echo "vite exited; see .scratch/riftbound-vite.log" >&2; exit 1; }
  curl -fsS -o /dev/null http://127.0.0.1:5199/src/games/riftbound/local/index.html && { echo ready; exit 0; }
  sleep 1
done
echo "vite not ready after 30s; see .scratch/riftbound-vite.log" >&2; exit 1
```

Instead of the `&` start, the Bash tool's `run_in_background` can run the `vite` command; write its PID to the same file with `lsof -t -nP -iTCP:5199 -sTCP:LISTEN > .scratch/riftbound-vite.pid` once it listens.

`--strictPort` fails instead of moving to another port when 5199 is taken; pick another port then. Query parameters pick fixture scenarios: `?scenario=empty|failure|detail-failure|slow` for the Catalog, `?collection=empty|failure|slow|write-failure|write-slow|stale|location-failure`, `?decks=decks-empty|decks-failure|decks-slow|deck-stale`, `?prices=failure|slow` (some cards have a price without it), and `?owner=b` for the second collector. The fixtures reset on every page load.

Drive it with the `preview_*` tools, using the names the specs use (`web/tests/riftbound-*.spec.ts`):

1. `preview_open` `http://127.0.0.1:5199/src/games/riftbound/local/index.html`, then `preview_wait_for` the heading "Catalog".
2. In the searchbox "Search cards", type `001`; the region "Catalog results" shows two items.
3. In the navigation "Main navigation" ("Mobile navigation" at phone width), click the button "Decks"; the heading "Decks" appears with the button "First Light 9 cards in this Deck". The button "Collection" opens the Collection.
4. `preview_snapshot` for evidence. A behaviour you find this way still gets a spec before it counts as proof.

Cleanup: close the tab you opened with the preview tool, then stop the server you started by its recorded PID, never by name, and confirm the port is free:

```sh
kill "$(cat .scratch/riftbound-vite.pid)" && rm .scratch/riftbound-vite.pid
sleep 1
if lsof -nP -iTCP:5199 -sTCP:LISTEN; then echo "port 5199 still in use" >&2; exit 1; else echo "port 5199 free"; fi
```

## Doctor

Read-only, prints no URL or password, and ends with which tiers this checkout can run:

```sh
python3 scripts/local_test_db.py doctor
python3 scripts/local_test_db.py status
```

Require `ready` for `DB-backed` and `browser` before driving. Doctor says `psql`/`pg_dump` missing blocks only the operations suite, but a host without `psql` (macOS by default) also fails the tooling tests that `--suite browser` and `--suite auth` run before their specs (`a test database is required here: needs psql on PATH`, and `test_host_deploy_script`'s real-Postgres tests). Browser runs get past them with `--shard 1/1`, which skips the tooling tests; `--suite auth` takes no shard, so without `psql` it stops before its vitest files and cannot be verified on that host. `status` names the server this checkout started; drive nothing that this checkout's record does not own.

## Drive

Browser selectors are spec files or `file:line`. API selectors are pytest paths, node ids and `-k`; the runner sets `-m`, `-n`, `-p` and `--dist` itself. A bare `pytest <nodeid>` does not work for most API tests.

```sh
# one browser spec, one stack (macOS)
python3 scripts/local_test_db.py run --backend docker -- \
  npm run verify -- --suite browser --browser-workers 1 -- web/tests/catalog-search.spec.ts

# an API selection (macOS)
python3 scripts/local_test_db.py run --backend docker -- \
  npm run verify -- --suite api --pytest-workers 2 -- api/tests/test_holdings.py

# the same on Linux
npm run verify:local -- --suite browser --browser-workers 1 -- web/tests/catalog-search.spec.ts
npm run verify:local -- --suite api --pytest-workers 2 -- api/tests/test_holdings.py
```

A new behaviour gets a new or extended spec under `web/tests` or test under `api/tests`, then the run above. Specs sign in with `signInAsOwner(page, "/collection")` from `web/tests/support/sign-in.ts`; a spec that needs more than one collector uses `web/tests/support/collectors.ts`. Workspace specs start each test as a new owner (`startAsNewOwner` in `web/tests/support/owner.ts`). Prefer ARIA roles and accessible names (`getByRole("searchbox", { name: "Search the catalog" })`) over CSS. `--repeat N` reruns selected browser tests to show a flake fix holds. One browser run per host at a time; four stacks in parallel can fail the health check on a loaded host.

`npm run check`, `npm run test:fast` and `npm run test:unit` run without a database. `test:fast` runs the 18-minute host deploy tests only when staged content needs them, so stage the change first; `npm run guardrails` always runs them. Under Node 26, `npm run test:unit` needs `NODE_OPTIONS=--no-experimental-webstorage` (CI uses Node 22).

## Evidence

Each run prints `Verification run: <id>` first and writes `.scratch/verification/<id>/`:

- `verification.log`: the summary at its end, with pytest, vitest and Playwright totals. Quote counts from here, not from the exit code. A `== WARNING:` line (host sleep, network change, timing budget) means timing or dropped-request failures from that run are not evidence; rerun.
- `result.json`: exit code, suite, selectors, worker counts, `cleanup_failures` (must be `[]`), `database_removed`, `timing_warnings`, `network_warnings`.
- Browser: `playwright-parallel.json`, `playwright-serial.json`, and `browser/parallel/`, `browser/serial/`, where a failed test keeps its trace and screenshot (passing tests keep none).
- API: `pytest-parallel.xml`, `pytest-serial.xml`.
- Service logs: `api.log`, `auth.log`, `web.log`, and `stack-<n>/` for other stacks.

Known macOS failure (seen 2026-11-30 with the docker backend, both browser and API runs): after the tests finish, `scripts/verify.py` stops with `PermissionError: [Errno 1] Operation not permitted` from `os.killpg` in `stop_group`. The test counts in `verification.log` are still valid, but `result.json` is not written, the run exits 1, and it prints `RETAINED:` lines for its copied checkout under `$TMPDIR/tcg-verify-*` and its databases. The next run's reaper drops those databases; the copied checkout stays until removed by hand. Report such a run as "tests passed, harness cleanup failed", never as a clean pass, until the harness is fixed.

Proof standards: drive the collector's path in a spec (sign in, click, type), not internal setters or test-only endpoints; assert the resulting state a collector sees and, for writes, read it back from a second view or the API. A pass reported for a change names the run id, the command and the counts. An unrun test is not a pass. These logs hold synthetic fixture data only.

## Cleanup

The runner removes its own copied workspace, stacks and databases; `result.json` shows `cleanup_failures: []` and `database_removed: true` when it did. Remaining cleanup is the database server this checkout started:

```sh
python3 scripts/local_test_db.py stop       # stop it; start or run brings it back
python3 scripts/local_test_db.py destroy    # stop it and delete .scratch/local-test-db
```

Run `destroy` before removing or moving the worktree. Both act only on this checkout's own record and refuse anything else. Never kill processes or containers by name.

Evidence survives this cleanup. Remove a run's evidence only when nobody needs it, one id at a time:

```sh
.venv/bin/python scripts/verify_discard.py <id>
```

Never `rm -rf` a path built from a captured id: an empty id removes every run's evidence.

## Helpers

This skill ships no scripts. The helpers are the repository's own:

- `scripts/local_test_db.py doctor|start|run|status|stop|destroy|hooks`: dependency check, disposable PostgreSQL 16, worktree hooks.
- `npm run verify` / `npm run verify:local`: the runner (`--suite api|auth|browser|operations`, `--fast`, `--shard K/N`, `--repeat N`, `--burn-in`).
- `scripts/verify_discard.py <id>`: remove one run's evidence directory.
- `web/tests/support/`: `sign-in.ts` (`signInAsOwner`, `fakeSignIn`), `owner.ts` (`startAsNewOwner`), `collectors.ts`, `publish-gate.ts`.

## When scanner/iOS suites apply

- **Scanner UI** (`web/tests/scanner-*.spec.ts`): ordinary browser specs; run them as above when the scanner page, its entry points or its isolation change.
- **Scanner models**: `npm run test:scanner-models` runs `pipeline.models.test.ts`, `numbers.local.test.ts` and `vision.local.test.ts` under `web/src/games/pokemon/scanner`. They need the pinned model files in `web/public/scanner/m/` (`node scripts/fetch-scanner-models.mjs` downloads them from huggingface.co, a network fetch the owner approves). Run them only when recognition code or the models lock changes.
- **Scanner real-model test** (`api/tests/test_scanner_index_job.py` with ONNX Runtime): only the `test` stage of `deploy/docker/scanner-index.Dockerfile`, which CI's `integration-scanner-model` job builds on `integration=sharded` or `full` and on every pull request to `main`. It does not run locally through this skill.
- **iOS** (`mobile/`, Capacitor): a prototype shell with a sample Collection and a synthetic sign-in, documented in `mobile/README.md` and `mobile/VERIFICATION.md`. `npm run test:ios` and `npm run build:ios` are its checks; simulator walkthroughs need Xcode and stay out of agent verification unless the owner asks. `npm run check` type-checks `mobile/` and `npm run test:unit` runs `mobile/fixture-browser.test.mjs`.
- **Mobile web**: phone-sized browser specs cover it, such as `web/tests/mobile-journey.spec.ts` (390×844, `isMobile`), `phone-*.spec.ts` and the specs that loop over viewports (`published-deck.spec.ts`, `workspace-actions.spec.ts`).
