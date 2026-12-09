# Dev as a staging environment: a nightly sanitized copy of production

**Status:** draft, revised 2026-11-24 after two independent reviews, written against `bdb29768`. Nothing is built and nothing
has touched a host. Placeholders: `<prod-tailnet-name>`, `<dev-tailnet-name>`, `<PRIZECHECK_HOME>`.

## Goal

Every night the dev host replaces its data with a sanitized copy of production, migrated to dev's own release, so a change is
tried on production-shaped data before it ships. A failed build leaves dev serving what it already served. A failed or
interrupted switch may leave dev down; it never leaves dev serving a half-switched pair.

## Out of scope for v1

- Any change to what production serves. Production gains one read-only nightly job and a deploy step that ends it.
- Copying raw production data to dev, even briefly; copying production secrets, sessions, sign-in links or share links.
- Copying card art files, mail files or public stores. Dev makes its own.
- Sign-in for anyone but the owner. Published Decks on dev (v1 starts with none). Riftbound (it has its own database).
- Keeping dev-only edits. They are lost at the next clone unless cloning is paused.
- Artifacts from a production release older than the core cutover (`core/000_baseline.sql` in its ledger). The exporter
  itself ships in a later release, so there can be none.

## Current facts

| Fact | Where |
| --- | --- |
| `public/` and `art/` are bind-mounted in `api` and `tools`; only `web` publishes a port | `compose.deploy.yml:71-73`, `:144` |
| The host script names the database and store literally; so does the restore guide | `deploy/host/prizecheck-deploy.sh:715`, `:729-731`, `:1034`; `docs/deployment-dev.md:477` |
| A deploy waits 120 s for `deploy.lock`; `compose`, `tool` and the refresh's containers run outside it | `deploy/host/prizecheck-deploy.sh:533-536`, `:1280-1330`, `:1418` |
| `HOST_UNITS` is one list, repeated in two workflows, two guides and a test; `setup` enables every timer in it | `deploy/host/prizecheck-deploy.sh:25-26`, `:587-640` |
| `migrate.py` applies three slices and records two core files without running them, after checking their manifests | `scripts/migrate.py:16-31`; `scripts/migration_tracks.py:223-255` |
| `catalog_generation_printing` has three stored generated columns; `catalog_likely_reprint_decision.sequence` is an identity column; `trade_pick.id` and `loan_pick.id` share `loan_pick_id_seq` | `migrations/048`, `161`, `141_trades.sql:64` |
| Approving a Printing report copies its set id, set name, number and name to `catalog_generation_printing`, a trigger copies them to `catalog_printing_display`, and they are hashed into `source_fingerprint` | `missing_cards.py:208-252`; `migrations/016:11-19` |
| Both report screens send a descriptor only as `{"label": text}`; the API accepts any dict | `web/src/reports/MissingCardsPage.tsx:118`, `web/src/games/pokemon/owner/MissingQueue.tsx:64`; `missing_cards.py:95-107` |
| A Live correction stores a typed name, set code and number in `catalog_metadata_decision.reviewed_value`, `catalog_printing_metadata.live_inputs`, `live_identity` and `live_claim`, and in `catalog_auto_settlement.before`/`after`. The only Live rule derives nothing from source: its set table is empty | `metadata_reviews.py:527-547`; `metadata_settlement.py:128-145`; `catalog_targets.py:87`, `:562` |
| Terminal states the app already writes and every rollout skips: Live `unsupported`/`reviewed_unsupported`, mapping `unverified`/`reviewed_unmapped` with `auto_closed` | `metadata_reviews.py:655-660`; `catalog_targets.py:1140-1144`; `catalog_reconciliation.py:55-67` |
| `rule_rollout.py resume` prints `busy`, `digest_mismatch` and `newer_than_code` and exits 0; `price_import_job.py --rebind-only` publishes price records without fetching | `scripts/rule_rollout.py:51-54`; `price_import.py:332-338` |
| Once an owner is bound, only `owner_binding.user_id` can sign in; codes go only to `OWNER_EMAIL` | `auth/src/auth.ts:134-148`, `auth/src/signupGate.ts:55-68` |
| The prod guide gives the prod host no outbound tailnet grant | `docs/deployment-oracle.md:443` |

## Design

### One dataset pointer instead of renaming databases

A **dataset** is a pair: one database and one public store directory. `base` is today's `prizecheck` and `public`; a clone
`cYYYYMMDDtHHMMSS` is `prizecheck_<id>` and `public_<id>`. `state/dataset` on dev holds the active id, the previous one
(`base -` when absent) and the newest snapshot time ever applied, replaced together by one fsynced rename. A rollback swaps the
ids and keeps the time. The host script derives `PRIZECHECK_DB` and `PRIZECHECK_PUBLIC_DIR`
from it for every Compose call; the env file may not set either.
Each command runs on one configuration: the script copies the env file once at start, and it and Compose read only that copy.
Every `docker` and Compose process runs with the caller's environment cleared of every name the compose files interpolate,
every env-file key and every `COMPOSE_*`, `MAIL_*` and `PRIZECHECK_*` name, then gets the four names the script sets. The project
is pinned with `--project-name`, and the same name filters every container listing. The settings that decide what runs are
`PRIZECHECK_PROJECT`, `PRIZECHECK_DATA_DIR`, `MAIL_MODE`, `PRIZECHECK_WEB_BIND` and `PRIZECHECK_WEB_PORT`. They take plain values
only, so the script and Compose cannot read them differently. The model Compose renders must name the bound database, mount only
the dataset's directories under `PRIZECHECK_DATA_DIR`, and, on a clone, render file-only mail. An id must match `^(base|c[0-9]{8}t[0-9]{6})$` before it
reaches SQL or a path. `compose.deploy.yml` uses `${PRIZECHECK_DB:-prizecheck}` and `${PRIZECHECK_PUBLIC_DIR:-public}`, so
production renders exactly as now; on production the script ignores the file.

Renaming databases and directories instead would be two non-atomic changes that can pair a store with another set's database.

### Closed marker and dataset lock

`state/clone-closed` exists from before the first container stops until the recorded pair is serving again. It is the only
crash state, and it survives a reboot: `web` has been stopped with `compose stop`, which `unless-stopped` honours, so after
power loss nothing is reachable. There is no boot unit. Dev stays down until something recovers it; that is accepted.

- **Recover** (`clone-recover`, and the first step of `clone-import` and `clone-now`, under `deploy.lock`; takes `dataset.lock` exclusively; with no marker it does
  nothing, before it reads the pointer or checks the rest of the configuration): if the marker
  exists, stop `web`, `auth`, `api` and one-off containers, confirm with `docker inspect` that none runs, start the pair
  `state/dataset` names with `restore_release`, remove the marker only if that passes. Before the pointer commit that is the
  old pair; after it, the new one. A failed stop or start keeps the marker.
- **Deploy and rollback of a release** do not start the recorded pair first: with the marker present they stop and confirm
  the same way, run as usual on the recorded dataset, and remove the marker once their own start passes. A broken release can
  therefore always be replaced.
- **Cleanup:** from the first stop of a marked run until the marker is confirmed gone, any exit, including a failure to remove
  the marker or to record the release, stops and confirms the application again. A run cannot end successfully in that window.
  Release state files are replaced only at their exact path. Removing the marker and disarming this cleanup are one step,
  with TERM, INT and HUP held off, so a signal cannot stop a healthy application that no longer has a marker.
- **Admission** (`admit`, dev only): take `state/dataset.lock` shared, **then** refuse if the marker exists, read `state/dataset`,
  apply the guard below to that dataset, and hold the lock until the command ends. Every `tool`, `signup-apply`,
  `init-store`, `catalog-refresh` and `compose` call goes through it. Exempt is `compose` whose **first argument** is
  literally `ps`, `logs`, `config`, `images`, `top` or `version`. Admission looks at the first argument only, so `compose --profile tools ps` is admitted like the rest. On `base` the
  passthrough is as before and nothing else is parsed. While a clone is the active dataset an admitted `compose` is refused,
  because a forwarded option or argument could change the files, env file, project or containers in ways the script cannot
  check. The container-changing workflows are named commands whose argv the script builds itself (`scanner-index-run`,
  `db-restore <dump>`, `stack-down`), admitted and guarded, on `base` and on a clone. The exempt first words (`ps`, `logs`,
  `config`, `images`, `top`, `version`) take no lock, read the pointer without it and pass unparsed. The refresh re-checks before each container. Recover, switch and deploy use an internal
  start that skips admission.
- **Dataset lock:** switch, rollback and recover take it exclusively, waiting 60 s, then give up. Order is `clone.lock`,
  `deploy.lock`, `dataset.lock`. A deploy holds `deploy.lock`, which excludes the switch.
- **Cloned-dataset guard**, evaluated after the lock against the dataset just read, never in `load_config`: unless it is
  `base`, refuse if `MAIL_MODE` is not `file`, a `MAIL_RELAY_*` is set, or signup is not owner-only. Admission, deploy,
  rollback and the clone commands (against their candidate) all call it.

Raw `docker` commands bypass this; the guide says so.

### Export (production, read-only)

`prizecheck-deploy.sh clone-export`, refused unless `ENVIRONMENT=prod` and `STAGING_EXPORT=on`:

1. Check free disk; take `clone-export.lock`; skip if nothing is deployed, or the refresh lock is held at that moment. A
   refresh that starts later only adds load: the export reads one snapshot. Take `deploy.lock` without waiting, else skip.
2. Under `deploy.lock`: create the role `prizecheck_export` when it is absent (`NOLOGIN`, no privilege; refused when it owns
   an object, holds a privilege or belongs to another role, or can run a `SECURITY DEFINER` routine, PUBLIC's default execute
   included). The role may hold exactly the policy's grants and nothing else: every ACL entry that names the role or PUBLIC is
   read from every catalog that stores ACLs (a test proves the list is the server's own) and must be on one allowlist. A
   built-in object matches only its initdb baseline, and the role's own footprint in every database must be the policy's
   tables, the ledger's `name` column and the `public` schema. When the check refuses, revoke what it names, or run `DROP
   OWNED BY prizecheck_export` in each database and drop the role, then rerun. Apply the SELECT grants the policy names (`staging_clone.py
   grants`) to it, set the role `LOGIN` with a password made for this run (the server is sent only its SCRAM-SHA-256 verifier, with `VALID UNTIL` two hours ahead in the same statement), start the labelled `clone-export` container, wait until the exporter prints `snapshot open` (its first stderr line, right after its first query and before any check; 30 s, else stop it and skip), release
   `deploy.lock`.
3. The container is read-only, on the database network only, with no store mount, auth secret or egress, and `logging: none`
   so the binary stdout reaches no container log. It runs `staging_clone.py export` under a 10-minute limit. Its one bind is
   `clone-export-tmp` in the data directory (owned by the API's user, mode 700, emptied before and after each run), where
   the exporter stages compressed tables; it is not a store.
4. When the container has stopped, whatever the outcome, the host revokes the credential, then stops any labelled container
   and ends the role's sessions, re-checking until none is left. These steps share one 60 s budget (`EXPORT_CLOSE_BUDGET_SECONDS`),
   on the success path and in the exit cleanup together; no call gets more time than is left, and the unit's `TimeoutStopSec`
   allows for it. A session still there, or a spent budget, fails the run (a session count is the only thing the message
   says); the credential still expires on its own at `VALID UNTIL`. A cleanup removes the partial file before any Docker call and
   empties the scratch directory last. A TERM, INT or HUP that arrives while it closes is recorded rather than acted on, so the close runs to the end; the run then publishes nothing and exits 143. The script
   turns auto-export off first and refuses `set -a`/`allexport`, so the password reaches only the container. It checks the
   export directory and every directory above it (root-owned, not group- or other-writable, no symlink) in `setup`, before
   the run, and again before publishing.
5. The host writes `<id>.tar.partial`, checks exit status 0, and moves it over `latest.tar`. Anything else removes the
   partial.

**Cancellation is a database fence.** Deploy and rollback run it right after `compose up -d --wait db` and before
`migration_state`, whatever the `STAGING_*` flags say now. No role named `prizecheck_export`: nothing can be exporting,
continue; this is a fresh install or the first release. Otherwise commit `ALTER ROLE ... NOLOGIN PASSWORD NULL VALID UNTIL '-infinity'` by itself, then terminate
the role's sessions, then read `pg_stat_activity` until it has none (10 s, else fail before changing anything), then stop
labelled containers. A query that fails is a failed deploy, not a missing role. Step 2 needs `deploy.lock`, so no export can
start behind the fence, none can hold a read lock under migration DDL, and a terminated export exits non-zero and publishes
nothing.

The exporter's policy is the one reviewed with the release it ships in. After a production rollback the schema can be ahead
of it; the export then aborts and dev keeps its data.

### Transfer

Dev pulls over the tailnet with SSH. Production opens no connection.

- Prod has an unprivileged account that can do nothing but return the artifact: no password, sudo or Docker access, a home and
  key file it cannot write, and a key restricted by source address to one forced command.
- A forced command replaces whatever the caller asks for, so any request returns the artifact bytes and nothing else. The
  test asks for `id`, a shell, `sftp` and a port forward and expects the artifact, or a refusal, each time.
- Only that account and root can read the artifact. The existing `--ssh-gate` is not extended.
- Dev pins prod's host key, uses a root-only key made for this, refuses prompts, and sets a timeout and a size cap.

The forced command is `deploy/host/prizecheck-export-pull.sh`, a separate script installed root-owned beside the other host
files. It is not part of the bundle digest, because the deploy never runs it; it changes only with a reviewed commit.

Account names, paths, modes, addresses and exact times are in the owner's private runbook, not in this public file.

### Import (dev)

`clone-import` (timer) and `clone-now` (by hand) share one path, refused unless `ENVIRONMENT=dev`, `STAGING_CLONE=on` and the
cloned-dataset guard passes. It takes a non-blocking `clone.lock`.

**Build, without `deploy.lock`:** prune old dumps; recover under a short `deploy.lock`; exit if paused; drop `prizecheck_c*`
databases and `public_c*` directories that are neither active nor previous. Fetch to a root-only file; a scheduled run stops, as a success with
nothing to do, unless its `snapshot_at` is newer than the last applied one (the third word of `state/dataset`). `clone-now` may rebuild the same snapshot, never an older one; check free disk (twice the
active database plus the artifact). Create the candidate database from `template0`. Then, aimed at it: `staging_clone.py
load`, `audit`, `fixup`; `migrate.py` with dev's full plan and its current-release checks; `staging_clone.py check`;
`init_public_projection.py` on a new empty `public_<id>`; `rule_rollout.py resume`; `backfill_public_catalog.py`;
`price_import_job.py --rebind-only`; `backfill_public_catalog.py` again, strictly, because rebind delivers corrected records
best effort; `staging_clone.py ready`. Delete the artifact. An empty store is the R1 rebuild case
(`public_catalog.py:585-618`) and makes no conflicts.

`ready` (slice 4) fails unless both `catalog_rule_state` rows point at the newest registered version with the current code
digest, no rollout for those two activations is unfinished or failed (a restored activation has no rollout row, and rows of
inactive activations do not count), every published Printing image equals the rebuilt choice, and one Edition with a stored price reads back through the public price reader. It never
trusts exit codes of the rollout command. Where no Edition has a price it reports that and fails.

**Switch, at most 5 minutes (`timeout`), under `deploy.lock` (non-blocking) and `dataset.lock`:**

1. Stop if cloning is now paused, or `state/current` changed since the build began. Write the marker.
2. Stop `web`, `auth`, `api` and one-off containers; confirm none runs. If that fails, keep the marker and exit.
3. Start only `api` and `auth` on the candidate (`--no-deps`). Neither publishes a port. Smoke runs inside the stack with
   `compose exec`: health, the database and store each container reports, the priced Edition.
4. Pass: write `state/dataset`, run the normal `start_release`, remove the marker, write `clone-status` with the snapshot
   time. Fail: recover onto the recorded pair and drop the candidate.
5. Drop datasets that are neither active nor previous. `base` is kept until the owner removes it by hand.

**Deploy priority.** With cloning on, dev's lock wait is 420 s instead of 120 s and the dev deploy job's timeout rises from
15 to 25 minutes, so a deploy waits out a switch; if the switch times out or dies, the deploy stops everything and continues.

**`clone-rollback <id>`** takes the previous id that `clone-status` prints, so it cannot act on a pointer the owner has not
seen. It never recovers first, so a recorded pair that cannot start does not block it. Under `clone.lock`: `migrate.py` and
the guard on the named dataset, remembering `state/current`; then `deploy.lock` and `dataset.lock`; stop if `state/current`
changed meanwhile; write the marker if absent; stop and confirm
everything; delete `session` and `verification` rows from it; smoke it as in step 3; swap the two ids in `state/dataset`;
`start_release`; remove the marker. Failed smoke keeps the marker. Writes acknowledged after a pointer commit stay in that
dataset: recovery always serves it, and only this explicit command (or the next clone) stops serving them. Publication and
Invite tokens belong to one dataset, so no revocation is undone; old sessions are the only credential shared across datasets.

### Server log (slice 4 requirement)

A statement the database refuses is written to the PostgreSQL server log, and not only its DETAIL quotes the row: the primary
message can carry part of a value (malformed UTF-8 in a binary COPY prints the offending bytes). `log_error_verbosity = terse`
and `log_min_error_statement = panic` therefore do not keep values out. `staging_clone.py` prints only SQLSTATE, table and
constraint; slice 4 must make every session that reads candidate rows before the switch leave nothing in the server log.

- **Role.** The import runs as `prizecheck_import`: `LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`,
  a member of no role, with no `SET` or `ALTER SYSTEM` privilege on any parameter. `setup` creates it as the database
  superuser and installs its defaults with `ALTER ROLE prizecheck_import SET`, for the role in every database:
  `log_min_messages = panic` (the control: the backend writes no ERROR, FATAL or LOG report to the server log, so neither the
  primary message, DETAIL nor statement), and, as a second layer, `log_min_error_statement = panic`,
  `log_error_verbosity = terse`, `log_statement = none` and `log_min_duration_statement = -1`.
- **Administrator control.** These parameters can only be changed by a superuser or a role granted `SET` on them; role
  defaults installed by a superuser apply at that level. The import role is granted nothing, so it cannot change them by
  `SET`, `set_config`, a `-c` startup option, `ALTER ROLE ... SET` or `RESET` (`RESET ALL` keeps them), `ALTER DATABASE ...
  SET` (a role default wins anyway), or a function's `SET` clause. Only `setup` (the superuser) writes them.
- **Scope.** The superuser creates each candidate with `OWNER prizecheck_import` from `template0`. Every command aimed at the
  candidate before the switch runs as that role: `load`, `audit`, `fixup`, `migrate.py`, `check`, `init_public_projection.py`,
  `rule_rollout.py resume`, both `backfill_public_catalog.py` runs, `price_import_job.py --rebind-only` and `ready`. No
  migration needs a superuser. At the switch, before smoke, the superuser checks that the role owns exactly one database, the
  candidate, then in it runs `REASSIGN OWNED BY prizecheck_import TO` the app role (which also moves the database), so no
  served dataset belongs to the import role. Smoke and everything after it run as the app role on rows that passed the audit,
  like any dev data.
- **Preflight.** Each of those commands first checks, on its own connection as the import role, that every setting above has
  its value with `pg_settings.source = 'user'`, that `rolsuper`, `rolcreatedb`, `rolcreaterole`, `rolreplication` and
  `rolbypassrls` are false, that `pg_auth_members` has no row for the role and that `has_parameter_privilege` is false for
  `SET` on each parameter; otherwise it refuses before reading a row. It refuses a server major other than 16 until this
  test plan has run on the new one.
- **Other writers.** Query text can reach the log from another process: the postmaster prints a crashed backend's statement,
  and a deadlock report names other sessions' statements. Import statements therefore carry no text or JSON value from a row:
  rows travel as COPY data or bound parameters, and statement text holds only uuids (the audit's `unmapped` list) and integers
  (`ALTER SEQUENCE ... RESTART`). Parallel workers copy the leader's settings. Autovacuum and `ANALYZE` run without the role's
  defaults and can evaluate a statistics expression the load never evaluated, so a value-bearing error there can reach the
  log; open requirement (a) below covers this. Nothing else is loaded into the server
  (`shared_preload_libraries` and `session_preload_libraries` stay at the image defaults).
- The candidate database's logs are not shipped anywhere else; `clone-import` does not copy the server log into its own log.
  The unit journal holds only what the commands print.

Test plan (slice 4, a disposable PostgreSQL 16 with `logging_collector = on`, `log_line_prefix` holding `%u` and `%d`,
`log_min_messages = info`, `log_statement = all` and `log_connections = on` server-wide, so the control run is noisy): a
marker is searched in every file of the log directory as plain text and as the `0x..` hex of its bytes.

1. As the import role, one load each with the marker in a row that fails a CHECK, a unique key, a foreign key, a deferred
   constraint at `SET CONSTRAINTS ALL IMMEDIATE`, malformed UTF-8 in a binary COPY text field, and invalid JSON in a binary COPY
   `jsonb` field. Assert: each load is refused; the marker, its hex and `invalid byte sequence` are in no log file; no log line
   carries the import role's name above connection records.
2. The same six loads as a plain role without the defaults put each error in the log, the marker or its hex with it, so the
   test can fail.
3. As the import role, each override is refused with 42501 and changes nothing: `SET` and `SET LOCAL` of each parameter,
   `set_config(..., false)`, a connection with `options=-c log_min_messages=log` (the connection fails),
   `ALTER ROLE CURRENT_USER SET` and `RESET` of each, `ALTER DATABASE <candidate> SET`, `CREATE FUNCTION ... SET
   log_min_messages = log`. `ALTER ROLE CURRENT_USER RESET ALL` succeeds and leaves them. After each, a new session shows
   every value with source `user`, and a CHECK-violation load still leaves no line.
4. The preflight refuses when one default is missing, when the role is granted `SET` on one parameter, and when it is a member
   of another role.
5. `SIGKILL` the import backend during the COPY of the marker row and during the audit; after restart, the postmaster's
   lines hold no marker.
6. Two candidates owned by the import role make the switch refuse before `REASSIGN OWNED`.

**Open slice-4 requirements.** Found by the round-4 review; slice 1 does not fix them, and slice 4 must close both before the
timers are enabled.

- **(a) Background analysis.** PostgreSQL 16.15's autovacuum worker ran `ANALYZE` on a candidate table, evaluated a standalone
  statistics expression over its rows and logged a synthetic row value in a cast error. A session setting cannot reach that
  worker. Before the switch the candidate must be protected from background analysis, for example autovacuum disabled on its
  tables (or the database) until the audit and the switch have finished, then restored. The mechanism is chosen in slice 4. Its
  test uses a synthetic marker in a statistics expression, runs the import with the protection and without it as a control, and
  searches every file of the server log directory for the marker; the control must show it, the protected run must not.
- **(b) Command output.** A command run against the candidate before the switch can print row text, and the unit journal keeps
  it: a synthetic set id appeared in `migrate.py`'s standard output (`scripts/migrate.py:35`). The import wrapper must print only
  a fixed step name and a status for every candidate command and suppress or redirect the child's standard output and standard
  error, keeping the full output only in a root-only file that is deleted with the artifact. Marker tests run each command with a
  marker in the data it prints and assert the marker is absent from the wrapper's standard output and standard error and from the
  journal.

### Backups, jobs and units on dev

- While the active dataset is not `base`, `backup` logs that clone data is reproducible and exits 0, and a deploy makes no
  `pre-*` dump. Nothing of a clone is ever written to a dump, so no clone dump exists to restore or to pair with a store. The
  way back is `clone-rollback` or `clone-now`. The guide's restore steps apply to `base` only and say to check `clone-status`
  first.
- `STAGING_EXPORT` and `STAGING_CLONE` permit the commands by hand; `STAGING_EXPORT_TIMER` and `STAGING_CLONE_TIMER` (each
  refused without its partner) enable a timer. The time of the export and import timers comes from `STAGING_EXPORT_AT` and
  `STAGING_CLONE_AT` (UTC, `HH:MM`) in that host's env file, which the unit files take as placeholders; the prune timer is
  daily. Until slice 4 `clone-import` and `clone-prune` are stubs that refuse with "not available in this release". Every row is exact: `install_host_units` disables what it does not name, and
  `host_units_problem` checks the same table.

  | Host and flags | Enabled timers |
  | --- | --- |
  | prod, neither, or `STAGING_EXPORT` | refresh, backup |
  | prod, both export flags | refresh, backup, clone-export |
  | dev, neither | refresh, backup |
  | dev, `STAGING_CLONE` (pilot) | clone-prune |
  | dev, both clone flags | clone-prune, clone-import |

- `HOST_UNITS` gains `prizecheck-clone-export`, `-clone-import` and `-clone-prune`, each `.{service,timer}`; both hosts
  digest all ten. Both workflows, both guides and the digest test change together, and both hosts need the host files
  reinstalled first.
- **Dump retention.** With `STAGING_CLONE=on`, `prune_old_dumps` removes dumps and store archives whose file-name time is
  over 14 days old. It is the first step of every clone command (before the pause check), of `backup` and of a deploy, and a daily
  `clone-prune` unit runs it alone, so an idle pilot still keeps the limit. The last `base` dump is removed too; `base` itself stays until the owner drops it.
- Rule rollout, Format Standing and art warm-up run as usual. Refresh still runs by hand.

### Public store, art and owner sign-in

Each clone starts with an empty Deck store and rebuilt catalog and price records. `deck_publication` and
`publication_command` are emptied, so nothing can be drained and no production token exists on dev; Invite Links are
recreated when a profile is read. The four `art_*` tables are not exported; the pilot measures refetches and orphans, and if
they matter dev's own rows are carried over later. `art/` is shared by all datasets.

`owner_binding.user_id` and that user's id are kept. `fixup` requires exactly one binding whose user exists, then sets that
user's email to dev's `OWNER_EMAIL` (trimmed, lower case; passed by name) and `emailVerified` to true.

- With `EMAIL_SIGN_IN=on` and file mail, the owner requests a code and reads it with `sign-in-code`.
- With dev's own Google or Discord client, `account` is empty, so the first sign-in links by verified email and works only if
  the provider's verified address equals `OWNER_EMAIL`. Slice 4 adds an auth test that starts exactly there.
- No session is copied: the owner signs in again after each clone.

## Slice 1: policy, export, load, audit, fixup

Files: `scripts/staging_clone_policy.py` (data only), `scripts/staging_clone.py`,
`tests/tooling/test_staging_clone_policy.py`, `api/tests/test_staging_clone.py`. Neither script imports `app`. Match
`scripts/recovery.py` for binary COPY (`:82`, `:130`).

### Policy format

```python
@dataclass(frozen=True)
class Col:
    type: str                  # format_type() text
    action: str = "copy"       # copy | null | const | expr | generated
    sql: str | None = None     # const: a SQL literal; expr: SQL over alias t and the joins

@dataclass(frozen=True)
class Table:
    action: str                # copy | change | empty | rebuild
    columns: dict[str, Col]    # every column, also of emptied tables; {} only for rebuild
    where: str | None = None   # row filter over t
    joins: str = ""            # LEFT JOINs on unique keys only, so a join never changes the row count
    until: str | None = None   # ledger name of the migration that drops the table; Col has the same field

POLICY: dict[str, Table]       # 129 entries
TRIGGERS: dict[tuple[str, str], str]   # every user trigger, (table, name) -> "deferred" | "populates" | "other"
ONE_ROW = ("catalog_state", "catalog_public_clock", "catalog_attribute_state", "operations_state", "owner_binding")
NOT_EMPTY = ("user", "inventory_owner", "location", "holding", "catalog_generation", "catalog_generation_printing",
             "catalog_printing", "catalog_edition", "catalog_set_code", "catalog_pokemon_promo_art", "zip_centroid")
```

There is no wildcard: a new table or column, or a changed type, always needs a decision. **Every transform is idempotent**:
applied to its own output it returns the same value. That one rule lets the importer recompute every transform locally
instead of checking patterns. Expressions may use `{descriptors}` (id, key, descriptor rows) and `{unmapped}` (Edition ids),
filled with `sql.Literal`, never string formatting. An expression that names a column the replayed ledger lacks refuses the
artifact until production ships that migration, so expressions should use long-standing columns.

`h(x) = encode(sha256(convert_to(x,'UTF8')),'hex')`. Pseudonyms come from kept ids, so every copy agrees without a lookup
table: handle `'c_'||left(h('handle:'||id),16)`, name `'Collector '||left(h('name:'||id),8)`, email
`left(h('email:'||id),24)||'@staging.invalid'`.

### Functions

```python
class CloneRefused(Exception): ...   # names only local identifiers (schema, policy, plan), counts, uuid or int row keys; never a value
def inventory(conn) -> dict[str, list[tuple[str, str]]]               # public base tables except schema_migration;
                                                                      # non-generated columns (name, type) in attnum order
def check_policy(conn, policy, *, exact) -> None                      # see "One inventory"
def descriptor_plan(conn) -> tuple[dict[UUID, tuple[str, dict]], set[UUID]]   # changed (key, descriptor); unmapped Editions
def check_json(conn) -> None                                          # strict JSON rules below
def select_sql(table, policy, literals) -> sql.Composed               # SELECT CAST(expr AS type), ... FROM t joins WHERE
def export(conn, out, release_commit, migrations) -> dict             # writes the tar, returns the manifest
def read_manifest(tar, now) -> dict
def check_ledger(ledger, migrations) -> list[str]                     # names in this release's plan order
def replay(conn, migrations, names) -> None
def load(conn, tar, manifest, migrations, policy=None) -> None                                 # refuses a target with any public table, before replay
def audit(conn, policy, manifest) -> None
def fixup(conn, owner_email) -> None
def grants(policy, role, ledger, existing) -> list[str]                            # SELECT on copy, change; schema_migration(name)
```

CLI: `export` (tar on stdout, progress on stderr), `load <file>`, `audit <file>`, `fixup` (reads `OWNER_EMAIL`), `check`
(after `migrate.py`), `grants` (revokes everything from the role, then applies the list); all read `DATABASE_URL`. Exit 0 done, 1 refused, 2 unexpected. A `psycopg.Error` is reported
as its SQLSTATE, table and constraint names only: PostgreSQL's DETAIL contains row values. A refusal names only identifiers from the local schema, policy or migration plan, counts, and uuid or integer row keys: a table, column or ledger name that only the artifact supplies is counted, never echoed, and is not hashed either. The tool can keep values out of its own output but
not out of the PostgreSQL server log: see "Server log" under "Import (dev)" and its slice-4 requirement.

### Export and manifest

One `REPEATABLE READ READ ONLY` transaction with `statement_timeout` and `idle_in_transaction_session_timeout`.
`check_policy(exact=True)`, `check_json`, then compute the two literals, then `COPY (SELECT ...) TO STDOUT (FORMAT binary)`
for each `copy` and `change` table, gzip level 1, into the container's temp directory, then one tar: `manifest.json` first,
then `data/<table>.bin.gz` for each non-empty table in name order. No temp table is created (a read-only transaction forbids
it). Generated columns are never selected.

```json
{"kind": "prizecheck-staging-clone", "format": 1, "release_commit": "<40 hex>", "snapshot_at": "<UTC ISO 8601>",
 "ledger": {"001_inventory.sql": "<sha256 of the file in this release>"},
 "tables": {"holding": {"columns": [["owner_id", "text"]], "rows": 12, "sha256": "<of data/holding.bin.gz>"},
            "session": {"columns": [["id", "text"]], "rows": 0, "sha256": null}}}
```

`tables` is `inventory` of the source, emptied tables with zero rows. `rows > 0` requires a sha256 and exactly one member
`data/<table>.bin.gz`; `rows = 0` requires a null sha256 and no member. The manifest carries **no policy and no sequence
values**. The exporter refuses if a live ledger name has no file in its own release, or a limit below is passed.

`read_manifest` refuses: another kind or format (accepted formats are a fixed set; N-1 stays when N is added), unknown keys,
a `snapshot_at` over 36 h old or over 5 minutes ahead, a first member that is not `manifest.json`, a duplicate, non-regular
or unlisted member, and any break of the `rows` rule. `load` checks each hash while reading. Limits, constants in
`staging_clone.py`, changed only by review: manifest 1 MiB, artifact 2 GiB (also the fetch cap), one table decompressed 4
GiB, all tables 8 GiB, counted while decompressing. Members are read one by one; nothing is extracted by name.

### One inventory

`inventory` is the only definition of "the tables and columns", used by the exporter, the manifest and the importer. It
leaves out generated columns and `schema_migration`; the ledger is compared separately.

- The importer requires `inventory(replayed) == manifest tables and columns`, exactly and in order.
- `check_policy(exact=False)`, on the replayed schema: every table and column in it, generated ones included, has an entry
  with the same type and generated flag whose `until` is not in the ledger. Policy entries **absent from the replayed schema
  are ignored**: they belong to migrations dev has and production does not; those tables start empty or as the migration
  fills them from the sanitized rows.
- `check_policy(exact=True)`, at export and by `check` after `migrate.py`: the same, and every entry without an `until` in
  the ledger exists. So a stale entry, or one for a table nobody creates, still fails on the same night.
- A migration that drops a table or column keeps its entry with `until`. One that changes a type waits for a production
  release.

### Schema: replay the ledger with this release's files

The candidate is migrated in place; there is no `pg_dump` or `pg_restore`.

1. `check_ledger`: every name must be in `planned(migrations, migrate.TRACKS)` with the same file hash (else "production is
   ahead" or "history differs"); the ledger must contain both recorded core files and **every** plan file up to
   `migrate.CUTOFF`. Files after the cutoff may be any subset, so a file later inserted in the middle of dev's plan is fine.
2. `claim`, then `replay`: copy exactly those files, plus the two `.manifest` files, into a temporary tree and call
   `migration_tracks.apply(conn, tree, migrate.TRACKS)`. Recorded files keep their meaning and their manifest check.
   **The claim** comes first: `CREATE TABLE IF NOT EXISTS schema_migration`, committed on its own (a `CREATE ... IF NOT EXISTS`
   that meets another session's uncommitted table fails on the catalog's unique index rather than skipping); then, in the
   load's transaction, `SET LOCAL lock_timeout = '30s'`, `LOCK TABLE schema_migration IN ACCESS EXCLUSIVE MODE`, and a refusal
   ("the target is not empty") if any other public table exists or the ledger has a row. The replay and the load run in that
   same transaction and the one commit publishes the schema and the rows together; any failure rolls all of it back, so a refused
   load leaves the target as empty as it was (plus the empty ledger table). `migrate.py` reads `schema_migration` before every
   file, so a migrate that starts during the claim waits on that lock and, after the commit, sees the artifact's ledger. One
   already running holds a lock on the ledger, so the `LOCK` waits for it and the check refuses what it made. A session advisory
   lock would not do, since `migrate.py` does not take it and is not in this slice's files; a lock timeout ends in a refusal
   ("the target is busy"), never a hang. `replay` alone (the tests, a manual rebuild) claims the same way and commits after the
   files.
3. Compare as in "One inventory". The `schema_migration` names must equal the manifest's ledger names.

`schema_migration` is never loaded: its rows are the ones the replay wrote, so the ledger is the DDL that ran.
`check_set_codes` is not called here; it runs in the later `migrate.py`. Compared with a schema-only dump from production:
that would show drift in constraints too, but would run production-supplied SQL on dev and need `pg_dump` beside the
exporter. Constraints are still enforced on the data here.

### Load

One transaction: `TRUNCATE` every table but `schema_migration` (removing migration seed rows); `ALTER TABLE ... DISABLE
TRIGGER USER` on every table; binary COPY in foreign-key order (from `pg_constraint`, ignoring deferrable and self
references; a cycle is a refusal); compare row counts; `SET CONSTRAINTS ALL IMMEDIATE`; `ENABLE TRIGGER USER`; set sequences;
commit. CHECKs, uniques and foreign keys are enforced throughout; user triggers do not fire. COPY accepts explicit values for
the identity column.

Sequences: for each sequence, find every column whose default or identity depends on it (`pg_attrdef`/`pg_depend`), and
`ALTER SEQUENCE ... RESTART WITH` the greatest value over **all** of them plus one, or 1 when there is none. `RESTART` is
transactional, so an error later in the load puts every sequence back; `setval` is not and would not. That covers `loan_pick_id_seq`, which two tables
share.

### Audit

Runs on the loaded candidate, under **this release's policy only**. A dev policy stricter than production's therefore stops
imports until production ships it; that is intended. Each rule is a count that must be zero:

1. Row counts equal the manifest; emptied tables have none; `NOT_EMPTY` tables have some; each `ONE_ROW` table has one;
   `catalog_rule_state` has its two kinds. Here and below a rule on a table the replayed ledger lacks is skipped
   (`catalog_pokemon_promo_art` first exists at 163).
2. For every `null`, `const` and `expr` column present at this ledger: rows where the stored value `IS DISTINCT FROM` the
   same expression evaluated on the candidate. For every `where`: rows that fail it. A correctly shaped but original name
   fails this.
3. `descriptor_plan` returns no change on the candidate; its second value still names every replaced Edition, so rule 2 checks
   their metadata and bindings. `check_json` passes.
4. Every user trigger is enabled and is a key of `TRIGGERS`. `pg_trigger.tgdeferrable` ones are exactly those marked
   `deferred` among those present. An unknown trigger is a refusal: its writer must decide what the audit checks.
5. The table below. Only rows that user triggers would have written or refused need this; CHECK, unique and foreign keys
   held in the load.

| Trigger skipped in the load | Rule that must hold |
| --- | --- |
| `holding_leaf_guard_trigger`, `borrowed_holding_leaf_guard_trigger` (deferred) | No row whose `(owner, location)` is not a `storage_leaf` or `deck` without children, of `owner_id` or `borrower_id` |
| the two `holding_promise_guard_*`, `loan_promise_guard_trigger`, `loan_line_promise_guard_trigger`, `trade_promise_guard`, `trade_line_promise_guard` (deferred) | No row of `reserved_copies(all owners, NULL)` above that owner's summed `holding.quantity` for the Edition (none held is 0) |
| `round_in_thread_pair` on `trade` and on `loan` (deferred) | With nulls dropped on **both** sides, and an empty array for none (never SQL null), the participants sorted `COLLATE "C"` equal the thread's sorted `user_low`, `user_high` |
| `stamp_edition_metadata` (guard half) | No `verified` Edition has the label `Unspecified Variant` |
| `onboard_auth_account` | None possible: migration 020 never backfilled, and the app creates a missing owner row and `Unsorted` on first use |
| `onboard_collector_profile` | Every `inventory_owner` has a `collector_profile` (migration 100 backfilled) |
| `location_deck_list` | Every `location` of kind `deck` has a `deck_list` |
| `remember_printing_display` | Every `printing_id` in `catalog_generation_printing` has a `catalog_printing_display` |
| `default_printing_metadata`, `default_edition_metadata` | Every `catalog_printing` and `catalog_edition` has its metadata row |
| `derive_printing_attributes` | `category` and `elemental_types` equal `catalog_card_category(source_record)` and `catalog_elemental_types(source_record)` |
| the nine `catalog_*_sync_*` | `catalog_reprint_group_membership` and the view `catalog_reprint_group_effective` are equal (`EXCEPT` both ways) |
| `catalog_printing_surviving_identity` | No `catalog_printing.identity_id` is an identity with `merged_into` set |
| `stamp_*`, `pokemon_promo_art_*` | No `public_revision` in either metadata table exceeds `catalog_public_clock.revision` |
| name triggers on `collector_profile` | Rule 2 recomputes every copied name |
| `enqueue_*`, `queue_invite_record`, `inventory_undo_cleanup`, `move_manifest_item_mirror`, `conversation_archived`, `moderation_event_append_only` | Their tables are emptied |
| `holding_deck_list_*`, `borrowed_holding_deck_list_*` | None possible: a collector may cut a list below what the Deck holds, so any quantity is valid |
| append-only and immutable triggers, `thread_immutable` | None: they refuse later changes and write nothing |

`fixup` runs after the audit.

### Catalog values that came from a report or a correction

Card names and set names stay (accepted: the owner reviewed them and they are already published). "Imported" means
`catalog_printing.source='tcgdex'`, and for Editions, that no `catalog_override` row names it.

| Value | Rule |
| --- | --- |
| Set id of a `manual` Printing | Kept if it equals an imported set id ignoring case, else `'staging-'||left(md5(printing_id::text),12)` |
| Number of a `manual` Printing | Kept if it equals an imported Printing's number ignoring case, else `S0` |
| `source_fingerprint` of a `manual` Printing | `h(set_id||':'||number||':'||display_name)` over the exported values, the formula approval uses |
| `collector_number` in `catalog_review.candidate->'manual_printings'` | `S0` in each element; other keys kept |
| Descriptor of an override Edition | All or nothing, below |
| Live values of **every** Printing | None is copied. `live_state` `unsupported`; `live_basis`, `live_inputs`, `live_identity`, `live_claim`, `live_activation_id`, both `live_accepted_*` null. Where `live_state <> 'unsupported' OR live_auto_closed`, reason `reviewed_unsupported` and `live_auto_closed` true; otherwise both kept. `live_decision_id` kept |
| `catalog_metadata_decision.reviewed_value`, `target='live'` | `{}`, what an unsupported decision stores |
| `catalog_auto_settlement.before`/`after`, `subject='printing'` | Minus keys `inputs`, `identity`, `claim`; no code reads them |

With every Live column constant or null, the audit needs no vocabulary and no basis exception: a non-null identity or claim
of any origin is refused by rule 2. Dev derives its own Live values if a later rule can.

**Override Editions** (`descriptor_plan`). A descriptor is in vocabulary when every key with its canonical value
(`json.dumps(value, sort_keys=True)`; a `stamp` list element by element) occurs on an imported Edition or is `stamp`
`pokemon-center`, `size` `standard`, `kind` `unspecified` or `label` `Unspecified Variant`. In vocabulary: the descriptor is
kept and `descriptor_key` is `json.dumps(descriptor, sort_keys=True)`, unless a kept key of that Printing (every imported
Edition's, then earlier kept override Editions' in id order) already equals it. Otherwise, and on such a collision, the Edition is **replaced**: descriptor
`{"label": "Staging variant <n>"}`, key likewise, where n counts the replaced Editions of that Printing from 1 in id order. The
label is shown to people, so it carries no id. Keys stay unique: no kept descriptor can start with the prefix.

A replaced Edition is deliberately **not** equivalent to production's. Everything that rested on the descriptor is put into
an existing state:

| Dependent | State for a replaced Edition |
| --- | --- |
| `catalog_edition_metadata` | `mapping_state` `unverified`, `mapping_reason` `reviewed_unmapped`, `auto_closed` true; `product_id`, `quote_variant`, `mapping_basis`, `mapping_decision_id`, `matching_activation_id`, both `accepted_*` null; `mapping_candidate`, `quote_candidate`, `source_variant`, `unknown_fields`, `mapping_evidence` `{}`. The state `release_price_slots` writes; imports and rollouts leave it alone, whatever it was before (unverified, quarantined, rule or maintainer verified) |
| `edition_price_binding` | No row. `--rebind-only` then also clears its published price |
| Edition art | No exact-descriptor art: `catalog_edition_art` gives the Printing's own art. Printing-level art choices are recomputed by `--rebind-only` |
| `catalog_metadata_decision`, `catalog_metadata_rejection`, `catalog_auto_settlement` | History, kept; nothing derives state from it without a new decision |
| Holdings, Deck Lists, trades, loans, `catalog_override`, replacements | Unchanged; they name the Edition by id |

Keys are unique by construction: n differs within a Printing, and no kept key can equal one, because a label
starting `Staging variant ` is never in vocabulary and an imported one refuses the export. On the candidate the same rows are
outside the vocabulary, count the same way and map to themselves, so the transform is idempotent. `UNIQUE(printing_id, descriptor_key)` is the
backstop. A collision repeats on the candidate: the replaced
row stays replaced, and no kept key changes. No override Edition aborts the export.

**Strict JSON** (`check_json`, on both sides; an unexpected shape is refused, naming table and id; no coercion, `bool` is not
an int):

- `thread_event.data`: only the keys and shapes of `_EventData` (`api/app/core/social/threads.py:39-75`), with canonical uuid
  strings, ISO dates, non-negative ints, slots `low`/`high`. `kind` matches `^[a-z_]{1,40}$`.
- `catalog_attribute_decision.correction`, `previous_correction`, `derived`: keys and value types of `AttributeValues`
  (`attribute_corrections.py:62-76`).
- `catalog_metadata_decision`, `target='marketplace'`: `reviewed_value` is `{}` or only `product_id` (int or null) and
  `quote_variant` (null or `^[a-z0-9-]{1,40}$`; the route clears one the source record lacks). `checks` is `{}` or exactly the keys
  `printing`, `product`, `variant` (`plan_marketplace`, `metadata_reviews.py:523`), `printing` and `product` being `passed` and
  `variant` `passed` or `not_established`. `target='live'`: `checks` is `{}` (`plan_live`). Any other key in `checks` is refused,
  on export and in the audit. `catalog_edition_metadata.quote_variant` matches the same pattern.
- The checks read only the columns the schema still has: a table or column an `until` entry retired is skipped, not queried.
- `catalog_auto_settlement` `before`/`after`: per `subject` (review, edition, printing) only the keys its writers store, each with its
  value type and allowed values or pattern; any other key is refused. After the printing keys are removed.

### Changed tables (29)

| Table | Columns not copied |
| --- | --- |
| `user` | `email`, `name` pseudonym; `image` null; `emailVerified` true |
| `collector_profile` | `handle`, `handle_key`, `display_name` pseudonym; `trader_id` `md5('trader:'||user_id)::uuid` |
| `discovery_setting` | where `zip` is not null: `zip` `'10001'`, `lat` and `lon` that ZIP's `zip_centroid` values; else null. All enabled collectors share one place |
| `location` | `name`: kept for a root named `Unsorted`; else `'Deck '` (kind `deck`) or `'Location '` plus 12 hex of `md5(id::text)` |
| `thread_message` | `body` `Message removed for staging.`; `client_key` `md5('message:'||id::text)::uuid` |
| `thread_event` | `source_key` null (only migration 162 uses it) |
| `trade` | names: pseudonym of the id, `Former collector` when null; `conversation_id` null; `closed_by` null unless it is a current participant |
| `loan` | `lender_name`, `borrower_name`, `closed_by` the same way |
| `inbox_update` | only rows whose `recipient_id` is an `inventory_owner`; `other_name` `Collector` |
| `missing_card_report` | only rows a `catalog_override` names; `reporter_id`, `set_id`, `set_name`, `collector_number`, `english_name`, `descriptor`, `evidence_url`, `review_reason` null; `note` empty |
| `catalog_override`, `catalog_attribute_decision`, `catalog_card_identity_decision`, `catalog_edition_replacement`, `catalog_rule_activation` | `reason` `Staging copy`; `evidence_url` `https://staging.invalid/` |
| `catalog_metadata_decision` | the same two; `reviewed_value` of `target='live'` `{}` |
| `catalog_review` | the same two where not null; `candidate` as above |
| `catalog_source_reference` | `evidence_url` as above |
| `catalog_auto_settlement` | `before`, `after` as above |
| `catalog_edition` | `descriptor`, `descriptor_key` of override Editions as above |
| `catalog_edition_metadata` | the mapping columns and candidates of replaced Editions as above |
| `edition_price_binding` | only rows whose Edition is not replaced |
| `catalog_generation_printing` | `set_id`, `collector_number`, `source_fingerprint` of `manual` rows as above |
| `catalog_printing_display` | `set_id`, `collector_number` of `manual` rows as above |
| `catalog_printing_metadata` | the `live_*` columns as above, every row |
| `catalog_run`, `catalog_rule_rollout` | `error` null |
| `price_import` | `public_error` null |
| `operations_state` | singleton kept; counters zero, times null, `backup_stale` false |

The audit re-evaluates expressions on transformed rows, so each was chosen to be idempotent.

### Emptied tables (44)

| Why | Tables |
| --- | --- |
| Credentials and sign-in | `session`, `account`, `verification`, `auth_send_event`, `auth_rate_event` |
| Links and queues | `invite_link`, `invite_projection_outbox`, `deck_publication`, `publication_command`, `catalog_public_outbox`, `catalog_approval_code` |
| Handles and lookups | `released_handle`, `handle_lookup_event` |
| Old conversations | `conversation`, `conversation_member`, `message` |
| Reports, moderation, refusals | `trade_report`, `trade_report_message`, `trade_report_trade`, `moderation_event`, `block`, `friend_request_declined`, `catalog_attribute_report`, `catalog_metadata_report` |
| Retry, undo and drafts | `move_manifest`, `move_manifest_entry`, `move_manifest_item`, `move_response`, `mutation_request`, `mutation_response`, `location_command`, `inventory_undo`, `collection_import`, `collection_import_row`, `collection_import_start` |
| Derived, host-local or telemetry | `deck_format_result`, `operations_alert`, `operations_counter`, `operations_hour`, `operations_quota`, `art_object`, `art_hit`, `art_fetch_failure`, `art_large_upgrade` |

The only foreign key from a kept table into an emptied one is `trade.conversation_id`, which is nullable and set to null.

### Copied tables (55)

| Group | Tables |
| --- | --- |
| Identity (opaque ids) | `inventory_owner`, `owner_binding` |
| Collections and decks | `holding`, `borrowed_holding`, `deck_list`, `deck_list_line`, `deck_cover` |
| Social and trading facts | `friendship`, `legacy_contact`, `thread`, `thread_member`, `thread_round_source`, `trade_line`, `trade_pick`, `trade_accept`, `trade_want`, `loan_line`, `loan_pick`, `loan_return`, `loan_return_line`, `loan_notice_seen` |
| Catalog | `catalog_attribute_correction`, `catalog_attribute_state`, `catalog_check`, `catalog_derived_attribute`, `catalog_derived_reprint_group`, `catalog_evolution_root`, `catalog_format_standing`, `catalog_format_standing_key`, `catalog_generation`, `catalog_generation_edition`, `catalog_generation_set`, `catalog_generation_set_count`, `catalog_identity`, `catalog_pokemon_promo_art`, `catalog_printing`, `catalog_printing_art_product`, `catalog_printing_fallback_art`, `catalog_public_clock`, `catalog_reprint_group_assignment`, `catalog_reprint_group_link`, `catalog_reprint_group_membership`, `catalog_rule_state`, `catalog_set_code`, `catalog_state` |
| Owner's catalog decisions | `catalog_likely_reprint_decision`, `catalog_metadata_rejection`, `catalog_printing_replacement` |
| Prices and scanner | `public_price_ref`, `tcgplayer_price`, `tcgplayer_product`, `scanner_fingerprint`, `scanner_fingerprint_failure`, `scanner_index` |
| Reference | `zip_centroid` |

### Rebuilt table (1)

`schema_migration`, by the replay above.

Kept ids without a foreign key: `catalog_auto_settlement.actor_id` (the owner). An `inventory_owner` row can outlive its
`user` row; its opaque id is kept because kept rows need it.

### Slice 1 tests

`tests/tooling/test_staging_clone_policy.py` (no database; copy `tests/tooling/test_migration_tracks.py` for structure):
`test_tables_match_migrations` (every non-TEMP `CREATE TABLE` in the root track, plus `schema_migration`, equals the policy;
29, 55, 44 and 1 per action), `test_every_column_has_a_decision`, `test_no_not_null_fk_from_kept_to_emptied` (from the core
and root DDL; only `trade.conversation_id` points in), `test_manifest_refusals`, `test_check_ledger` (missing pre-cutoff
file, missing core file, unknown name, changed hash, inserted `core/002` accepted), `test_json_rules` (string digits for an
int, `true` for an int, extra key, bad uuid, an `int` quantity below 0).

`api/tests/test_staging_clone.py` uses scratch databases (the `scratch` fixture of `api/tests/test_migration_tracks.py`): a
`source` migrated with `migrate.py` and reached by the app by setting `DATABASE_URL` (`api/app/db.py` reads it per call), and
an empty `candidate`.

| Test | Asserts |
| --- | --- |
| `test_schema_equals_policy`, `test_new_column_aborts`, `test_new_table_aborts`, `test_changed_type_aborts` | `check_policy` against the real schema and after each `ALTER` |
| `test_canary` | A distinct marker, in email, phone and prose form, in every text, jsonb and array column a person can fill, through the real routes where one exists (submit and approve a Printing and an Edition report, with markers in set id, set name, number, name, label, other descriptor key, note, link and reason; a Live correction, whose name must not survive either; a thread message). No marker in `row::text` of any candidate table or the decompressed artifact, except the card and set names. Also after `rule_rollout` and the public backfill run on the candidate |
| `test_vocabulary_keeps_safe_values` | An approved Printing in an imported set keeps an imported number; the approve-Printing sentinel still refuses a mapping; an override with `{"type":"holo","stamp":["pokemon-center"]}` on an `svp-*` Printing still withholds art through `catalog_edition_art`, before and after rollout |
| `test_replaced_edition` | Parametrized over unverified, quarantined, rule-verified and maintainer-verified, with descriptors `{"label": typed}`, `{"type":"holo","thirdParty":typed}` and a Pokémon Center stamp plus a typed key: the exact replaced state, no binding, no published price after `--rebind-only`, the Printing's art, unchanged after `rule_rollout`, `refresh_editions` and V1 to V3 activation |
| `test_replacement_keys` | Two replaced siblings, a sibling whose typed label equals the other's replacement key, and an imported label starting `Staging variant ` (refused). Labels are `Staging variant 1` and `2` in id order, contain no uuid, and are unchanged by a second pass on the candidate |
| `test_live_never_copied` | Maintainer eligible, suspended with inputs, never-eligible with inputs, and plain rows load as above and pass every CHECK. After rollout and backfill each is still `unsupported` with null identity and claim and its public Printing record's `live` has state `unsupported` and null identity and rule version; closed rows also keep their reason (an open row may become `rule_uncovered`) |
| `test_live_bypass_rejected` | An artifact row with basis `rule`, null inputs, a valid activation and an arbitrary identity; one with only a claim; and one with only a basis: each refused |
| `test_number_membership` | `1234/5678` absent from imports becomes `S0` and stays so |
| `test_export_role` | Export succeeds as a role holding only `grants`, and that role cannot read `session` |
| `test_a_migrate_cannot_slip_between_the_claim_and_the_rows` | Two connections: the load pauses after its replay with the claim held; a second migrate (`migration_tracks.apply`, then a row insert) must wait on a lock (seen in `pg_stat_activity`), and after the load commits its row is still there beside the loaded rows. Runs with the ledger table absent and already present |
| `test_a_running_migrate_makes_the_load_refuse` | A migrate holds an uncommitted ledger row; the load waits, then refuses ("not empty") and changes nothing. Also: an uncommitted ledger creation and an idle lock end in "the target is busy" within the timeout |
| `test_decision_checks_keys_are_refused` | A marketplace `checks` with a synthetic email key or an extra key, and a Live `checks` that is not `{}`, are refused on export and by the audit on a loaded candidate |
| `test_a_retired_column_is_not_read_by_the_json_checks`, `test_a_table_with_no_columns_is_not_missed` | A column an `until` entry retired is dropped and the export still works; a table with no columns fails `check_policy` and the export |
| `test_artifact_file_shape` | Also: data in a member's padding is refused, and a file swapped in after the header walk changes nothing the tar reads (one descriptor) |
| `test_event_string_aborts` | An arbitrary string in an allowed event key aborts the export and an altered artifact fails the audit |
| `test_round_trip` | Every trigger, CHECK, foreign key, index, sequence and identity definition equals a fresh migration. Null participants, orphan `closed_by`, closed rounds, a promised loan, pending friendship, generated columns |
| `test_shared_sequence` | Highest id in `trade_pick`; an insert into each of `loan_pick` and `trade_pick` then succeeds with a new id |
| `test_audit_rejects` | One artifact with consistent counts and hashes per row of the trigger table that has a rule: each deferred rule, a removed `collector_profile`, an empty Deck's `deck_list`, Printing display, Printing metadata, Edition metadata, reprint membership row, an altered `category`, a Printing under a merged identity, a revision above the clock. Also an original handle of the right shape, a row in an emptied table, a missing singleton, a replaced Edition whose metadata still holds a mapping, a disabled trigger, an unknown trigger. Accepted: a user without an `inventory_owner`, a round whose participants are all null |
| `test_trigger_list` | `TRIGGERS` equals the user triggers of a fresh migration |
| `test_conforming_artifact` | The export of a database with `session`, `account` and art rows loads: listed, zero rows, no member. A zero-row table with a member, and a counted table without one, are refused |
| `test_artifact_rejects` | `holding` omitted, `holding` with zero rows, an extra table, a column omitted, a `schema_migration` member, a ledger claiming a migration whose columns are absent, a raw `pg_dump` file, age |
| `test_ledger_replay` | Release ledger; one ending exactly at the cutoff; an older ledger past the cutoff whose policy entries are newer, then `migrate.py` and `check`; a stale policy entry fails `check`; an `until` entry on both sides; both refusal cases above on a real database |
| `test_fixup` | No binding, binding without user, and the owner's email set; only one row changes |
| `test_errors_hide_values` | A CHECK violation's reported text contains no row value |
| `test_load_never_echoes_artifact_strings` | A marker as an unknown table key (with and without rows), malformed entry, extra or renamed column, column type or ledger name never reaches the load's output; fixed sentences and counts do |
| `test_audit_never_echoes_artifact_strings` | The same for audit |

Commands, all from the repository root; record the counts. Pass means no failure and no skip:

```sh
python3 scripts/local_test_db.py doctor
.venv/bin/python -m unittest discover -s tests/tooling -p 'test_staging_clone_policy.py' -v
npm run verify -- --suite api -- api/tests/test_staging_clone.py api/tests/test_migration_tracks.py api/tests/test_missing_cards.py
npm run check && npm run guardrails
```

Stop and report if: a listed column or table differs from the live schema, a transform cannot be made idempotent, a
foreign-key cycle has no deferrable edge, real production-shaped fixtures break an audit rule that a trigger allows, or a
step needs a file outside the four.

## Slice 4 decisions

These were settled while slice 4 was planned and built. They override earlier text in this document where the two differ.

- **Import service.** Compose gains a `clone-import` service in the `import` profile. It connects with the import role's URL, has no egress and uses `logging: none`, and mounts the artifact scratch read-only. It also gets `OWNER_EMAIL`, because the fixup step names the owner's account from it.
- **Import role.** `clone-import` creates `prizecheck_import` and sets its role defaults on every build; `setup` does not, matching the export role. The role can log in only during a build, with a password made for that run.
- **Autovacuum.** The load turns autovacuum off for each candidate table, toast tables included, inside its own transaction, and the switch turns it back on. Tables that `migrate.py` creates later are not covered, because their rows come from rows the audit has already passed.
- **Failed builds.** A failed build drops its candidate at once. Its output file, `state/clone-import.out` (root-only), and the artifact stay until the next clone command, which removes them first.
- **Anti-wraparound.** The remaining anti-wraparound autovacuum path is accepted. Running the audit inside the load's transaction would close it; that is a slice 1 change, left for later.
- **Pull settings.** The dev env file gains `STAGING_PULL_DEST`, `STAGING_PULL_KEY` and `STAGING_PULL_KNOWN_HOSTS`. They are refused on production and required on dev when `STAGING_CLONE=on`.
- **Switch deadline.** The switch's five-minute limit is enforced as a timeout on each call, not by a watchdog.
- **Smoke check.** The candidate smoke check covers the API mount and auth's database URL as well as health.
- **Status.** `clone-status` reads its state from `state/clone-last`. It warns when the active clone is older than 36 hours.
- **Readiness.** `ready` imports the app lazily.
- **Strict backfill.** `scripts/backfill_public_catalog.py --strict` fails the build on any conflict or pending row. The default behaviour is unchanged.
- **Deploy timeout.** A deploy waits up to seven minutes for a running switch, so the dev deploy job's timeout goes from 30 to 35 minutes.
- **Backups.** Backups and pre-deploy dumps skip clones, and dumps older than 14 days are pruned.
- **Daemon-restart test.** The kill test across a Docker daemon restart is opt-in locally. If it can't run, it becomes a pilot step on the dev host before the timers are enabled.
- **Locks.** The lock order is clone.lock, then deploy.lock, then dataset.lock. A build holds only clone.lock, so a deploy can run during a build, and the switch then refuses. Child processes close all three lock descriptors.
- **Dropping datasets.** `base` is never dropped. A candidate is dropped only when no pointer references it, or when it never became active.

## Threats

| Threat | Mitigation |
| --- | --- |
| A new personal column slips through | No wildcard; runtime abort; static table check on every pull request; column check with a database; canary test |
| Re-identification | Not prevented. Ids, collections, trades, cash amounts, times and approved card names are kept, so this is pseudonymous personal data. Same access rules as production data |
| Unreviewed dev code or a dev shell reads the copy | Accepted by decision 1. Dev stays tailnet-only and owner-only; do not paste dev data into public issues or pull requests |
| The pull key is stolen | It can read one sanitized file, from one address, over the tailnet |
| Dev host compromise reaches prod | Tag the dev host and grant it only tcp:22 on prod; every other prod key stays off dev. The owner checks the policy before any key is made |
| A hostile or wrong artifact | Pinned host key, hashes, caps, strict members, a locally built schema and inventory, locally recomputed transforms. No SQL, policy or ledger row comes from prod. A plausible artifact that drops some rows of a table is not detectable |
| Dev mails or signs in real people | The cloned-dataset guard on every command; emails invalid; accounts and sessions empty |
| Production links work on dev | No production token is exported |
| Export slows or blocks production | Night schedule, time limits, disk check, one snapshot, and the fence before migration |
| Data outlives its purpose | Artifact deleted after load; two clones at most; clones are never dumped. There is no account deletion today; when it exists, a deletion reaches dev at the next clones |

## Failure modes

| Failure | Dev serves | Recovery |
| --- | --- | --- |
| Export aborts or is cancelled, or prod is unreachable | Current dataset | Fix the policy or host; the next run catches up; staleness shows after 36 h |
| Artifact refused, or production is ahead of dev | Current | Next night, `clone-now`, or deploy dev from a commit that contains `main` |
| Load, audit, `ready` or a dev migration fails on the candidate | Current | Candidate dropped at the next run; the log names the step, never row content. This is the result staging exists to find |
| Disk too full, or a one-off command holds `dataset.lock` | Current | Free space, or the next night |
| A deploy ran during the build, or cloning was paused | Current | The switch stops before the marker |
| Candidate fails smoke | Previous pair, restarted | Read the log |
| A stop fails, power loss, timeout or kill after the marker | Nothing; `web` is stopped | Next clone run or `clone-recover` starts what `state/dataset` names; a deploy or rollback stops everything and starts its own release on it |
| The recorded pair cannot start | Nothing | Marker stays; deploy a fix, or `clone-rollback <id>`, neither of which starts it first |
| Bad clone found later | New dataset until acted on | `clone-rollback`, then `clone-pause` |

## Tests for later slices

- **Slice 2** (fake-`docker` harness, `tests/tooling/test_host_deploy_script.py`): prod render unchanged; id validation;
  env-file keys refused; with the marker each entry command is refused, including `compose --profile tools run`, `compose -f
  x up`, `compose exec` and one already waiting for the lock when a switch dies; a command queued on `base` that gets the
  lock after a switch is guarded against the clone; recover with a failing stop and a missing API container; a deploy over a
  marker whose recorded pair cannot start.
- **Slice 3:** a deploy with no role, with a role and no session, and with sessions, on an empty database too;
  `STAGING_EXPORT` turned off while one runs; a login attempted between `NOLOGIN` and the drain; a session that will not end
  fails the deploy before it changes anything; a deploy before, during and after export registration; a cancelled attempt
  leaves `latest.tar`; the export role reads only granted tables; nothing in the container log; the ten units and each row
  of the timer table, with a switch between rows disabling what it must. The forced-command test above runs once on a local
  `sshd`.
- **Slice 4:** the server-log test plan under "Server log". Kill the script after every switch step, then assert the published port answers only when the running
  containers equal `state/dataset`. Before the pointer commit recovery serves the old pair, after it the new one with every
  write acknowledged there. A recorded pair that never starts: recover fails, `clone-rollback <id>` serves the previous pair
  without those writes, a wrong id is refused, and the abandoned dataset still holds them. Repeat the kill test once on a
  real local Compose stack with a daemon restart. Pause requested during a build; a deploy waiting on a switch; `ready`
  against `busy`, `failed`, `digest_mismatch` and a store without prices; rollback clears sessions; `backup` and `pre-*` skip
  a clone; retention never drops `base`, and dumps of 13 and 15 days are kept and removed by each pruning command, while
  paused too. `auth/tests/cloned-owner-sign-in.test.ts`: bound owner, kept user row, empty `account`: an email code and a
  matching verified provider sign in; another kept user and a non-matching provider address do not.

## Host steps only the owner can do

1. Take a last dev backup; the first clone replaces dev's data.
2. Review the tailnet policy. Recommended: give the dev host its own tag, then one grant from that tag to prod tcp:22,
   keeping the owner's own access rule.
3. On prod, after the release that carries the exporter: reinstall the host files, create the user, directory
   and key line (`clone-export` creates the export role itself), set `STAGING_EXPORT=on` (no timer), run `setup`. Run one export by hand; record its time, size and load.
4. On dev: reinstall the host files, create the key, pin prod's host key from a trusted session, confirm the key returns only
   the artifact whatever it asks for. Set `STAGING_CLONE=on` (no timer), run `setup`, `clone-now`, sign in.
5. When the measurements look right, set the two `_TIMER` flags and run `setup` on each host. Remove `base` after a week of
   good clones.

## Rollout

| Slice | Content | Owned files |
| --- | --- | --- |
| 1 | Policy, export, load, audit, fixup and their tests | the four files in "Slice 1" |
| 2 | Dataset pointer, marker, admission, recover, guard; no clone yet; production render unchanged | `compose.deploy.yml`, `prizecheck-deploy.sh`, `test_host_deploy_script.py`, `test_deploy_pipeline.py`, `docs/deployment-dev.md` |
| 3 | `clone-export`, the fence, all six new units, host selection, digest list | `compose.deploy.yml`, `deploy/host/*`, both workflows, both guides, the two tooling tests, prod env example |
| 4 | `clone-import`, `-now`, `-pause`, `-resume`, `-rollback`, `-recover`, `-status`, `psql`; `ready`; backup rules; lock wait | `prizecheck-deploy.sh`, `staging_clone.py`, their tests, `auth/tests`, `deploy-dev.yml`, dev env example, `docs/deployment-dev.md` |
| 5 | Release to `main`, owner host steps, a week of watching | none |
| 6 (optional, each separate) | Art carry if measured; owner session carry; Listed Decks with new tokens; production-mode dev; tester accounts | decided then |

Slices 2 to 4 share the host script and run in order. Slice 1 can run beside slice 2. Each gets its own independent review;
slices 1, 3 and 4 are security and data changes. If a later step stops, slices 1 and 2 are harmless alone.

## Decisions

**Decided by the owner, 2026-11-24: every recommendation below.** 1(b) with decision text blanked, 2(a), 3(a), 4(b), 5(a),
6 manual pilot then nightly, 7(a). This approves no host step, commit, push or release; each is asked for separately.

1. **What is copied.** (a) everything; (b) sanitized as above; (c) catalog only plus invented collectors. **Recommend (b).** Be
   honest: it is pseudonymous, not anonymous, and dev code and operators can read real collections and trade facts.
   `PRODUCT.md:56` promises that friends never see Location or Deck names and the public sees only snapshots; (b) keeps that. The
   sign-in page points at a privacy notice that does not exist yet (`docs/planning/app-redesign/spec.md:798`), so nothing written
   permits or forbids a staging copy (exact holdings, amounts, times and production ids can be joined with production); say so in that notice before the first clone. If that is not acceptable, choose (c); the second advisor recommends
   starting there, with a seeded friendship, trade and loan. (c) misses what (b) exists to find: dev migrations failing on real collections. Sub-choice:
   blank the owner's catalog decision text (recommended; staging does not need it) or keep it.
2. **Sign-in.** (a) owner only; (b) an allowlist that binds testers to cloned collectors; (c) separate invented tester accounts.
   **Recommend (a) for v1**, then (c). Never (b): it would let one person act as another real collector.
3. **Where the dump is made and how it travels.** (a) sanitize on prod, dev pulls by restricted SSH; (b) object storage; (c) a CI
   courier; (d) prod pushes; (e) sanitize on dev. **Recommend (a).** SSH over the tailnet encrypts transit; disks rely on host
   encryption and permissions; no separate file encryption in v1. Retention: one artifact on prod, none on dev after load, two
   clones, dumps 14 days. Only dev root holds the pull key; the owner holds prod root. (d) breaks the no-outbound rule; (e) puts raw data on dev.
4. **Overwrite or keep.** (a) always overwrite; (b) overwrite with an expiring pause; (c) clone only by hand. **Recommend (b)**:
   `clone-pause <days>`, 1 to 14, then it resumes by itself. Pausing also stops fresh prices and catalog.
5. **Links, jobs and shared ids.** (a) no Published Decks or Invite Links copied, refresh timer off on dev; (b) Listed Decks under new
   tokens; (c) production tokens. **Recommend (a), then (b).** Never (c). Catalog public references and user ids stay equal to
   production's on purpose: they are needed by foreign keys and orderings and grant nothing without a session.
6. **Schedule and reporting.** (a) before the catalog refresh; (b) after it; (c) by hand. **Recommend (c) as a
   pilot, then (b)**: nightly export after the catalog refresh, import an hour later, both `Persistent`. The export skips if the refresh is still running, and
   a deploy cancels it. A failed unit, `status`, `readiness` and each dev deploy report a clone older than 36 h; there is no paging system.
   `clone-now` and `clone-rollback` are manual.
7. **What else is staging.** Options: (a) data only; (b) also `NODE_ENV=production`, proxy trust and dev's own OAuth clients; (c) a
   second ARM host. **Recommend (a) now, (b) next** with a separate review, since production mode refuses file mail and dev
   would need a provider first. Different on purpose: secrets, origin, owner-only signup, file mail, no internet entry, amd64, one
   rate-limit bucket until proxy trust is set, refresh and backup timers off, empty Deck store.

## Interaction with the native sign-in draft (#676)

That draft wants a dev host that passes `NATIVE_SIGN_IN` and adds migration 169. The flag is an env-file setting, so clones do not
touch it, but slice 2 and #676 both edit the Compose file and host script and must land in order. Migration 169 on dev before
production is the normal dev-ahead case: it is applied to the candidate and its tables start empty. Its tables must be added to
the policy **in the same change** (expected: emptied, as credentials), or the slice 1 check fails. Any native session or grant made
on dev is lost at the next clone, so test sign-in under `clone-pause`.

## Must be measured or proven before the timers are enabled

- Export time and size on the production instance, request latency and free disk during it; memory for
  `catalog_generation.raw_gzip` and `scanner_index.bytes`.
- Whether production already satisfies the audit's promise, leaf and pair rules, and how many values each vocabulary rule
  replaces (the exporter reports counts only).
- Whether production's columns and types equal a replay of its ledger; constraints and indexes are not compared.
- Build time of replay, rollout, backfill and price publishing, nightly; and that a switch fits in 5 minutes.
- That `compose stop` survives a daemon restart and a reboot on the dev host's own container autostart.
- That `deck_format_result` rows are recomputed on demand with no visible error; art refetch and orphan volume.
- Owner sign-in on a loaded clone by code and by a provider.
