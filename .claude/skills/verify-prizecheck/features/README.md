# Prizecheck verification map

The maintained list of collector-facing flows and how to prove each one through the repository's runner. Read [../SKILL.md](../SKILL.md) first for launch, doctor, evidence and cleanup.

## Baseline preconditions

- The worktree has its own `node_modules`, `.venv` and hooks, and `python3 scripts/local_test_db.py doctor` reports `ready` for DB-backed and browser.
- Every drive is one runner invocation. On macOS wrap it as `python3 scripts/local_test_db.py run --backend docker -- npm run verify -- <arguments>`; on Linux use `npm run verify:local -- <arguments>`. The feature files show the `npm run verify -- <arguments>` part.
- Each run makes fresh stacks, signs in through the OAuth fake and imports the catalog fixture. No seed data carries over between runs.

## Driving conventions

- Browser recipes are Playwright specs under `web/tests`; API recipes are pytest files under `api/tests`. Extend the spec that owns a flow rather than starting a parallel one.
- Use ARIA roles and accessible names, as the specs do.
- One browser run per host at a time, with `--browser-workers 1` for narrow runs.

## Proof and skip reporting

- Report the run id, the exact command and the counts from `verification.log`, and that `result.json` has `cleanup_failures: []`.
- A write is proven by the state a collector sees afterwards, read from a second view, a reload or the API.
- A flow you did not run is reported as not run, with the reason, never as verified through a neighbouring spec.

## Features

- [Sign in](./sign-in.md): provider links, the OAuth fake round trip, destination after sign-in, sign-in failures.
- [Catalog search](./catalog-search.md): searching the catalog and choosing an exact Edition.
- [Collection: add cards](./collection-add-cards.md): adding Editions to a Location and seeing the counts.
- [Publish a Deck](./publish-deck.md): building a Deck, publishing an Unlisted snapshot and reading the public Published Deck page.
- [Holdings API](./holdings-api.md): the API behind adding copies, its privacy and its limits.
