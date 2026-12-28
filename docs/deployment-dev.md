# Dev deployment on Linux

Running **Deploy dev** by hand on `dev` deploys PrizeCheck to a Linux dev host once the commit passes the verification gate. A push to `dev` deploys nothing. The app is reachable only on your Tailscale tailnet, at an HTTPS address such as `https://ryan-dev-vm.tail791645.ts.net`. There's no port forwarding, Funnel, or public reverse proxy.

This guide covers the dev environment. Production runs on Oracle Cloud and reuses the same image build and deploy script, with its own project name, data directory, secrets, GitHub environment and SSH key (see [Adding production later](#adding-production-later)).

The guide has three parts: host and account preparation, installing the host files with `setup`, and following the readiness report. Examples use an Ubuntu 26.04 systemd VM named `ryan-dev-vm`. Run host commands as root (use `sudo -i` for an administrative session); use a separate operator key for shell access. CI's key is restricted to the deploy gate.

The unchanged host script still links to `docs/deployment-unraid.md` and may suggest legacy plugins when prerequisites are missing. That compatibility stub maps its messages here. Follow this guide's Linux instructions instead.

## How it works

```
Actions → Deploy dev → Run workflow (branch dev)
  └─ GitHub Actions: Deploy dev (.github/workflows/deploy-dev.yml)
       ├─ build    the shared build (.github/workflows/build-images.yml), which production also uses:
       │    ├─ verify    the default checks: format, lint, compile, build, unit tests (.github/workflows/verify.yml)
       │    ├─ images    build api, auth, web and scanner-index natively for amd64 and arm64; push per-architecture tags
       │    └─ manifests join them into one :<commit> index per image (plus a moving :dev pointer)
       └─ deploy   join the tailnet as tag:ci (ephemeral) → SSH to the dev host with a forced command
                     └─ prizecheck-deploy.sh deploy <commit> <host-file digest>
                          ├─ pull the three :<commit> images (one-time GHCR login, deleted afterwards)
                          ├─ start PostgreSQL and list pending migrations
                          ├─ if any are pending: pg_dump, stop the app, run scripts/migrate.py
                          ├─ new install only: initialize the public projection store
                          ├─ start api → auth → web and wait for their health checks
                          ├─ smoke checks over loopback (below)
                          └─ pass: record the release · fail: bring the previous release back, fail the job
```

Containers (`compose.deploy.yml`, Compose project `prizecheck-dev`):

| Service         | Image                                              | Role                                                                                                        | Network reach                                     |
| --------------- | -------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `web`           | `ghcr.io/ry-cen/prizecheck-web:<commit>`           | nginx (non-root) serving the Vite build; proxies `/auth/*` and `/api/*` to `auth`                           | The only published port: `127.0.0.1:18088`        |
| `auth`          | `ghcr.io/ry-cen/prizecheck-auth:<commit>`          | The unchanged Better Auth gateway (`auth/src`, compiled to JS), signs requests to `api`                     | Internal; outbound allowed for an HTTP mail relay |
| `api`           | `ghcr.io/ry-cen/prizecheck-api:<commit>`           | FastAPI under uvicorn: one process, no reload, no access log                                                | Internal; outbound allowed for TCGdex imports     |
| `db`            | `postgres:16-alpine`                               | PostgreSQL                                                                                                  | Internal-only network, never published            |
| `tools`         | the `api` image                                    | One-off runs: migrations, store initialization, `bind_owner.py`                                             | Started only by the deploy script or operator     |
| `scanner-index` | `ghcr.io/ry-cen/prizecheck-scanner-index:<commit>` | The card scanner's fingerprint index job (`scripts/scanner_index_job.py`), run by hand after a catalog pull | Database, and `assets.tcgdex.net` for artwork     |

With `PRIZECHECK_RIFTBOUND=on`, `compose.riftbound.yml` adds `riftbound-api` and `riftbound-tools`. Both mount one folder, `riftbound-public/` below, and Pokémon's containers don't. See [Turn Riftbound on for dev](operations/riftbound-dev-enablement.md). The switch is off when the key is absent.

Containers find each other by service name (`db`, `api`, `auth`). The browser talks to one origin, as it does in local development. The session, request-signing and public-read paths are the existing code, unchanged.

Persistent data lives on the host under `PRIZECHECK_DATA_DIR`:

| Directory           | Contents                                                                              | Owner (uid) |
| ------------------- | ------------------------------------------------------------------------------------- | ----------- |
| `postgres/`         | PostgreSQL cluster                                                                    | postgres    |
| `public/`           | Public projection and shared records store (published decks, discovery)               | 10001       |
| `mail/`             | `codes.jsonl`, the sign-in codes while `MAIL_MODE=file`                               | 1000        |
| `art/`              | Card art stored on first request (ADR 0020); regenerable                              | 10001       |
| `riftbound-public/` | Riftbound's Published Decks and public card file, only with `PRIZECHECK_RIFTBOUND=on` | 10001       |

`art/` holds the card pictures the API fetched from TCGdex on first request and serves from `/api/art`. It is regenerable, so `backup` leaves it out on purpose; deleting it only costs refetches. After copying an updated `prizecheck-deploy.sh` to the host, run `prizecheck-deploy.sh setup` once: it creates `art/`, and deploys refuse to run without it. The same holds for `riftbound-public/` while Riftbound is on ([how to install it](operations/riftbound-dev-enablement.md#install-the-folder)). `backup` leaves that folder out too, because it can be made again from Riftbound's database.

Deploy state lives under `PRIZECHECK_HOME` (`state/current`, `state/previous`, `state/history.log`, `backups/`).

## Behaviour to know about

- **Sign-in codes go to a file, not to email.** No email provider has been selected yet (see [signup readiness](signup-readiness.md)), and the gateway refuses console and file mail under `NODE_ENV=production`. So dev runs with `NODE_ENV=development` and `MAIL_MODE=file`. Codes are written with mode 0600 to `mail/codes.jsonl` and never to container logs; read them with `prizecheck-deploy.sh sign-in-code`. `SIGNUP_MODE` is fixed to `owner-only`. Production must use `MAIL_MODE=http` with `NODE_ENV=production`.
- **Deploys with pending migrations cause downtime.** The deploy script stops the old release before migrating, so the old application never serves against a half-migrated schema (see the migration 026 notes in [release](operations/release.md)). Deploys without pending migrations replace containers with only a few seconds' interruption.
- **A deploy interrupts running imports.** Catalog imports are child processes of the `api` container, so recreating it ends them. Avoid deploying during a full catalog pull. A failed or interrupted pull keeps the previous successful catalog; check **Owner controls** after the deploy and start the pull again.
- **Migrations are never reversed.** Rollback starts the previous images against the current schema. The repository expects each migration to stay compatible with the previous release ([release](operations/release.md) has an opt-in check), but this pipeline doesn't run that check, and no check can cover every data state. To return to an older schema, restore a pre-migration dump (see [Restoring the database](#restoring-the-database)).
- **One rate-limit bucket.** `TRUSTED_PROXY_IPS` is empty, so the gateway ignores forwarding headers and sees every browser as the `web` container. The per-IP limits (code sends, public reads) are shared by everyone using dev. That's fine for a single owner.
- **No URLs in logs.** Published-deck URLs are capability links. nginx and uvicorn access logs are off, and nginx logs only its own critical failures. Container logs rotate at 3 × 10 MB per service.

## Part 1. What only you can do

Prepare the host and credentials before enabling deployments.

### 1. Prepare the Linux host

Use a supported Ubuntu system with systemd, local persistent storage, Docker Engine and OpenSSH. Install `openssh-server`, enable it with `systemctl enable --now ssh`, and permit root public-key authentication (`PermitRootLogin prohibit-password`). Keep an operator session open while changing SSH settings. Install and authenticate Tailscale on the host, with Tailscale SSH **off**:

```bash
tailscale set --ssh=false
```

Choose a real filesystem that supports PostgreSQL, atomic renames and `flock`; avoid network or FUSE storage. These examples use:

```bash
export PRIZECHECK_HOME=/srv/prizecheck-dev
```

### 2. Install Docker Compose

Install Docker Engine using Docker's Ubuntu apt repository and its Compose v2 plugin. Enable the daemon with `systemctl enable --now docker`. Check:

```bash
docker version
docker compose version
```

Compose must be v2 **2.20 or later**, for `up --wait --wait-timeout`. The script also accepts standalone `docker-compose` v2. Do not substitute Ubuntu's older Compose v1 package.

### 3. Configure Tailscale for CI

In the [Tailscale admin console](https://login.tailscale.com/admin):

1. **Access controls**: make CI a tag that may reach only SSH on the dev host. Merge this into your policy. Use the dev host tailnet IP from `tailscale ip -4` on the host.

   ```jsonc
   {
     "tagOwners": {
       "tag:ci": ["autogroup:admin"],
     },
     "hosts": {
       "ryan-dev-vm": "100.x.y.z",
     },
     "grants": [
       // Your own devices keep their access. Do NOT keep a rule with "src": ["*"]:
       // it would give tag:ci (and every tagged device) access to everything.
       { "src": ["autogroup:member"], "dst": ["*"], "ip": ["*"] },
       // CI runners: SSH to the dev host only.
       { "src": ["tag:ci"], "dst": ["ryan-dev-vm"], "ip": ["tcp:22"] },
     ],
   }
   ```

   If your policy still has the default allow-all rule, replace it as shown. Tailscale's policy preview lets you check that `tag:ci` reaches only `ryan-dev-vm:22`.

2. **Trust credentials** (Settings → OAuth clients): create an OAuth client with the **Auth Keys → Write** scope, limited to tag `tag:ci`. Copy the client ID and secret into GitHub (step 8). The action uses them to mint a short-lived, ephemeral, pre-authorized node for each run, which disappears when the run ends. The `tailscale/github-action` also supports OIDC workload identity federation (`audience`), which needs no stored secret; switch to it later if you want.

3. **DNS**: enable **MagicDNS** and **HTTPS Certificates** (needed by Serve in step 4). Certificate issuance publishes the machine name (for example `ryan-dev-vm.tail791645.ts.net`) in public Certificate Transparency logs. The app itself stays unreachable from the internet.

### 4. Enable Tailscale Serve

Run Tailscale directly on the host so it can reach the loopback web port. Inspect existing routes before configuring HTTPS 443:

```bash
tailscale status --self
tailscale serve status
tailscale serve --bg --https=443 http://127.0.0.1:18088
tailscale funnel status
```

Keep Funnel off. `--bg` persists the route through reboots. The example dev URL is `https://ryan-dev-vm.tail791645.ts.net`; use your machine's actual HTTPS name. Set the same origin in the env file and GitHub. Keep `PRIZECHECK_WEB_BIND=127.0.0.1`.

### 5. Authenticate the dev host with GHCR

The workflow needs no stored registry credential on the dev host. Each deploy pipes the job's short-lived `GITHUB_TOKEN` (`packages: read` and `contents: read`) over SSH. The host logs in to a temporary Docker config, pulls, and deletes the config.

The packages `prizecheck-api`, `prizecheck-auth`, `prizecheck-web` and `prizecheck-scanner-index` are created private and linked to the repository by the first `images` run. If a deploy fails with `Image pull failed`, open each package on GitHub, go to **Package settings → Manage Actions access**, and give `ry-cen/prizecheck` **Read**. A deploy also pulls the `scanner-index` image, so the card scanner's index job is ready to run; start it by hand with `prizecheck-deploy.sh scanner-index-run`.

Optionally, for manual pulls (deploying a specific older commit by hand), store a persistent read-only login. Use a classic personal access token with only the `read:packages` scope:

```bash
DOCKER_CONFIG=/srv/prizecheck-dev/docker-config docker login ghcr.io -u YOUR_GITHUB_USER
```

The script uses this config only when CI hasn't supplied a token. Keep this read-only credential private and outside the repository.

### 6. Create the env file

Create the install directory on the dev host, then copy the example from your workstation (in a checkout of the `dev` commit you're going to deploy) as the env file. Replace `ryan-dev-vm` with the host's tailnet name or IP:

```bash
ssh root@ryan-dev-vm 'mkdir -p /srv/prizecheck-dev/bin'
```

```bash
scp deploy/host/prizecheck-dev.env.example root@ryan-dev-vm:/srv/prizecheck-dev/prizecheck.env
```

```bash
ssh root@ryan-dev-vm 'chmod 600 /srv/prizecheck-dev/prizecheck.env'
```

Generate three distinct secrets, one per command run:

```bash
openssl rand -hex 32
```

Edit `prizecheck.env` (for example `nano /srv/prizecheck-dev/prizecheck.env`):

| Variable               | Value                                                                                                             |
| ---------------------- | ----------------------------------------------------------------------------------------------------------------- |
| `PRIZECHECK_DATA_DIR`  | `/srv/prizecheck-dev/data`                                                                                        |
| `PRIZECHECK_WEB_PORT`  | A free loopback port. Set `18088` (Compose defaults to `8088`); check with `ss -ltn \| grep 18088`                |
| `PUBLIC_ORIGIN`        | The exact URL from step 4, e.g. `https://ryan-dev-vm.tail791645.ts.net`. Use the exact origin served by Tailscale |
| `OWNER_EMAIL`          | The address you sign in with                                                                                      |
| `POSTGRES_PASSWORD`    | A secret (letters and digits only, at least 32 characters; it's embedded in a connection URL)                     |
| `BETTER_AUTH_SECRET`   | A secret                                                                                                          |
| `INTERNAL_AUTH_SECRET` | A secret                                                                                                          |
| `MAIL_MODE`            | Keep `file`, unless you have an HTTP mail relay (then set the three `MAIL_*` relay values)                        |

These values stay in this file only. They aren't in the repository or GitHub, and the deploy script reads individual keys without printing them. Don't reuse them for production.

`setup` (step 9) creates the data directories and checks this file with `check-config`; its report names the key at fault, never the value.

### 7. Generate the SSH deployment key

On your workstation, create a key used only for this:

```bash
ssh-keygen -t ed25519 -N '' -C prizecheck-dev-deploy -f prizecheck-dev-deploy
```

Install the public key on the dev host as a **forced command**. With `restrict`, the key can't open a shell, forward ports or allocate a terminal. It can only ask the deploy script for `deploy <commit> <digest>`, `rollback` or `status`; anything else is refused. Add this single line (with your public key) to root's authorized keys:

```text
from="100.64.0.0/10,fd7a:115c:a1e0::/48",restrict,command="/bin/bash <PRIZECHECK_HOME>/bin/prizecheck-deploy.sh --ssh-gate" ssh-ed25519 AAAA...your-key... prizecheck-dev-deploy
```

Replace `<PRIZECHECK_HOME>` with `/srv/prizecheck-dev` (the absolute install path). Append the line to `/root/.ssh/authorized_keys`, with `/root/.ssh` mode 0700 and `authorized_keys` mode 0600, both root-owned. The `from` restriction limits the key to tailnet source addresses. Do not use this key to copy files or open an operator shell.

Record the host key for CI's verification. On the dev host console, read its fingerprint:

```bash
ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub
```

From a tailnet machine, fetch the key using the **same address CI will use** (`DEV_SSH_HOST` in step 8). The tailnet IP is the most stable choice:

```bash
ssh-keyscan -t ed25519 100.x.y.z > dev_known_hosts && ssh-keygen -lf dev_known_hosts
```

The two fingerprints must match. The content of `dev_known_hosts` becomes `DEV_SSH_KNOWN_HOSTS`. CI connects with `StrictHostKeyChecking=yes`. OpenSSH host keys persist under `/etc/ssh`; verify them again when replacing the host.

Delete the private key file from your workstation after storing it in GitHub (step 8) and testing `status` after setup (step 9).

If Tailscale SSH is enabled for the dev host node (`tailscale set --ssh`), tailscaled answers port 22 on the tailnet address itself and never consults `authorized_keys`. The policy in step 3 doesn't grant `tag:ci` Tailscale SSH, so the deploy is denied rather than let in. Keep Tailscale SSH off on this node, so CI reaches the dev host's OpenSSH.

### 8. Configure GitHub

In `ry-cen/prizecheck` → **Settings**:

1. **Environments → New environment `dev`**: under deployment branches, allow only `dev`. Optionally add yourself as a required reviewer for manual approval of each deploy.
2. **Environment secrets** (in `dev`):

   | Secret                | Value                                           |
   | --------------------- | ----------------------------------------------- |
   | `TS_OAUTH_CLIENT_ID`  | Tailscale OAuth client ID (step 3)              |
   | `TS_OAUTH_SECRET`     | Tailscale OAuth client secret (step 3)          |
   | `DEV_SSH_PRIVATE_KEY` | The content of `prizecheck-dev-deploy` (step 7) |

3. **Environment variables** (in `dev`):

   | Variable              | Value                                                    |
   | --------------------- | -------------------------------------------------------- |
   | `DEV_SSH_HOST`        | The dev host tailnet IP (or name) used for `ssh-keyscan` |
   | `DEV_SSH_USER`        | `root` (the default when unset)                          |
   | `DEV_SSH_KNOWN_HOSTS` | The content of `dev_known_hosts` (step 7)                |

4. **Repository variables** (Secrets and variables → Actions → Variables). These are read before the job enters the environment, so they must be repository-level:

   | Variable             | Value                                                                               |
   | -------------------- | ----------------------------------------------------------------------------------- |
   | `DEV_PUBLIC_URL`     | The `PUBLIC_ORIGIN` from step 6 (shown as the deployment link)                      |
   | `DEV_DEPLOY_ENABLED` | `true`. Set this last; until then `verify` and `images` run but `deploy` is skipped |

The workflow uses the job's own `GITHUB_TOKEN` for GHCR. Grants are per job: `contents: read` for `verify`, `images` and `deploy`, `packages: write` only for `images`, `packages: read` for `deploy`, and none for `rollback`. Third-party actions are pinned to commit SHAs.

## Part 2. Install the host files and run `setup`

`setup` is the one command that prepares the host. It does every step a root script can do safely, can be run as often as you like, and changes nothing the second time. Run it again after every change to a host file.

### 9. Install the host files and run `setup`

From your workstation, in a checkout of the `dev` commit you're going to deploy, copy the host files. Replace `ryan-dev-vm` with the host's tailnet name or IP:

```bash
scp compose.deploy.yml compose.riftbound.yml root@ryan-dev-vm:/srv/prizecheck-dev/
```

```bash
scp deploy/host/prizecheck-deploy.sh deploy/host/prizecheck-catalog-refresh.service deploy/host/prizecheck-catalog-refresh.timer deploy/host/prizecheck-backup.service deploy/host/prizecheck-backup.timer deploy/host/prizecheck-clone-export.service deploy/host/prizecheck-clone-export.timer deploy/host/prizecheck-clone-import.service deploy/host/prizecheck-clone-import.timer deploy/host/prizecheck-clone-prune.service deploy/host/prizecheck-clone-prune.timer deploy/host/prizecheck-riftbound-refresh.service deploy/host/prizecheck-riftbound-refresh.timer deploy/host/prizecheck-dev.env.example root@ryan-dev-vm:/srv/prizecheck-dev/bin/
```

The script finds its home as the parent of its `bin/` directory, so keep that layout. The twelve unit files go in `bin/` too; they are part of the digest CI checks, and `setup` renders their service paths for this install and installs them in systemd.

Run `setup` on the dev host:

```bash
bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh setup
```

`setup` stops with an error if the env file (step 6) is missing. Otherwise it:

- creates `data/` (PostgreSQL, the public projection store, mail, card art), `state/`, `backups/`, `signup/` and `signup-active/`, with the owners the containers need. `data/art/` holds the card pictures the API fetched from TCGdex on first request (ADR 0020); it is regenerable, so `backup` leaves it out on purpose, and deploys refuse to run without it. With `PRIZECHECK_RIFTBOUND=on` it also creates `data/riftbound-public/`, empty;
- installs and enables the backup and catalog-refresh systemd timers (below);
- ends with the readiness report, which `setup` also runs for you. Run it alone with `bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh readiness`.

The report prints one line per item, `ok`, `missing` or `warning`, with the command for each item that is not ok. It exits non-zero while a prerequisite for the first deploy is missing: Docker or the Compose plugin, or the env file and its `check-config` checks. Tailscale is checked as a warning only, because the detection can be wrong (it cannot see a Tailscale that runs in a container). It never prints a value from the env file.

`check-config` runs the env file checks without the report (no containers are touched; with Docker Compose installed, it also checks that the rendered configuration publishes the web port on your `PRIZECHECK_WEB_BIND` address only):

```bash
bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh check-config
```

Any `ERROR:` line names the key or file at fault, never its value; fix it and run `setup` again. Once setup succeeds, test the restricted CI key from a tailnet machine (using the same verified address as `DEV_SSH_HOST`):

```bash
ssh -i prizecheck-dev-deploy -o IdentitiesOnly=yes -o StrictHostKeyChecking=yes root@100.x.y.z status
```

Only `status`, `rollback` and the validated deploy command are permitted; use your operator key for installation commands.

**Systemd schedules.** `setup` installs `prizecheck-backup.timer` (03:17 UTC) and `prizecheck-catalog-refresh.timer` (04:00 UTC), with randomized delay and persistent catch-up. Verify them:

```bash
systemctl list-timers 'prizecheck-*'
journalctl -u prizecheck-backup.service -u prizecheck-catalog-refresh.service
```

The refresh imports prices, checks for catalog changes and runs the scanner index. The backup dumps PostgreSQL and archives the public store. Before the first deploy both jobs log that nothing is deployed and exit successfully. Service paths are rendered from this host's install directory; do not install the repository units directly with their production paths.

## Part 3. Follow the readiness report

When the report says `This host is ready for the first deploy`, deploy. After the first deploy, `setup` or `readiness` also reads the app's state through the release's own tools image and lists what is left, each with its command:

| Report item            | Step                                                     |
| ---------------------- | -------------------------------------------------------- |
| The owner is bound     | [12](#12-verify-the-application-and-sign-in)             |
| The catalog rules      | [13](#13-apply-the-catalog-rules-and-import-the-catalog) |
| An active catalog      | [13](#13-apply-the-catalog-rules-and-import-the-catalog) |
| The last price import  | [13](#13-apply-the-catalog-rules-and-import-the-catalog) |
| The scanner index      | [13](#13-apply-the-catalog-rules-and-import-the-catalog) |
| The last catalog check | [Step 9](#9-install-the-host-files-and-run-setup)        |
| The signup mode        | Owner-only on dev                                        |

These items never fail the report: they come after the first deploy.

### 10. Read the report

Run the report whenever you want to know what is left:

```bash
bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh readiness
```

Before the first deploy it lists only the host items. Fix every `missing` line (the `next:` line under it has the command), run the report again, and go on when it says the host is ready.

### 11. Perform the initial deployment

1. Confirm the host files match the commit you'll deploy. On the dev host:

   ```bash
   bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh bundle-digest
   ```

   On your workstation, in the same commit:

   ```bash
   cat compose.deploy.yml compose.riftbound.yml deploy/host/prizecheck-deploy.sh deploy/host/prizecheck-catalog-refresh.service deploy/host/prizecheck-catalog-refresh.timer deploy/host/prizecheck-backup.service deploy/host/prizecheck-backup.timer deploy/host/prizecheck-clone-export.service deploy/host/prizecheck-clone-export.timer deploy/host/prizecheck-clone-import.service deploy/host/prizecheck-clone-import.timer deploy/host/prizecheck-clone-prune.service deploy/host/prizecheck-clone-prune.timer deploy/host/prizecheck-riftbound-refresh.service deploy/host/prizecheck-riftbound-refresh.timer | sha256sum
   ```

2. Run the workflow: **Actions → Deploy dev → Run workflow → branch `dev`, operation `deploy`** (or `gh workflow run .github/workflows/deploy-dev.yml --ref dev`). Pushing to `dev` doesn't start it. The default checks run first (formatting, lint, compilation, build and unit tests), then the images are built and the deploy runs. The deep integration suites do not gate the deploy; run them on demand from **Actions → Verify → Run workflow** with an **integration** choice, or run the full gate locally with `npm run verify`.
3. On a new installation the script applies all migrations and initializes the public projection store. It initializes the store only when the store is empty **and** nothing has been deployed before. A missing store on an existing install stops the deploy instead of silently creating an empty one; see [public projections](public-projections.md) for recovery.

### 12. Verify the application and sign in

On the dev host:

```bash
bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh status
```

```bash
curl -s http://127.0.0.1:18088/api/health
```

Use `172.17.0.1` instead of `127.0.0.1` if you set `PRIZECHECK_WEB_BIND` to the bridge address.

The deploy has already checked all of the following. A failure in any one fails the job and triggers the automatic rollback:

- every container reached `healthy`; `web` checks `/api/health` through nginx → gateway → API
- `GET /api/health` → 200, `GET /api/locations` without a session → 401, `GET /api/public/decks/unknown-smoke-token` → 404 (proves the projection store is readable)
- the served `index.html` is byte-identical to the one in the new `web` image, and every asset it references returns 200
- inside the `api` container, PostgreSQL is reachable and every migration file in the image is recorded in `schema_migration`
- each service runs the image tagged with the deployed commit

Then sign in from a tailnet device:

1. Open `PUBLIC_ORIGIN` and request a code for `OWNER_EMAIL`.
2. Read the code on the dev host:

   ```bash
   bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh sign-in-code
   ```

3. After the first sign-in, bind the owner once. Find the account id (this works on the `base` dataset; while a clone is active `compose exec` is refused, and a named command for it comes with a later release):

   ```bash
   bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh compose exec db psql -U prizecheck -d prizecheck -c 'select id, email from "user";'
   ```

   Then bind it:

   ```bash
   bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh tool /app/scripts/bind_owner.py 'ID-FROM-THE-QUERY'
   ```

From a device that is **not** on the tailnet, the URL must not resolve or connect.

### 13. Apply the catalog rules and import the catalog

A deploy applies the newest version of each catalog rule by itself ([ADR 0021](adr/0021-deploy-applies-newest-catalog-rules.md)); there is no activation step and no environment switch. It does so only once the owner is bound, so the first deploy leaves them unapplied until then. Until both are applied, the daily check records a failed check and starts no pull, and the report lists the rules as missing. Apply them now rather than waiting for the next deploy:

```bash
bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh tool /app/scripts/rule_rollout.py resume
```

It applies the newest rules, finishes any unfinished rollout and prints one line per rule. If a rollout failed, Owner controls → **Rules** shows the error; run the same command again to resume it. Then refresh, open **Owner controls**, and start the full English catalog pull. After the pull, build the scanner's index and import the first prices; the daily refresh keeps both current afterwards through its systemd timer.

```bash
bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh scanner-index-run
```

```bash
bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh tool /app/scripts/price_import_job.py --rematch
```

## Updating the host files

`compose.deploy.yml`, `compose.riftbound.yml`, `prizecheck-deploy.sh` and the twelve unit files (the catalog refresh, the nightly backup, the three staging-clone jobs and Riftbound's card load) run on the dev host as root, so CI never ships them. A stolen deploy key can only deploy images from GHCR with the files you installed. CI sends the digest of the commit's copies, and the host refuses to deploy if its own files differ:

```text
ERROR: Host deployment files differ from commit ...; reinstall compose.deploy.yml compose.riftbound.yml, prizecheck-deploy.sh and the host units (docs/deployment-unraid.md, 'Updating the host files')
```

The digest covers `compose.riftbound.yml` whether Riftbound is on or off, because CI cannot see the switch. When a commit changes any of these files, repeat the `scp` commands in step 9 from that commit, run `setup`, then re-run the failed workflow run. While Riftbound is on, the first commit with `scripts/riftbound_public_store.py` needs the steps in [Install the folder](operations/riftbound-dev-enablement.md#install-the-folder). To check the env file and host files (no containers are touched), run `prizecheck-deploy.sh check-config` on the dev host.

## Viewing logs

| What                      | Command (on the dev host)                                                                        |
| ------------------------- | ------------------------------------------------------------------------------------------------ |
| Deploy output             | The **Deploy on dev host** step of the workflow run                                              |
| Deploy history            | `cat /srv/prizecheck-dev/state/history.log`                                                      |
| Full deploy script output | `tail -n 200 /srv/prizecheck-dev/state/deploy.log` (kept even if the CI job lost its connection) |
| Application containers    | `bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh compose logs -f --tail 200 api auth web`      |
| Database                  | `bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh compose logs --tail 200 db`                   |
| Container state           | `bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh status`                                       |

The application logs fixed operational messages and one line per request, named by its route and never its URL. It logs no codes or credentials. [Response times and request logs](operations/request-metrics.md) shows how to read p50, p95 and p99 from them. Use `docker ps` or the script’s `status` command to inspect containers.

## Troubleshooting

| Symptom                                          | Cause and fix                                                                                                                                                                                                                                                               |
| ------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `deploy` job skipped                             | `DEV_DEPLOY_ENABLED` isn't the repository variable `true`, or a newer commit is now `dev`'s head (that run deploys)                                                                                                                                                         |
| Tailscale step fails                             | OAuth client lacks **Auth Keys: Write** or isn't allowed `tag:ci`; `tag:ci` missing from `tagOwners`                                                                                                                                                                        |
| `tailscale ping` or SSH times out                | The policy doesn't grant `tag:ci` → `ryan-dev-vm:22`, `DEV_SSH_HOST` is wrong, or SSH is disabled on the dev host                                                                                                                                                           |
| `Host key verification failed`                   | `DEV_SSH_KNOWN_HOSTS` doesn't match the address in `DEV_SSH_HOST`; rescan the same address (step 7). Never disable checking                                                                                                                                                 |
| `Permission denied (publickey)`                  | The authorized-keys line didn't persist (check after reboot) or has a typo; the secret must contain the whole private key, including the BEGIN/END lines                                                                                                                    |
| `Refused`                                        | Something other than `deploy`, `rollback` or `status` was sent through the forced command                                                                                                                                                                                   |
| `Host deployment files differ`                   | See [Updating the host files](#updating-the-host-files)                                                                                                                                                                                                                     |
| `Image pull failed`                              | The package doesn't grant the repository Read access (step 5)                                                                                                                                                                                                               |
| `Data directory ... is missing`                  | The array or pool isn't started, or `PRIZECHECK_DATA_DIR` is wrong. The deploy refuses to create data in the wrong place                                                                                                                                                    |
| `Public projection store ... missing`            | An existing install lost `data/public`: restore it (`backup` archives it) or follow [public projections](public-projections.md). On a first install whose store initialization failed, run `prizecheck-deploy.sh init-store <commit>` on the dev host and re-run the deploy |
| `Migration failed`                               | `scripts/migrate.py` runs all pending migrations in one transaction, so nothing was committed and the previous release was restarted. Fix forward with a new commit                                                                                                         |
| `Services did not become healthy` / `Smoke: ...` | The log shows the last 50 lines of each service and the previous release is restored. Typical causes: a wrong `PUBLIC_ORIGIN`, a port already in use, an invalid `prizecheck.env` value                                                                                     |
| Sign-in says the code was sent but none appears  | The address isn't `OWNER_EMAIL`, or the send limits were hit (one per minute, five per day). Check `sign-in-code`                                                                                                                                                           |
| Browser gets `403 Origin required`               | `PUBLIC_ORIGIN` doesn't exactly match the URL in the address bar (scheme, host and port)                                                                                                                                                                                    |

## Staging-clone timers and commands

Dev can serve one recorded dataset copied from production's sanitized export. The settings are `STAGING_CLONE`, `STAGING_CLONE_TIMER` and `STAGING_CLONE_AT` in the env file (each flag `on`, `off` or absent; the time is UTC `HH:MM`); the dev host refuses `STAGING_EXPORT*` set to `on`. The time, the addresses, the account names and the export directory's path live in your private runbook and the env file, not in this repository.

`setup` installs all twelve unit files and then enables exactly the timers this host's settings select and disables the rest:

| Settings                                        | Timers enabled                                                                                                           |
| ----------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `STAGING_CLONE` off                             | `prizecheck-catalog-refresh.timer`, `prizecheck-backup.timer`                                                            |
| `STAGING_CLONE=on` alone                        | `prizecheck-clone-prune.timer`                                                                                           |
| `STAGING_CLONE=on` and `STAGING_CLONE_TIMER=on` | `prizecheck-clone-prune.timer`, `prizecheck-clone-import.timer`                                                          |
| `PRIZECHECK_RIFTBOUND=on`, with any row above   | That row's timers, `prizecheck-backup.timer` and `prizecheck-riftbound-refresh.timer` (not with `RIFTBOUND_REFRESH=off`) |

`STAGING_CLONE_TIMER=on` needs `STAGING_CLONE=on` and `STAGING_CLONE_AT`. After changing any of them, run `setup`; `check-config` reports an installed timer that is stale, or one that is enabled although the settings do not select it. On a host without systemd (Unraid User Scripts), `setup` prints only the entries the settings select; the clone entries say "at the time in your private runbook".

The pull settings `STAGING_PULL_DEST` (`user@host`), `STAGING_PULL_KEY` and `STAGING_PULL_KNOWN_HOSTS` (absolute paths to a root-only key and its known_hosts file) are required with `STAGING_CLONE=on` and refused on production; the values live in the env file and your private runbook. The pull account on production can read the export directory and nothing else.

All the clone commands are dev-only and are refused unless `STAGING_CLONE=on` (this includes `clone-status` and `psql`):

| Command               | What it does                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `clone-import`        | Pulls the latest sanitized export and switches dev to it. Does nothing when the export is not newer than the active clone, or while paused.                                                                                                                                                                                                                                                            |
| `clone-now`           | The same, run by hand, whatever the timer does. Refused while paused.                                                                                                                                                                                                                                                                                                                                  |
| `clone-rollback <id>` | Switches back to the previous dataset (`base` or a clone id; `clone-status` names it). It never starts the recorded pair first, clears every session and verification row in the dataset it returns to, and runs the smoke checks before the marker goes.                                                                                                                                              |
| `clone-pause <days>`  | Stops the timer's imports for the given number of days, from 1 to 14 (required). `clone-resume` lifts it.                                                                                                                                                                                                                                                                                              |
| `clone-status`        | Prints the active dataset, the previous one, the snapshot time and its age, whether imports are paused and the last outcome.                                                                                                                                                                                                                                                                           |
| `psql`                | Opens `psql` on the active dataset's database and takes no arguments. It is refused under the closed marker.                                                                                                                                                                                                                                                                                           |
| `clone-prune`         | Removes the previous run's leftover artifact and output file, and the dumps and store archives older than fourteen days. It drops no database or store: a clone's database and store go only when a build starts (anything the pointer does not name), when a build or switch fails (the candidate) and when a switch retires the dataset that fell out of the previous slot. The timer runs it daily. |

A switch builds the new database and store beside the active ones, checks them, then stops the application, moves the pointer and starts the new pair, all inside a five-minute window (the window covers only the switch, not the build before it). Any failure drops the candidate and starts the old pair again, except a failure after the pointer has been moved: that keeps the candidate and the closed marker, and `clone-recover` serves the candidate; a kill leaves the closed marker, and `clone-recover` clears it. The deploy waits up to seven minutes for a switch to finish (two minutes when the clone is off), and the dev deploy job's timeout allows for it. Recovery after a failed switch can run longer than that, so a deploy that arrives meanwhile may fail with "Another deployment holds …"; it fails safe, and running it again after the recovery works.

A clone older than 36 hours shows a WARNING in `clone-status`, `status`, `readiness` and the deploy log. Nothing is dumped for a clone: `backup` and the pre-deploy dump are skipped while a clone is active, since `clone-now` and `clone-rollback` recreate its data. Base keeps both. Riftbound's database is in no clone, so its dumps run whichever dataset is active.

Reinstall the twelve unit files with the other host files whenever a commit changes one (see "Updating the host files"); the digest covers all twelve.

## Datasets, the closed marker and `clone-recover`

The host script runs every Compose call against one **dataset**: a database and a public store directory that go together. `base` is `prizecheck` and `public`. A clone dataset `cYYYYMMDDtHHMMSS` is `prizecheck_<id>` and `public_<id>`. The script derives `PRIZECHECK_DB` and `PRIZECHECK_PUBLIC_DIR` from the pointer file `state/dataset` and exports them for every call, so the env file may not set either (the script refuses it). Production ignores the pointer and always runs `base`.

`state/dataset` is one line, `<active> <previous> <snapshot>`: two dataset ids (the previous one is `-` when there is none) and a real UTC time such as `2026-01-01T00:00:00Z` (or `-`; `2026-02-30T00:00:00Z` is refused). A missing file means `base - -`. Every field is checked before it reaches a path or a query, and anything else (an extra space or field, a missing newline, an unknown id) is refused by every command that reads the pointer. `check-config`, the pre-deploy `readiness` report and `clone-recover` without a marker never read it. `clone-now`, `clone-import` and `clone-rollback` write it; edit it by hand only if you know why.

`state/clone-closed` is the closed marker. A dataset switch writes it before it stops the first container and remove it only when the recorded pair serves again, so a switch that dies halfway leaves dev stopped, never serving a half-switched pair. While the marker exists, no command starts anything on the dataset:

- `tool`, `signup-apply`, `init-store`, `catalog-refresh` and `compose` are refused, and so is the deployed-app probe in `readiness` (which reports it as a warning).
- `compose` is exempt only when its **first argument** is literally `ps`, `logs`, `config`, `images`, `top` or `version`. Nothing else in the line is read: `compose --profile tools ps`, `compose --profile tools run ...`, `compose -f x.yml up` and `compose exec ...` are admitted like the rest, so the marker refuses them.
- **Raw `docker` commands bypass all of this.** The script cannot see them; use `compose` through it.

Run `clone-recover` on the dev host to clear a marker:

```bash
bash $P clone-recover
```

It takes `deploy.lock`, then `state/dataset.lock` exclusively (waiting 60 seconds). With no marker it does nothing and checks nothing else, whatever `state/dataset` holds (even a malformed pointer) and whether or not the data directories are all there. With one, it reads the pointer, checks the cloned-dataset guard below, stops this Compose project's `web`, `auth` and `api` containers and any one-off container (not the database), confirms with `docker inspect` that none is running, then starts the recorded dataset with the release in `state/current` and runs the same smoke checks as a deploy. It removes the marker only when they pass. If anything fails after it has tried to start the release, it stops and confirms the application again before it exits, so a failed recovery never leaves web running; the marker stays either way. A container that no longer exists counts as stopped; a failed listing, stop or check, or a release that does not come up, keeps the marker and exits non-zero.

A `deploy` or `rollback` with the marker present does not start the recorded pair first. It stops and confirms everything the same way, runs as usual on the recorded dataset, and removes the marker once its own release has passed its checks and is recorded. If it fails, at any point (a release that does not start or pass its checks, a state file that cannot be written), the application is stopped and confirmed stopped again on the way out and the marker stays: the old release is not restarted, because the marker says that pair is not safe to serve. A broken release can therefore always be replaced.

**Admission.** Each admitted command takes `state/dataset.lock` shared (waiting up to 2 minutes), checks the marker, reads the pointer, applies the guard to that dataset and holds the lock until it ends; `catalog-refresh` repeats the checks before each container it starts. `deploy`, `rollback`, `backup`, `init-store` and `signup-apply` take `deploy.lock` first and the dataset lock second; switches and recover take the dataset lock exclusively. A command that was waiting for the lock while a switch ran is checked against what the switch left, not against what it read before waiting.

**The cloned-dataset guard.** Unless the dataset is `base`, a command is refused when `MAIL_MODE` is anything but `file` (unset counts as `file`, the Compose default), when any `MAIL_RELAY_*` key is present in the env file, even empty, or when `SIGNUP_MODE` is not `owner-only`. This keeps a copy of real data from mailing anyone.

Each command runs on one configuration. The script copies the env file once, when it starts, and it and Compose read only that copy, so editing the file while a command runs changes nothing that command does. Every Docker process runs with the environment it was started in cleared of every name the compose files use, every key in the env file and every `COMPOSE_*`, `MAIL_*` and `PRIZECHECK_*` name, and then gets the four names the script sets. The project is the script's `--project-name`, taken from `PRIZECHECK_PROJECT` in the env file (`prizecheck-dev` when absent), and the same name filters the containers `clone-recover` and a marked deploy stop. A value exported in the shell therefore changes neither the guard nor what runs. Raw `docker` and `docker compose` commands are not covered.

`PRIZECHECK_PROJECT`, `PRIZECHECK_DATA_DIR`, `MAIL_MODE`, `PRIZECHECK_WEB_BIND` and `PRIZECHECK_WEB_PORT` take plain values only (letters, digits and `. _ / : -`), so the script and Compose cannot read them differently. A trailing ` # comment` after a value is read the way Compose reads it. In a value that is not single-quoted, Compose reads `$NAME` (a name starts with a letter or underscore) and `${...}` as variable references, so the script refuses them; write `$$` for a literal dollar. To be safe the script also refuses a `$` followed by any non-ASCII or control character, even where Compose would keep it literal; write `$$` there. A `$` followed by a digit, an ASCII punctuation mark or a space, or at the end of the value, is literal and allowed, and so is anything in a comment. Any `COMPOSE_*` key is refused too: the script sets those itself. Before it runs anything, the script checks the model Compose renders: it must name the dataset's database, mount only the dataset's directories under `PRIZECHECK_DATA_DIR`, publish the web port on `PRIZECHECK_WEB_BIND` only and, on a clone, send mail to a file only.

**Passing arguments to Compose.** On the `base` dataset `compose` is passed through as before: it is admitted on its first argument and nothing else is parsed. While a clone is the active dataset, `compose` is refused after admission, because a forwarded option or argument could change which files, env file, project or containers a command uses. The first words `ps`, `logs`, `config`, `images`, `top` and `version` still pass unparsed, since they start no container. The workflows that start or change containers are named commands, each with a fixed argument list the script builds itself, usable on `base` and on a clone, admitted and guarded like `tool`:

- `scanner-index-run` runs the scanner's index job once in the current release.
- `db-restore <dump>` checks that the dump can be read to its end, stops the app, recreates the active dataset's database empty and restores a dump from `backups/` into it (the steps under [Restoring the database](#restoring-the-database)).
- `stack-down` stops and removes the stack's containers and networks; the data stays.

Raw `docker` and `docker compose` commands are still not covered.

From the first stop of a recover, or of a deploy or rollback that began under the marker, until the marker is confirmed gone, any way of ending the run (a failure, a signal, a marker that cannot be removed or a release state file that cannot be written) stops and confirms the application again, and the marker stays. A run in that window cannot end successfully. A kill that cannot be caught leaves the marker, which keeps every other command refused until `clone-recover` runs.

`backup` and the dump a deploy takes before migrating still dump `prizecheck` and archive `public`, whatever the pointer says.

## Rolling back

Don't cancel a workflow run while its **Deploy on dev host** step is running. The host script keeps going after the connection drops (its output continues in `state/deploy.log`), but the job then reports nothing about the outcome. Check `status` and `deploy.log` on the dev host instead.

- **From GitHub:** Actions → **Deploy dev** → Run workflow → branch `dev`, operation `rollback`.
- **On the dev host:**

  ```bash
  bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh rollback
  ```

Rollback starts the previous successful release's images (kept locally), runs the same health and smoke checks, and swaps `current` and `previous`. It does **not** reverse migrations. A failed deploy already rolls back automatically.

To deploy a specific older commit by hand, use the persistent GHCR login from step 5 and the host-file digest of that commit's files:

```bash
bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh deploy FULL_40_CHAR_COMMIT "$(bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh bundle-digest)"
```

### Restoring the database

These steps restore the `base` dataset only, and no dump exists for a clone. Run `clone-status` first: if it names a clone, use `clone-rollback base` (or `clone-now`) instead, and read [Datasets, the closed marker and `clone-recover`](#datasets-the-closed-marker-and-clone-recover) first.

Use this when an old release can't run against the new schema, or after data damage. It replaces the dev database with a dump, and anything written after the dump is lost. Run these on the dev host with `P=/srv/prizecheck-dev/bin/prizecheck-deploy.sh`:

1. Restore the dump taken before the deploy you're undoing (`backups/<time>-pre-<commit>.dump`). The command stops the app, recreates the empty database and restores the dump into it. Before it stops the app, it refuses a dump that is cut short or that `pg_restore` can't read. The dump must be a `.dump` file directly inside `backups/`:

   ```bash
   bash $P db-restore /srv/prizecheck-dev/backups/FILE.dump
   ```

2. Start the release that matches that schema: `rollback` if it's the previous release, otherwise the manual `deploy` command above.

If publications changed after the dump, also restore the matching `public` archive, or follow the [public projection recovery](public-projections.md).

## Backing up persistent data

With Riftbound on, `backup` and each deploy that migrates it also dump its database into `backups/riftbound/`. The [Riftbound guide](operations/riftbound-dev-enablement.md) covers those dumps.

- **Automatic:** before applying migrations to an existing install, each deploy writes `backups/<time>-pre-<commit>.dump` (`pg_dump -Fc`) and keeps the newest ten pre-deploy dumps. Pre-deploy and manual dumps are pruned separately (ten of each), so daily manual backups never push out the pre-migration dump a restore needs.
- **On demand:** this dumps PostgreSQL and archives the public projection store into `backups/` (card art in `art/` is regenerable and left out):

  ```bash
  bash /srv/prizecheck-dev/bin/prizecheck-deploy.sh backup
  ```

- **Nightly:** `setup` enables `prizecheck-backup.timer`; inspect failures with `systemctl status prizecheck-backup.service` and `journalctl -u prizecheck-backup.service`. Before the first deploy it exits successfully; a deployed host without a running database fails clearly.
- **Off the server:** copy `backups/` and `prizecheck.env` to separate storage. Without the env file's secrets, existing sessions and the database password are lost. The backups contain private collection data; keep them out of any shared or public location.

Don't run `backup` while a deploy is migrating; the deploy lock prevents this when both use the script. For the application's own logical backup and restore drill, which also enforces the public/private storage separation, see [local recovery](operations/local-recovery.md).

## Adding production later

Production runs on Oracle Cloud and is described in [Production deployment on Oracle Cloud](deployment-oracle.md). It reuses these images, `compose.deploy.yml` plus `compose.prod.yml`, and the same deploy script with `PRIZECHECK_ENVIRONMENT=prod` in its env file. A push to `main` deploys that commit's images: the ones a dev deploy built, or, if no dev deploy built that commit, images it builds the same way (`build-images.yml`).

The release gate and launch checks in [release](operations/release.md) and [deployment boundaries](deployment-boundaries.md) still apply to production.

## Moving dev to a new host

Use a cold copy of the whole install, not a logical backup alone: this preserves the PostgreSQL cluster, public store, `state/` release pointers, backups, `signup/`, `signup-active/` and `prizecheck.env`. Use the same PostgreSQL major version and a compatible architecture for the physical cluster. If changing architecture, plan a logical restore separately.

1. Set the repository variable `DEV_DEPLOY_ENABLED=false`. Wait for any in-flight deploy to finish. On the old host disable schedules: stop and disable every `prizecheck-*.timer` on systemd; on Unraid disable both User Scripts entries. Stop running service jobs or wait for them to finish. Inspect `docker ps` for this Compose project's one-off tools, scanner-index, backup and catalog-refresh containers; wait for them to finish or stop them explicitly. No process may still write the install or data directories.
2. On the old host, run the following as root. Keep the old host stopped for the rest of the migration and afterwards.

   ```bash
   bash "$PRIZECHECK_HOME/bin/prizecheck-deploy.sh" stack-down
   ```

3. Prepare the new host using steps 1–4, but leave schedules and the app stopped. Copy the **whole** old `PRIZECHECK_HOME` with numeric ownership, permissions and hidden files. If `PRIZECHECK_DATA_DIR` is outside that tree, cold-copy that directory too. From a trusted operator workstation, with a separate administrative SSH key and verified host keys:

   ```bash
   ssh root@OLD_HOST 'tar --numeric-owner -C /OLD/PRIZECHECK_HOME -cpf - .' | ssh root@ryan-dev-vm 'mkdir -p /srv/prizecheck-dev && tar --numeric-owner -C /srv/prizecheck-dev -xpf -'
   ```

   Replace `/OLD/PRIZECHECK_HOME` with the old absolute directory. Check both pipeline exits (use `set -o pipefail`) and compare the source and destination trees before proceeding. Do not start from a partial copy.

4. On the new host edit the copied `prizecheck.env`: set `PRIZECHECK_DATA_DIR=/srv/prizecheck-dev/data`, `PUBLIC_ORIGIN=https://ryan-dev-vm.tail791645.ts.net` and `PRIZECHECK_WEB_PORT=18088`. Preserve all secrets and persistent state. Remove stale `*.bak` files from the copied install after inspecting them; they can contain old secrets or obsolete paths. Do not remove PostgreSQL files, runner locks or release state.
5. From the checkout matching `state/current`, reinstall all fifteen digest-protected host files as in step 9. Run `setup`, `check-config` and `readiness`. `setup` enables the timers, so immediately stop them all until verification is complete; stop any catch-up service they started and wait for it to exit. Install the new forced-command deploy key and verify the new host key (step 7).
6. Start the recorded current release using the script, preserving its release and signup state:

   ```bash
   P=/srv/prizecheck-dev/bin/prizecheck-deploy.sh
   CURRENT=$(cat /srv/prizecheck-dev/state/current)
   bash "$P" deploy "$CURRENT" "$(bash "$P" bundle-digest)"
   ```

   Authenticate GHCR first as in step 5 if a manual pull needs it. Verify status, loopback health, HTTPS, owner sign-in, collections, publications, catalog and prices using steps 10–13. Check that no old-host jobs or containers restarted.

7. Update GitHub's `DEV_SSH_HOST`, `DEV_SSH_KNOWN_HOSTS`, `DEV_SSH_PRIVATE_KEY` and `DEV_PUBLIC_URL` for the new host. Re-enable the new host's timers and `DEV_DEPLOY_ENABLED` only after verification. Then retire the old host's deploy key and its Serve route. Keep its stopped data as a recovery copy until satisfied; do not restart the old app or schedules.
