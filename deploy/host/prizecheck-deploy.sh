#!/bin/bash
# PrizeCheck deployment driver: one script for the Unraid dev host (docs/deployment-unraid.md) and the Oracle production
# host (docs/deployment-oracle.md). Installed at $PRIZECHECK_HOME/bin/prizecheck-deploy.sh (from deploy/host/) next to
# $PRIZECHECK_HOME/compose.deploy.yml and $PRIZECHECK_HOME/prizecheck.env; production also installs compose.prod.yml.
# PRIZECHECK_ENVIRONMENT in the env file selects dev (the default) or prod.
#
# CI reaches this script only through a forced SSH command (`--ssh-gate`), which allows exactly:
#   deploy <40-hex commit> <64-hex bundle digest>   (stdin: one line "<user> <token>" for a read-only GHCR login)
#   rollback                                        (back to the previous successful release)
#   status
# The operator runs the other subcommands directly on the host (see `help`).
set -Eeuo pipefail
# Auto-export off before anything else runs: `bash -a`, SHELLOPTS=allexport or a caller's `set -a` would otherwise put every variable
# this script assigns, the export password's included, into the environment of each child.
set +a
umask 077

SCRIPT_PATH="$(readlink -f "${BASH_SOURCE[0]}")"
PRIZECHECK_HOME="$(dirname "$(dirname "$SCRIPT_PATH")")"
# The host's systemd units travel with this script in bin/, are part of the bundle digest (in this order), and are installed
# by `setup`: the daily catalog refresh (ADR 0018), the nightly backup, the three staging-clone jobs (the export on production,
# the import and the prune on dev) and Riftbound's daily card load. The directories and the old backup cron file can be overridden so tests need no systemd;
# production uses the defaults.
UNIT_SOURCE_DIR="$(dirname "$SCRIPT_PATH")"
REFRESH_SERVICE=prizecheck-catalog-refresh.service
REFRESH_TIMER=prizecheck-catalog-refresh.timer
BACKUP_SERVICE=prizecheck-backup.service
BACKUP_TIMER=prizecheck-backup.timer
CLONE_EXPORT_SERVICE=prizecheck-clone-export.service
CLONE_EXPORT_TIMER=prizecheck-clone-export.timer
CLONE_IMPORT_SERVICE=prizecheck-clone-import.service
CLONE_IMPORT_TIMER=prizecheck-clone-import.timer
CLONE_PRUNE_SERVICE=prizecheck-clone-prune.service
CLONE_PRUNE_TIMER=prizecheck-clone-prune.timer
RIFTBOUND_REFRESH_SERVICE=prizecheck-riftbound-refresh.service
RIFTBOUND_REFRESH_TIMER=prizecheck-riftbound-refresh.timer
# This order is the digest order (bundle_digest, both deploy workflows and both guides).
HOST_UNITS=("$REFRESH_SERVICE" "$REFRESH_TIMER" "$BACKUP_SERVICE" "$BACKUP_TIMER" "$CLONE_EXPORT_SERVICE" "$CLONE_EXPORT_TIMER"
  "$CLONE_IMPORT_SERVICE" "$CLONE_IMPORT_TIMER" "$CLONE_PRUNE_SERVICE" "$CLONE_PRUNE_TIMER"
  "$RIFTBOUND_REFRESH_SERVICE" "$RIFTBOUND_REFRESH_TIMER")
HOST_TIMERS=("$REFRESH_TIMER" "$BACKUP_TIMER" "$CLONE_EXPORT_TIMER" "$CLONE_IMPORT_TIMER" "$CLONE_PRUNE_TIMER"
  "$RIFTBOUND_REFRESH_TIMER")
SYSTEMD_RUN_DIR="${PRIZECHECK_SYSTEMD_RUN_DIR:-/run/systemd/system}"
SYSTEMD_UNIT_DIR="${PRIZECHECK_SYSTEMD_UNIT_DIR:-/etc/systemd/system}"
# The nightly backup used to be a cron entry made by hand (docs/deployment-oracle.md); `setup` removes it once the timer is on.
CRON_BACKUP_FILE="${PRIZECHECK_CRON_BACKUP_FILE:-/etc/cron.d/prizecheck-backup}"
CADDYFILE="${PRIZECHECK_CADDYFILE:-/etc/caddy/Caddyfile}"
COMPOSE_FILE="$PRIZECHECK_HOME/compose.deploy.yml"
ENV_FILE="$PRIZECHECK_HOME/prizecheck.env"
STATE_DIR="$PRIZECHECK_HOME/state"
BACKUP_DIR="$PRIZECHECK_HOME/backups"
# Persistent registry login for manual operator pulls; CI uses a throwaway one per deploy.
PERSISTENT_DOCKER_CONFIG="$PRIZECHECK_HOME/docker-config"
APP_SERVICES=(api auth web)
# One configuration per run: snapshot_env_file copies the env file once, and everything below (this script's own checks and
# every Docker process) reads only that copy. SNAP_SCRUB names the caller's variables that must not reach a Docker process.
SNAP_DIR=""
SNAP_ENV_FILE=""
SNAP_PROJECT=prizecheck-dev
SNAP_SCRUB=()
DATA_DIR=""
# The staging-clone settings (design: docs/planning/dev-staging-clone/design.md), read once by snapshot_settings. A flag is on or off
# (absent is off); the times are UTC HH:MM and live in the env file, never in the repository.
STAGING_EXPORT=off
STAGING_EXPORT_TIMER=off
STAGING_CLONE=off
STAGING_CLONE_TIMER=off
STAGING_EXPORT_DIR=""
STAGING_EXPORT_AT=""
STAGING_CLONE_AT=""
STAGING_PULL_DEST=""
STAGING_PULL_KEY=""
STAGING_PULL_KNOWN_HOSTS=""
STAGING_PROBLEM=""
# PRIZECHECK_RIFTBOUND, read by read_environment: on or off (absent is off).
RIFTBOUND=off
RIFTBOUND_PROBLEM=""
# RIFTBOUND_REFRESH, read with it: off pauses the daily card load (absent is on). It counts only while Riftbound is on.
RIFTBOUND_REFRESH=on
# Where Riftbound's containers find $DATA_DIR/riftbound-public, its Published Decks and public card file.
RIFTBOUND_PUBLIC_TARGET=/var/lib/prizecheck/riftbound-public
WEB_BIND=127.0.0.1
WEB_PORT=8088
REGISTRY=ghcr.io/ry-cen
# Images a deploy pulls: the services above, plus the scanner index job, which is only run by hand (`compose run`) but must
# be pulled while the deploy holds its registry login.
PULL_SERVICES=(api auth web scanner-index)
# The operator's signup readiness proof (docs/signup-readiness.md) is edited in signup/. Only a copy this script has
# validated for the release being started goes to signup-active/<commit>.json, the one directory the auth container mounts: a gateway
# that restarts on its own (crash, reboot) must never read a proof edited after the last deploy or signup-apply.
SIGNUP_DIR="$PRIZECHECK_HOME/signup"
SIGNUP_FILE="$SIGNUP_DIR/readiness.json"
SNAPSHOT_DIR="$PRIZECHECK_HOME/signup-active"
SIGNUP_STAGE=""
# SIGNUP_MODE from the env file (set by check_signup_config); the mode a release actually gets is EFFECTIVE_SIGNUP_MODE.
SIGNUP_CONFIG=owner-only
EFFECTIVE_SIGNUP_MODE=owner-only
SIGNUP_RESOLVED_FOR=""
# Set by resolve_signup_mode when the release SIGNUP_CARRIED_TO is public only because the proof naming SIGNUP_CARRIED_FROM
# was carried forward; commit_signup_carry then moves the operator's file to the new commit once the release is recorded.
SIGNUP_CARRIED_FROM=""
SIGNUP_CARRIED_TO=""
API_UID=10001
AUTH_UID=1000
KEEP_BACKUPS=10
TEMP_DOCKER_CONFIG=""

# Log lines also go to $STATE_DIR/deploy.log, so a deploy whose SSH session dropped can still be followed. In gate
# mode all output is already teed there (ssh_gate), so log() doesn't write the file twice.
LOG_TO_FILE=1
log() {
  local line
  line="$(date -u +%Y-%m-%dT%H:%M:%SZ) $*"
  printf '%s\n' "$line" 2>/dev/null || true
  if [[ "$LOG_TO_FILE" == 1 && -d "$STATE_DIR" ]]; then
    printf '%s\n' "$line" >> "$STATE_DIR/deploy.log" 2>/dev/null || true
  fi
}
die() { log "ERROR: $*" >&2; exit 1; }

cleanup() {
  local rc=$?
  # A second signal must not cut the cleanup short: the stops of a marked run below can take a while, and import_cleanup must
  # still run after them.
  if [[ "${IMPORT_ARMED:-0}" == 1 ]]; then trap '' TERM INT HUP; fi
  # A marked run (a recover, or a deploy or rollback that began under the closed marker) is armed from its first stop until
  # clear_marker has confirmed the marker gone, and only clear_marker disarms it. Whatever ends the run while it is armed (a
  # die, an errexit, a signal, even `exit 0`) stops and confirms the application again and keeps the marker; such a run
  # cannot end successfully.
  if [[ "${MARKED_RUN:-0}" == 1 ]]; then
    [[ "$rc" != 0 ]] || rc=1
    log "The run ended under the closed marker without clearing it: stopping the application again; the marker stays"
    # Recovery gets its own budget: the switch's deadline would make every call below die at once.
    unset SWITCH_DEADLINE
    stop_settled || log "WARNING: could not confirm that every container has stopped; stop them by hand before anything else"
  fi
  # A clone build is armed from just before its first state change and never disarmed: whatever ends it (a die, an errexit, a
  # signal, even `exit 0`) stops its containers, closes the import role, removes its partial file and, when it failed, drops a
  # candidate that never became the active dataset. Every step is idempotent; a failure is logged and makes the status 1.
  if [[ "${IMPORT_ARMED:-0}" == 1 ]]; then
    import_cleanup "$rc" || rc=1
  fi
  # A clone-export run is armed from just before its first state change and never disarmed: whatever ends it (a die, an errexit,
  # a signal, even `exit 0`) removes the partial file, closes the export role, stops the export container and empties the scratch
  # directory, the close within one budget (EXPORT_CLOSE_BUDGET_SECONDS). Every step is idempotent, and a failure is logged and
  # makes the exit status 1.
  if [[ "${EXPORT_ARMED:-0}" == 1 ]]; then
    export_close cleanup || rc=1
  fi
  if [[ -n "$SIGNUP_STAGE" && -d "$SIGNUP_STAGE" ]]; then
    rm -rf -- "$SIGNUP_STAGE"
  fi
  if [[ -n "$TEMP_DOCKER_CONFIG" && -d "$TEMP_DOCKER_CONFIG" ]]; then
    rm -rf -- "$TEMP_DOCKER_CONFIG"
  fi
  if [[ -n "$SNAP_DIR" && -d "$SNAP_DIR" ]]; then
    rm -rf -- "$SNAP_DIR"
  fi
  exit "$rc"
}
trap cleanup EXIT

# Names this script owns. A value the caller exported never reaches a Docker process: compose_raw sets these four itself, from
# the plain (unexported) variables below. Docker processes are the only readers.
# PRIZECHECK_EXPORT_PASSWORD is the fifth: only clone-export sets it, inside the one subshell that runs the export container;
# PRIZECHECK_IMPORT_PASSWORD likewise, for the one subshell that runs a clone-import container.
unset PRIZECHECK_DB PRIZECHECK_PUBLIC_DIR PRIZECHECK_IMAGE_TAG PRIZECHECK_SIGNUP_MODE PRIZECHECK_EXPORT_PASSWORD EXPORT_RUN_SECRET \
  PRIZECHECK_IMPORT_PASSWORD IMPORT_RUN_SECRET SWITCH_DEADLINE
IMPORT_ARMED=0
IMPORT_CANDIDATE=""
IMPORT_PARTIAL=""
IMPORT_OUT="$STATE_DIR/clone-import.out"
KILLED_CLIENT=0
EXPORT_ARMED=0
EXPORT_EXPIRES=""
EXPORT_PARTIAL=""
EXPORT_SCRATCH=""
PRIZECHECK_DB=prizecheck
PRIZECHECK_PUBLIC_DIR=public
PRIZECHECK_IMAGE_TAG=""
DATASET_BOUND=""

# --- Configuration ----------------------------------------------------------------------------------------------------

# Copies the env file once per run, into a private directory that cleanup removes. Everything after this reads only the copy:
# the script's own checks, and every Docker process (compose_raw passes it as --env-file), so an edit made while the run is
# going changes nothing it does. Called by main before any command; a second call does nothing.
snapshot_env_file() {
  [[ -z "$SNAP_DIR" ]] || return 0
  if [[ ! -f "$ENV_FILE" ]]; then
    SNAP_ENV_FILE=""
    return 0
  fi
  SNAP_DIR="$(mktemp -d "${TMPDIR:-/tmp}/prizecheck-config.XXXXXX")" || die "Could not read $ENV_FILE"
  SNAP_ENV_FILE="$SNAP_DIR/env"
  cat -- "$ENV_FILE" > "$SNAP_ENV_FILE" 2>/dev/null || die "Could not read $ENV_FILE"
}

# Reads one KEY=value from the env snapshot without sourcing it (values are never printed).
env_value() {
  local line
  [[ -n "$SNAP_ENV_FILE" ]] || return 0
  line="$(grep -E "^$1=" "$SNAP_ENV_FILE" | tail -n 1 || true)"
  line="${line#*=}"
  # Compose skips spaces after the `=` before it looks for a quote.
  line="${line#"${line%%[![:space:]]*}"}"
  # Quotes come off only as a matched pair, the way Compose reads them (and a trailing ` # comment` after the pair).
  # check_env_file_syntax has already refused backslashes inside quotes.
  local double='^"([^"\\]*)"([[:space:]]+#.*)?[[:space:]]*$' single="^'([^'\\]*)'([[:space:]]+#.*)?[[:space:]]*\$"
  if [[ "$line" =~ $double ]]; then
    line="${BASH_REMATCH[1]}"
  elif [[ "$line" =~ $single ]]; then
    line="${BASH_REMATCH[1]}"
  elif [[ "$line" != \"* && "$line" != \'* ]]; then
    # Unquoted: Compose cuts the value at the first " #" and trims trailing whitespace.
    line="${line%% #*}"
    line="${line%"${line##*[![:space:]]}"}"
  fi
  printf '%s' "$line"
}

# Sets COMPOSE; returns 1 when no Compose is installed.
find_compose() {
  if docker compose version >/dev/null 2>&1; then
    COMPOSE=(docker compose)
  elif command -v docker-compose >/dev/null 2>&1; then
    COMPOSE=(docker-compose)
  else
    return 1
  fi
}

compose_cmd() {
  find_compose || die "Docker Compose v2 not found; install it ($GUIDE)"
}

# Compose reads the env file with its own parser, which also accepts `export KEY=`, indented keys and `KEY: value`;
# env_value reads only `KEY=`. A line in any other form could be honoured by Compose and ignored by every check here, so
# it is refused. So is a quoted value that does not close on its own line: Compose lets it run on, swallowing the lines
# after it, while every check here reads them as settings. Compose also lets a backslash escape the closing quote, and
# skips spaces after the `=`; a backslash inside quotes and a space before the value are refused too. Names the line
# number, never its content.
check_env_file_syntax() {
  local line value number=0 key_pattern='^[A-Za-z_][A-Za-z0-9_]*='
  local double='^"[^"\\]*"([[:space:]]+#.*)?[[:space:]]*$' single="^'[^'\\]*'([[:space:]]+#.*)?[[:space:]]*\$"
  while IFS= read -r line || [[ -n "$line" ]]; do
    number=$((number + 1))
    [[ "$line" =~ ^[[:space:]]*$ || "$line" =~ ^[[:space:]]*# || "$line" =~ $key_pattern ]] \
      || die "$ENV_FILE line $number must be KEY=value, a comment or blank (no export, indentation or KEY: value)"
    if [[ "$line" =~ $key_pattern ]]; then
      value="${line#*=}"
      [[ ! "$value" =~ ^[[:space:]] ]] || die "$ENV_FILE line $number has a space between = and the value"
      if [[ "$value" == \"* && ! "$value" =~ $double ]] || [[ "$value" == \'* && ! "$value" =~ $single ]]; then
        if [[ "$value" == *\\* ]]; then
          die "$ENV_FILE line $number has a backslash inside a quoted value (escaped quotes are not supported)"
        fi
        die "$ENV_FILE line $number has a quoted value that does not close on the same line"
      fi
    fi
  done < "$SNAP_ENV_FILE"
}

# Flattens the JSON that `compose config --format json` prints into one `path<TAB>value` line per scalar, with the path's
# parts joined by "/" (arrays by index), so the checks below read the model's structure instead of grepping its text. A string
# is kept as written, escapes and all: a value with a backslash in it matches nothing and fails closed.
flatten_model() {
  awk '
    function read_string(   out, ch) {
      i++; out = ""
      while (i <= n) {
        ch = substr(text, i, 1)
        if (ch == "\\") { out = out substr(text, i, 2); i += 2; continue }
        if (ch == "\"") { i++; return out }
        out = out ch; i++
      }
      return out
    }
    function emit(v,   p, k) {
      p = ""
      for (k = 1; k <= d; k++) p = p (k > 1 ? "/" : "") key[k]
      print p "\t" v
    }
    BEGIN { RS = "\001" }
    {
      text = $0; n = length(text); i = 1; d = 0
      while (i <= n) {
        c = substr(text, i, 1)
        if (c == " " || c == "\t" || c == "\r" || c == "\n") { i++; continue }
        if (c == "{") { d++; kind[d] = "o"; state[d] = "k"; key[d] = ""; i++; continue }
        if (c == "[") { d++; kind[d] = "a"; key[d] = 0; i++; continue }
        if (c == "}" || c == "]") { d--; i++; continue }
        if (c == ",") { if (kind[d] == "o") state[d] = "k"; else key[d]++; i++; continue }
        if (c == ":") { state[d] = "v"; i++; continue }
        if (c == "\"") {
          str = read_string()
          if (kind[d] == "o" && state[d] == "k") { key[d] = str; continue }
          emit(str); continue
        }
        j = i
        while (j <= n && index(",}] \t\r\n", substr(text, j, 1)) == 0) j++
        emit(substr(text, i, j - i)); i = j
      }
    }'
}

# model_get PATH prints the value at PATH of the flattened model in $MODEL_FLAT; model_paths REGEX prints the paths matching it.
model_get() { awk -F '\t' -v want="$1" '$1 == want { print substr($0, length(want) + 2); exit }' <<<"$MODEL_FLAT"; }
model_has() { awk -F '\t' -v want="$1" '$1 == want { found = 1 } END { exit !found }' <<<"$MODEL_FLAT"; }
model_paths() { awk -F '\t' -v re="$1" '$1 ~ re { print $1 }' <<<"$MODEL_FLAT"; }

# Defence in depth for both environments: whatever the env file says, the model Compose renders for the bound dataset must
# publish exactly the web port on $WEB_BIND (always 127.0.0.1 in production; every published port needs a host_ip, because
# Compose binds one without it on all interfaces), name that dataset's database, mount only the dataset's directories at the
# container paths they belong at, and, on a clone, send no mail. The model is read structurally. Returns 1 with
# DATASET_PROBLEM set; never prints a rendered value (DATABASE_URL holds the password). Skipped, with a note, where Compose
# is not installed (the repository's tests, `check-config` off-host).
# A clone's rendered mail settings are not file-only: say which env-file setting the guard names when it is the cause, otherwise
# that Compose rendered something the file does not explain.
clone_mail_problem() {
  if dataset_guard_problem "$DATASET_ID"; then
    DATASET_PROBLEM="Dataset $DATASET_ID holds copied data: Compose renders mail settings that are not file-only; check $ENV_FILE"
  fi
}

rendered_model_problem() {
  local config service path value target source want count published bound db_suffix profiles=(--profile tools)
  if ! find_compose; then
    # A clone holds copied data, so it never starts on an unchecked configuration; a host without Compose can still run check-config.
    if [[ "$DATASET_ID" != base ]]; then
      DATASET_PROBLEM="Docker Compose is needed to check the configuration of dataset $DATASET_ID and was not found"; return 1
    fi
    log "Note: Docker Compose not found; the rendered-model check is skipped"
    return 0
  fi
  [[ "$RIFTBOUND" != on ]] || profiles+=(--profile riftbound)
  if ! config="$(PRIZECHECK_IMAGE_TAG=none compose_raw owner-only -- "${profiles[@]}" config --format json 2>/dev/null)"; then
    DATASET_PROBLEM="Docker Compose cannot render the configuration; check $ENV_FILE"; return 1
  fi
  MODEL_FLAT="$(flatten_model <<<"$config")"
  if [[ "$RIFTBOUND" == on ]]; then riftbound_model_problem || return 1; fi
  for service in api auth web db tools scanner-index; do
    if [[ -z "$(model_paths "^services/$service/")" ]]; then
      DATASET_PROBLEM="Compose rendered no $service service; check $ENV_FILE"; return 1
    fi
  done
  # The web port: every rendered port has a host_ip, and each is the checked bind address.
  published=0; bound=0
  for path in $(model_paths '^services/[^/]+/ports/[0-9]+/target$'); do
    published=$((published + 1))
    value="$(model_get "${path%/target}/host_ip")"
    [[ "$value" == "$WEB_BIND" ]] || { DATASET_PROBLEM="The web port must be published on $WEB_BIND only (PRIZECHECK_WEB_BIND)"; return 1; }
    bound=$((bound + 1))
  done
  [[ "$published" -ge 1 && "$published" -eq "$bound" ]] \
    || { DATASET_PROBLEM="The web port must be published on $WEB_BIND only (PRIZECHECK_WEB_BIND)"; return 1; }
  # The database: every DATABASE_URL names this dataset's, and the services that connect have one.
  db_suffix="@db:5432/$PRIZECHECK_DB"
  for service in api auth tools scanner-index; do
    model_has "services/$service/environment/DATABASE_URL" \
      || { DATASET_PROBLEM="Compose renders a database other than dataset $DATASET_ID's; check $ENV_FILE"; return 1; }
  done
  for path in $(model_paths '^services/[^/]+/environment/DATABASE_URL$'); do
    value="$(model_get "$path")"
    [[ "$value" == *"$db_suffix" ]] \
      || { DATASET_PROBLEM="Compose renders a database other than dataset $DATASET_ID's; check $ENV_FILE"; return 1; }
  done
  # The mounts: each bind source is the one directory its container path belongs to.
  for path in $(model_paths '^services/[^/]+/volumes/[0-9]+/source$'); do
    source="$(model_get "$path")"
    target="$(model_get "${path%/source}/target")"
    case "$target" in
      /var/lib/prizecheck/public) want="$DATA_DIR/$PRIZECHECK_PUBLIC_DIR" ;;
      /var/lib/prizecheck/art) want="$DATA_DIR/art" ;;
      /var/lib/prizecheck/mail) want="$DATA_DIR/mail" ;;
      /var/lib/postgresql/data) want="$DATA_DIR/postgres" ;;
      /run/prizecheck/signup) want="$PRIZECHECK_HOME/signup-active" ;;
      "$RIFTBOUND_PUBLIC_TARGET")
        # riftbound_model_problem has checked these two services' mounts; no other service may have this one.
        case "$path" in
          services/riftbound-api/*|services/riftbound-tools/*) want="$DATA_DIR/riftbound-public" ;;
          *) want="" ;;
        esac ;;
      *) want="" ;;
    esac
    [[ -n "$want" && "$source" == "$want" ]] \
      || { DATASET_PROBLEM="Compose mounts a host path outside PRIZECHECK_DATA_DIR's dataset directories; check $ENV_FILE"; return 1; }
  done
  # Every required mount is present exactly once, as a bind with exactly this source and target; another type (a tmpfs, a named
  # volume) or a missing mount fails. The tools service mounts what the API does; production adds the signup proof to auth.
  local required=(
    "api|/var/lib/prizecheck/public|$DATA_DIR/$PRIZECHECK_PUBLIC_DIR" "api|/var/lib/prizecheck/art|$DATA_DIR/art"
    "auth|/var/lib/prizecheck/mail|$DATA_DIR/mail" "db|/var/lib/postgresql/data|$DATA_DIR/postgres"
    "tools|/var/lib/prizecheck/art|$DATA_DIR/art" "tools|/var/lib/prizecheck/public|$DATA_DIR/$PRIZECHECK_PUBLIC_DIR")
  [[ "$ENVIRONMENT" != prod ]] || required+=("auth|/run/prizecheck/signup|$PRIZECHECK_HOME/signup-active")
  local entry kind
  for entry in "${required[@]}"; do
    service="${entry%%|*}"; target="${entry#*|}"; source="${target#*|}"; target="${target%%|*}"; count=0
    for path in $(model_paths "^services/$service/volumes/[0-9]+/target\$"); do
      [[ "$(model_get "$path")" == "$target" ]] || continue
      count=$((count + 1))
      kind="$(model_get "${path%/target}/type")"
      [[ "$kind" == bind && "$(model_get "${path%/target}/source")" == "$source" ]] || count=-99
    done
    [[ "$count" == 1 ]] \
      || { DATASET_PROBLEM="Compose does not mount $target of $service as the dataset's directory under PRIZECHECK_DATA_DIR; check $ENV_FILE"; return 1; }
  done
  # A clone holds copied data: its mail goes to a file, never to a relay.
  if [[ "$DATASET_ID" != base ]]; then
    model_has "services/auth/environment/MAIL_MODE" && [[ "$(model_get "services/auth/environment/MAIL_MODE")" == file ]] \
      || { clone_mail_problem; return 1; }
    for path in $(model_paths '^services/[^/]+/environment/MAIL_(RELAY_URL|RELAY_TOKEN|MODE)$'); do
      value="$(model_get "$path")"
      case "$path" in
        */MAIL_MODE) [[ "$value" == file ]] ;;
        *) [[ -z "$value" ]] ;;
      esac || { clone_mail_problem; return 1; }
    done
  fi
}
check_rendered_model() { rendered_model_problem || die "$DATASET_PROBLEM"; }

# Portable between GNU and BSD stat, so the config checks also run in the repository's tests on a Mac.
file_mode() { stat -c '%a' "$1" 2>/dev/null || stat -f '%Lp' "$1"; }
file_owner() { stat -c '%u' "$1" 2>/dev/null || stat -f '%u' "$1"; }

# The settings every check and every Docker process uses, read once from the env snapshot and assigned nowhere else: the
# Compose project (PRIZECHECK_PROJECT, prizecheck-dev when it is absent; never the caller's environment), the data root
# (PRIZECHECK_DATA_DIR without trailing slashes), the web port and bind, the registry and the operator's signup request. It
# checks nothing and never dies: check_contract_keys and check_signup_config judge the values.
snapshot_settings() {
  SNAP_PROJECT="$(trimmed_value PRIZECHECK_PROJECT)"; SNAP_PROJECT="${SNAP_PROJECT:-prizecheck-dev}"
  DATA_DIR="$(env_value PRIZECHECK_DATA_DIR)"
  while [[ "$DATA_DIR" == */ ]]; do DATA_DIR="${DATA_DIR%/}"; done
  WEB_PORT="$(env_value PRIZECHECK_WEB_PORT)"; WEB_PORT="${WEB_PORT:-8088}"
  WEB_BIND="$(env_value PRIZECHECK_WEB_BIND)"; WEB_BIND="${WEB_BIND:-127.0.0.1}"
  REGISTRY="$(env_value PRIZECHECK_REGISTRY)"; REGISTRY="${REGISTRY:-ghcr.io/ry-cen}"
  SIGNUP_CONFIG="$(trimmed_value SIGNUP_MODE)"; SIGNUP_CONFIG="${SIGNUP_CONFIG:-owner-only}"
  STAGING_EXPORT="$(trimmed_value STAGING_EXPORT)"; STAGING_EXPORT="${STAGING_EXPORT:-off}"
  STAGING_EXPORT_TIMER="$(trimmed_value STAGING_EXPORT_TIMER)"; STAGING_EXPORT_TIMER="${STAGING_EXPORT_TIMER:-off}"
  STAGING_CLONE="$(trimmed_value STAGING_CLONE)"; STAGING_CLONE="${STAGING_CLONE:-off}"
  STAGING_CLONE_TIMER="$(trimmed_value STAGING_CLONE_TIMER)"; STAGING_CLONE_TIMER="${STAGING_CLONE_TIMER:-off}"
  STAGING_EXPORT_DIR="$(trimmed_value STAGING_EXPORT_DIR)"
  STAGING_EXPORT_AT="$(trimmed_value STAGING_EXPORT_AT)"
  STAGING_CLONE_AT="$(trimmed_value STAGING_CLONE_AT)"
  STAGING_PULL_DEST="$(trimmed_value STAGING_PULL_DEST)"
  STAGING_PULL_KEY="$(trimmed_value STAGING_PULL_KEY)"
  STAGING_PULL_KNOWN_HOSTS="$(trimmed_value STAGING_PULL_KNOWN_HOSTS)"
}

# Sets ENVIRONMENT (dev unless the env file says prod), the compose files it uses, the settings above and the compose arguments.
read_environment() {
  ENVIRONMENT=dev
  if [[ -n "$SNAP_ENV_FILE" ]]; then
    ENVIRONMENT="$(env_value PRIZECHECK_ENVIRONMENT)"; ENVIRONMENT="${ENVIRONMENT:-dev}"
  fi
  RIFTBOUND=off
  if [[ -n "$SNAP_ENV_FILE" ]] && grep -q '^PRIZECHECK_RIFTBOUND=' "$SNAP_ENV_FILE"; then
    RIFTBOUND="$(env_value PRIZECHECK_RIFTBOUND)"
  fi
  RIFTBOUND_REFRESH=on
  if [[ -n "$SNAP_ENV_FILE" ]] && grep -q '^RIFTBOUND_REFRESH=' "$SNAP_ENV_FILE"; then
    RIFTBOUND_REFRESH="$(env_value RIFTBOUND_REFRESH)"
  fi
  # BUNDLE_FILES are the compose files the digest covers. CI cannot see the switch, so a dev host always has Riftbound's.
  case "$ENVIRONMENT" in
    dev)
      COMPOSE_FILES=("$COMPOSE_FILE")
      BUNDLE_FILES=("$COMPOSE_FILE" "$PRIZECHECK_HOME/compose.riftbound.yml")
      [[ "$RIFTBOUND" != on ]] || COMPOSE_FILES=("${BUNDLE_FILES[@]}")
      GUIDE="docs/deployment-unraid.md" ;;
    prod)
      COMPOSE_FILES=("$COMPOSE_FILE" "$PRIZECHECK_HOME/compose.prod.yml")
      BUNDLE_FILES=("${COMPOSE_FILES[@]}")
      GUIDE="docs/deployment-oracle.md" ;;
    *) die "PRIZECHECK_ENVIRONMENT must be dev or prod" ;;
  esac
  snapshot_settings
  # One configuration for every Docker process. Compose reads the caller's environment ahead of the env file, so each Docker
  # process runs with every name that could reach it removed: every name the compose files interpolate, every key of the env
  # snapshot and every exported COMPOSE_*, MAIL_* or PRIZECHECK_* name. Compose is then pinned to the snapshot and the project.
  SNAP_SCRUB=()
  local name
  for name in $( { [[ -z "$SNAP_ENV_FILE" ]] || grep -oE '^[A-Za-z_][A-Za-z0-9_]*=' "$SNAP_ENV_FILE" | sed 's/=$//'
                   grep -ohE '\$\{?[A-Za-z_][A-Za-z0-9_]*' "${COMPOSE_FILES[@]}" 2>/dev/null | sed -E 's/^\$\{?//'
                   compgen -e | grep -E '^(COMPOSE_|MAIL_|PRIZECHECK_)'
                 } 2>/dev/null | grep -vxF -e PRIZECHECK_EXPORT_PASSWORD -e PRIZECHECK_IMPORT_PASSWORD | sort -u || true ); do
    SNAP_SCRUB+=(-u "$name")
  done
  COMPOSE_ARGS=(--project-directory "$PRIZECHECK_HOME" --env-file "${SNAP_ENV_FILE:-/dev/null}" --project-name "$SNAP_PROJECT")
  local file
  for file in "${COMPOSE_FILES[@]}"; do
    COMPOSE_ARGS+=(-f "$file")
  done
}

# Same value as env_value, with surrounding whitespace trimmed the way the auth gateway reads it.
trimmed_value() {
  local value
  value="$(env_value "$1")"
  value="${value#"${value%%[![:space:]]*}"}"
  value="${value%"${value##*[![:space:]]}"}"
  printf '%s' "$value"
}

# Production refuses what the auth gateway would reject under NODE_ENV=production (auth/src/auth.ts, server.ts,
# providers.ts) so a bad file fails here with a clear message instead of as a crash loop. Messages name keys, never values.
check_production_env() {
  local project origin mail_mode email_sign_in native_sign_in relay_url relay_token mail_from
  # Kept in variables: bash 3.2 (the repository's tests run on a Mac) wants a quoted-free pattern.
  local origin_pattern='^https://[A-Za-z0-9.-]+(:[0-9]+)?$'
  local relay_pattern='^https://[^/?#@]+(/[^@]*)?$'
  project="$(trimmed_value PRIZECHECK_PROJECT)"
  [[ -n "$project" && "$project" =~ ^[a-z0-9][a-z0-9_-]*$ && "$project" != prizecheck-dev ]] \
    || die "PRIZECHECK_PROJECT must be set to a project of its own (for example prizecheck-prod), not prizecheck-dev"
  origin="$(trimmed_value PUBLIC_ORIGIN)"
  [[ "$origin" =~ $origin_pattern ]] \
    || die "PUBLIC_ORIGIN must be https://host[:port] with no path in production"
  mail_mode="$(trimmed_value MAIL_MODE)"
  [[ -z "$mail_mode" || "$mail_mode" == http ]] \
    || die "MAIL_MODE must be http or empty in production: the gateway refuses file and console mail under NODE_ENV=production"
  email_sign_in="$(trimmed_value EMAIL_SIGN_IN)"
  [[ -z "$email_sign_in" || "$email_sign_in" == on || "$email_sign_in" == off ]] \
    || die "EMAIL_SIGN_IN must be on or off"
  # Compared untrimmed, unlike the keys above: the gateway compares NATIVE_SIGN_IN exactly, and Compose keeps whitespace
  # inside a quoted value, so `"off "` would stop the gateway at startup.
  native_sign_in="$(env_value NATIVE_SIGN_IN)"
  [[ -z "$native_sign_in" || "$native_sign_in" == off ]] \
    || die "NATIVE_SIGN_IN is nonprod only; remove it from the production env file"
  local provider id secret providers=0
  for provider in GOOGLE DISCORD; do
    id="$(trimmed_value "${provider}_CLIENT_ID")"; secret="$(trimmed_value "${provider}_CLIENT_SECRET")"
    if [[ -n "$id" && -n "$secret" ]]; then
      providers=$((providers + 1))
    elif [[ -n "$id" || -n "$secret" ]]; then
      die "${provider}_CLIENT_ID and ${provider}_CLIENT_SECRET must be set together"
    fi
  done
  relay_url="$(trimmed_value MAIL_RELAY_URL)"
  relay_token="$(trimmed_value MAIL_RELAY_TOKEN)"
  mail_from="$(trimmed_value MAIL_FROM)"
  if [[ -n "$relay_url" ]]; then
    [[ "$relay_url" =~ $relay_pattern ]] \
      || die "MAIL_RELAY_URL must be an https URL without embedded credentials"
  fi
  local cap_key cap
  for cap_key in DAILY_SIGNUP_CAP DAILY_SEND_CAP; do
    cap="$(trimmed_value "$cap_key")"
    [[ -z "$cap" || "$cap" =~ ^[0-9]+$ ]] || die "$cap_key must be a whole number"
  done
  if [[ "$email_sign_in" == on ]]; then
    [[ -n "$relay_url" && -n "$relay_token" && -n "$mail_from" ]] \
      || die "EMAIL_SIGN_IN=on needs MAIL_RELAY_URL, MAIL_RELAY_TOKEN and MAIL_FROM in production"
  elif [[ "$providers" -eq 0 ]]; then
    die "No sign-in method: set GOOGLE_* or DISCORD_* client credentials, or EMAIL_SIGN_IN=on with a mail relay"
  fi
}

# SIGNUP_MODE in the env file is the operator's request (owner-only unless it says public). Compose never reads it: the
# script computes PRIZECHECK_SIGNUP_MODE for each release (resolve_signup_mode), so the env file may not set that.
check_signup_config() {
  check_reserved_keys
  case "$SIGNUP_CONFIG" in
    owner-only) ;;
    public) [[ "$ENVIRONMENT" == prod ]] || die "SIGNUP_MODE=public is for production only; this environment stays owner-only" ;;
    *) die "SIGNUP_MODE must be owner-only or public (local-public is for local rehearsal and is refused here)" ;;
  esac
}

# The settings that decide what runs take plain values only, so this script and Compose cannot read them differently: no `$`,
# whitespace, quote, `#` or backslash. Names the key, never the value.
# True when the value holds a $ that Compose might read as a variable reference: followed by an ASCII letter, `_`, `{` or any
# byte above 127. The match runs bytewise (C locale), so every non-ASCII byte counts.
dollar_reference_in() {
  local LC_ALL=C
  [[ "$1" =~ \$(\{|_|[^0-9[:punct:][:space:]]) ]]
}

check_contract_keys() {
  local key value plain='^[A-Za-z0-9._/:-]*$'
  for key in PRIZECHECK_PROJECT PRIZECHECK_DATA_DIR MAIL_MODE PRIZECHECK_WEB_BIND PRIZECHECK_WEB_PORT STAGING_EXPORT STAGING_EXPORT_TIMER \
    STAGING_CLONE STAGING_CLONE_TIMER STAGING_EXPORT_DIR STAGING_EXPORT_AT STAGING_CLONE_AT; do
    value="$(env_value "$key")"
    [[ "$value" =~ $plain ]] || die "$key in $ENV_FILE must be a plain value (letters, digits and . _ / : - only)"
  done
  # The three pull settings are plain too; the destination is the one that also carries an @ (user@host).
  for key in STAGING_PULL_KEY STAGING_PULL_KNOWN_HOSTS; do
    value="$(env_value "$key")"
    [[ "$value" =~ $plain ]] || die "$key in $ENV_FILE must be a plain value (letters, digits and . _ / : - only)"
  done
  value="$(env_value STAGING_PULL_DEST)"
  [[ "$value" =~ ^[A-Za-z0-9._/:@-]*$ ]] || die "STAGING_PULL_DEST in $ENV_FILE must be a plain value (letters, digits and . _ / : @ - only)"
  [[ "$SNAP_PROJECT" =~ ^[a-z0-9][a-z0-9_-]*$ ]] || die "PRIZECHECK_PROJECT in $ENV_FILE must be lowercase letters, digits, - and _"
  if [[ -n "$DATA_DIR" ]]; then
    [[ "$DATA_DIR" =~ ^(/[A-Za-z0-9._-]+)+$ && "/$DATA_DIR/" != */./* && "/$DATA_DIR/" != */../* ]] \
      || die "PRIZECHECK_DATA_DIR in $ENV_FILE must be an absolute path with no . or .. part"
  fi
  # Compose expands $VAR and ${VAR} in every value that is not single-quoted, from the caller's environment before the file's
  # own keys. A comment (a whole line, or after the value) is not part of the value, and $$ is Compose's literal dollar; a $
  # followed by anything but a letter, an underscore or a brace is literal too.
  local line key double='^"([^"\\]*)"'
  while IFS= read -r line || [[ -n "$line" ]]; do
    [[ "$line" =~ ^([A-Za-z_][A-Za-z0-9_]*)=(.*)$ ]] || continue
    key="${BASH_REMATCH[1]}"
    value="${BASH_REMATCH[2]}"
    value="${value#"${value%%[![:space:]]*}"}"
    case "$value" in
      \'*) continue ;;
      \"*) if [[ "$value" =~ $double ]]; then value="${BASH_REMATCH[1]}"; fi ;;
      *) value="${value%% #*}" ;;
    esac
    value="${value//\$\$/}"
    # What is left is refused where a $ is followed by a letter, an underscore, a brace or any non-ASCII byte (Compose reads some
    # non-ASCII letters as names); a $ before an ASCII digit, punctuation or space, or at the end, is literal.
    if dollar_reference_in "$value"; then
      die "$key in $ENV_FILE contains a variable reference that Compose would expand; write \$\$ for a literal dollar or put the value in single quotes"
    fi
  done < "$SNAP_ENV_FILE"
  # The deploy script sets Compose's own variables; one in the file would be read by Compose and by nothing here.
  if grep -qE '^COMPOSE_[A-Za-z0-9_]*=' "$SNAP_ENV_FILE"; then
    die "COMPOSE_* settings are set by the deploy script; remove them from $ENV_FILE"
  fi
}

# The staging-clone settings. Sets STAGING_PROBLEM and returns 1 on the first refusal; messages name keys, never values. Used by
# validate_config and cmd_setup (they die) and host_units_problem (it prints), so all three judge the same snapshot the same way.
staging_settings_problem() {
  local key at_pattern='^([01][0-9]|2[0-3]):[0-5][0-9]$'
  STAGING_PROBLEM=""
  for key in STAGING_EXPORT STAGING_EXPORT_TIMER STAGING_CLONE STAGING_CLONE_TIMER; do
    # Absent means off; a key that is there but empty is a mistake, not a default.
    if [[ -n "$SNAP_ENV_FILE" ]] && grep -qE "^$key=" "$SNAP_ENV_FILE" && [[ -z "$(trimmed_value "$key")" ]]; then
      STAGING_PROBLEM="$key must be on or off"; return 1
    fi
    case "${!key}" in
      on|off) ;;
      *) STAGING_PROBLEM="$key must be on or off"; return 1 ;;
    esac
  done
  for key in STAGING_EXPORT_AT STAGING_CLONE_AT; do
    if [[ -n "${!key}" && ! "${!key}" =~ $at_pattern ]]; then
      STAGING_PROBLEM="$key must be a UTC time written HH:MM"; return 1
    fi
  done
  if [[ -n "$STAGING_EXPORT_DIR" ]]; then
    [[ "$STAGING_EXPORT_DIR" =~ ^(/[A-Za-z0-9._-]+)+$ && "/$STAGING_EXPORT_DIR/" != */./* && "/$STAGING_EXPORT_DIR/" != */../* ]] \
      || { STAGING_PROBLEM="STAGING_EXPORT_DIR must be an absolute path with no . or .. part"; return 1; }
  fi
  if [[ "$ENVIRONMENT" == prod ]]; then
    if [[ "$STAGING_CLONE" == on || "$STAGING_CLONE_TIMER" == on ]]; then
      STAGING_PROBLEM="STAGING_CLONE and STAGING_CLONE_TIMER are for the dev host only"; return 1
    fi
  else
    if [[ "$STAGING_EXPORT" == on || "$STAGING_EXPORT_TIMER" == on ]]; then
      STAGING_PROBLEM="STAGING_EXPORT and STAGING_EXPORT_TIMER are for the production host only"; return 1
    fi
  fi
  # The pull settings belong to the dev host's import: refused on production, required with STAGING_CLONE=on, and a file path is an
  # absolute one with no . or .. part. The files themselves are checked by the clone commands, not here.
  if [[ "$ENVIRONMENT" == prod ]]; then
    for key in STAGING_PULL_DEST STAGING_PULL_KEY STAGING_PULL_KNOWN_HOSTS; do
      if [[ -n "${!key}" ]]; then STAGING_PROBLEM="$key is for the dev host only"; return 1; fi
    done
  fi
  if [[ -n "$STAGING_PULL_DEST" && ! "$STAGING_PULL_DEST" =~ ^[A-Za-z0-9._-]+@[A-Za-z0-9._-]+$ ]]; then
    STAGING_PROBLEM="STAGING_PULL_DEST must be user@host (no port, no option)"; return 1
  fi
  for key in STAGING_PULL_KEY STAGING_PULL_KNOWN_HOSTS; do
    if [[ -n "${!key}" ]] && { [[ ! "${!key}" =~ ^(/[A-Za-z0-9._-]+)+$ ]] || [[ "/${!key}/" == */./* || "/${!key}/" == */../* ]]; }; then
      STAGING_PROBLEM="$key must be an absolute path with no . or .. part"; return 1
    fi
  done
  if [[ "$STAGING_CLONE" == on ]]; then
    for key in STAGING_PULL_DEST STAGING_PULL_KEY STAGING_PULL_KNOWN_HOSTS; do
      if [[ -z "${!key}" ]]; then STAGING_PROBLEM="STAGING_CLONE=on needs $key"; return 1; fi
    done
  fi
  if [[ "$STAGING_EXPORT" == on && -z "$STAGING_EXPORT_DIR" ]]; then
    STAGING_PROBLEM="STAGING_EXPORT=on needs STAGING_EXPORT_DIR"; return 1
  fi
  if [[ "$STAGING_EXPORT_TIMER" == on && "$STAGING_EXPORT" != on ]]; then
    STAGING_PROBLEM="STAGING_EXPORT_TIMER=on needs STAGING_EXPORT=on"; return 1
  fi
  if [[ "$STAGING_CLONE_TIMER" == on && "$STAGING_CLONE" != on ]]; then
    STAGING_PROBLEM="STAGING_CLONE_TIMER=on needs STAGING_CLONE=on"; return 1
  fi
  if [[ "$STAGING_EXPORT_TIMER" == on && -z "$STAGING_EXPORT_AT" ]]; then
    STAGING_PROBLEM="STAGING_EXPORT_TIMER=on needs STAGING_EXPORT_AT"; return 1
  fi
  if [[ "$STAGING_CLONE_TIMER" == on && -z "$STAGING_CLONE_AT" ]]; then
    STAGING_PROBLEM="STAGING_CLONE_TIMER=on needs STAGING_CLONE_AT"; return 1
  fi
}

# The Riftbound switch and, when it is on, its two secrets, by the gateway's rules (auth/src/server.ts) and Compose's. Sets
# RIFTBOUND_PROBLEM and returns 1 on the first refusal; messages name keys, never values.
riftbound_settings_problem() {
  local key value
  RIFTBOUND_PROBLEM=""
  case "$RIFTBOUND" in
    off) return 0 ;;
    on) ;;
    *) RIFTBOUND_PROBLEM="PRIZECHECK_RIFTBOUND must be on or off"; return 1 ;;
  esac
  if [[ "$ENVIRONMENT" == prod ]]; then
    RIFTBOUND_PROBLEM="PRIZECHECK_RIFTBOUND=on is for the dev host only"; return 1
  fi
  if [[ "$RIFTBOUND_REFRESH" != on && "$RIFTBOUND_REFRESH" != off ]]; then
    RIFTBOUND_PROBLEM="RIFTBOUND_REFRESH must be on or off"; return 1
  fi
  for key in RIFTBOUND_POSTGRES_PASSWORD RIFTBOUND_INTERNAL_AUTH_SECRET; do
    value="$(env_value "$key")"
    if [[ -z "$value" ]]; then
      RIFTBOUND_PROBLEM="PRIZECHECK_RIFTBOUND=on needs $key"; return 1
    elif [[ "$value" == replace-with-* || "${#value}" -lt 32 ]]; then
      RIFTBOUND_PROBLEM="$key in $ENV_FILE is a placeholder or shorter than 32 characters"; return 1
    fi
  done
  value="$(env_value RIFTBOUND_POSTGRES_PASSWORD)"
  if [[ ! "$value" =~ ^[A-Za-z0-9]+$ ]]; then
    RIFTBOUND_PROBLEM="RIFTBOUND_POSTGRES_PASSWORD must be letters and digits only (it is embedded in a connection URL)"; return 1
  elif [[ "$value" == "$(env_value POSTGRES_PASSWORD)" ]]; then
    RIFTBOUND_PROBLEM="RIFTBOUND_POSTGRES_PASSWORD must differ from POSTGRES_PASSWORD"; return 1
  fi
  value="$(env_value RIFTBOUND_INTERNAL_AUTH_SECRET)"
  if [[ ! "$value" =~ ^[A-Za-z0-9+/=_.-]+$ ]]; then
    RIFTBOUND_PROBLEM="RIFTBOUND_INTERNAL_AUTH_SECRET must be a plain value (letters, digits and + / = _ . - only)"; return 1
  fi
  for key in INTERNAL_AUTH_SECRET BETTER_AUTH_SECRET; do
    if [[ "$value" == "$(env_value "$key")" ]]; then
      RIFTBOUND_PROBLEM="RIFTBOUND_INTERNAL_AUTH_SECRET must differ from $key"; return 1
    fi
  done
}

# Every check on the env file and the host's files. The only docker use is the rendered-model check, which is skipped where
# Compose is not installed, so `check-config` runs anywhere. It never reads state/dataset: the pointer is read under the locks.
# The export password is made for each run; a key of that name in the env file is a leftover or an attempt to fix one. Setup checks
# it before it writes anything.
# The two keys the deploy script computes itself (Compose would read them from the env file otherwise). Used by validate_config,
# check_signup_config and setup's preflight, so all three refuse the same way.
check_reserved_keys() {
  if grep -qE '^(PRIZECHECK_DB|PRIZECHECK_PUBLIC_DIR)=' "$SNAP_ENV_FILE"; then
    die "PRIZECHECK_DB and PRIZECHECK_PUBLIC_DIR are chosen by the deploy script (state/dataset); remove them from $ENV_FILE"
  fi
  if grep -qE '^PRIZECHECK_SIGNUP_MODE=' "$SNAP_ENV_FILE"; then
    die "PRIZECHECK_SIGNUP_MODE is computed by the deploy script; remove it from $ENV_FILE (the key to set is SIGNUP_MODE)"
  fi
}

check_no_export_password_key() {
  if grep -qE '^PRIZECHECK_EXPORT_PASSWORD=' "$SNAP_ENV_FILE"; then
    die "PRIZECHECK_EXPORT_PASSWORD is made for each run by clone-export; remove it from $ENV_FILE"
  fi
  if grep -qE '^PRIZECHECK_IMPORT_PASSWORD=' "$SNAP_ENV_FILE"; then
    die "PRIZECHECK_IMPORT_PASSWORD is made for each run by clone-import; remove it from $ENV_FILE"
  fi
}

validate_config() {
  [[ -f "$ENV_FILE" ]] || die "Missing $ENV_FILE (copy deploy/host/prizecheck-<dev|prod>.env.example)"
  if [[ "$(file_mode "$ENV_FILE")" != "600" ]]; then
    die "$ENV_FILE must be mode 600"
  fi
  [[ -n "$SNAP_ENV_FILE" ]] || die "Could not read $ENV_FILE"
  check_env_file_syntax
  check_reserved_keys
  check_no_export_password_key
  read_environment
  check_contract_keys
  staging_settings_problem || die "$STAGING_PROBLEM"
  riftbound_settings_problem || die "$RIFTBOUND_PROBLEM"
  local file
  for file in "${COMPOSE_FILES[@]}"; do
    [[ -f "$file" ]] || die "Missing $file"
  done
  local key
  for key in PRIZECHECK_DATA_DIR POSTGRES_PASSWORD BETTER_AUTH_SECRET INTERNAL_AUTH_SECRET OWNER_EMAIL PUBLIC_ORIGIN; do
    [[ -n "$(env_value "$key")" ]] || die "$key is not set in $ENV_FILE"
  done
  [[ "$(env_value POSTGRES_PASSWORD)" =~ ^[A-Za-z0-9]{32,}$ ]] \
    || die "POSTGRES_PASSWORD must be at least 32 letters/digits (it is embedded in a connection URL)"
  local value
  for key in POSTGRES_PASSWORD BETTER_AUTH_SECRET INTERNAL_AUTH_SECRET; do
    value="$(env_value "$key")"
    [[ "$value" != replace-with-* && "${#value}" -ge 32 ]] \
      || die "$key in $ENV_FILE is a placeholder or shorter than 32 characters"
  done
  if [[ "$ENVIRONMENT" == prod ]]; then
    # Docker-published ports bypass the host firewall, so only loopback keeps the app behind Caddy.
    [[ "$WEB_BIND" == 127.0.0.1 ]] \
      || die "PRIZECHECK_WEB_BIND must be 127.0.0.1 in production: Caddy on this host is the only public entry"
  elif [[ "$WEB_BIND" != 127.0.0.1 ]]; then
    # The app must stay off the LAN: loopback, or docker0's own address for a containerized Tailscale.
    local bridge
    bridge="$(ip -4 -o addr show docker0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n 1)"
    [[ -n "$bridge" && "$WEB_BIND" == "$bridge" ]] \
      || die "PRIZECHECK_WEB_BIND must be 127.0.0.1 or docker0's address (${bridge:-not found})"
  fi
  check_signup_config
  if [[ "$ENVIRONMENT" == prod ]]; then
    check_production_env
  fi
  # This renders the base pair; the dataset the pointer names is rendered again when it is bound, under the locks.
  check_rendered_model
  [[ -d "$DATA_DIR" ]] || die "Data directory $DATA_DIR is missing (storage not mounted?)"
  local sub
  for sub in postgres public mail art; do
    [[ -d "$DATA_DIR/$sub" ]] || die "Missing $DATA_DIR/$sub; run '$SCRIPT_PATH setup'"
  done
}

load_config() {
  validate_config
  mkdir -p "$STATE_DIR" "$BACKUP_DIR"
  compose_cmd
}

# The two launch points for Docker. Every Docker and Compose process this script starts goes through one of them (and
# find_compose, compose_version for version probes), under the scrub list: no name the caller exported that Compose or the
# compose files could read reaches the process. compose_raw then sets the four names this script owns from its own variables.
# compose_raw MODE [--docker-config DIR] [--timeout SECS] -- ARGS...
compose_raw() {
  local mode="$1" pre_env=() pre_cmd=()
  shift
  while [[ "${1:-}" != -- ]]; do
    case "${1:-}" in
      --docker-config) pre_env+=("DOCKER_CONFIG=$2"); shift 2 ;;
      --timeout) pre_cmd+=(timeout --kill-after=10s "$2"); shift 2 ;;
      *) die "compose_raw: unknown option" ;;
    esac
  done
  shift
  env ${SNAP_SCRUB[@]+"${SNAP_SCRUB[@]}"} PRIZECHECK_DB="$PRIZECHECK_DB" PRIZECHECK_PUBLIC_DIR="$PRIZECHECK_PUBLIC_DIR" \
    PRIZECHECK_IMAGE_TAG="${PRIZECHECK_IMAGE_TAG:-}" PRIZECHECK_SIGNUP_MODE="$mode" ${pre_env[@]+"${pre_env[@]}"} \
    ${pre_cmd[@]+"${pre_cmd[@]}"} "${COMPOSE[@]}" "${COMPOSE_ARGS[@]}" "$@"
}

# run_docker [--docker-config DIR] -- ARGS...   Every other docker process (logs in, lists, stops, inspects, prunes).
run_docker() {
  local pre_env=() pre_cmd=()
  while [[ "${1:-}" != -- ]]; do
    case "${1:-}" in
      --docker-config) pre_env+=("DOCKER_CONFIG=$2"); shift 2 ;;
      --timeout) pre_cmd+=(timeout --kill-after=5s "$2"); shift 2 ;;
      *) die "run_docker: unknown option" ;;
    esac
  done
  shift
  env ${SNAP_SCRUB[@]+"${SNAP_SCRUB[@]}"} ${pre_env[@]+"${pre_env[@]}"} ${pre_cmd[@]+"${pre_cmd[@]}"} docker "$@"
}

# The Compose version, for the setup log and the readiness report.
compose_version() {
  env ${SNAP_SCRUB[@]+"${SNAP_SCRUB[@]}"} "${COMPOSE[@]}" version --short
}

# Every Compose call passes PRIZECHECK_SIGNUP_MODE explicitly: public only for the release resolve_signup_mode has just
# approved (the tag in effect), owner-only for everything else. Nothing here runs the readiness check, so a call made
# inside $(...) cannot lose its result or pollute captured output.
compose() {
  local mode=owner-only
  if [[ -n "$SIGNUP_RESOLVED_FOR" && "$SIGNUP_RESOLVED_FOR" == "${PRIZECHECK_IMAGE_TAG:-}" ]]; then
    mode="$EFFECTIVE_SIGNUP_MODE"
  fi
  if [[ -n "${SWITCH_DEADLINE:-}" ]]; then
    # A clone switch's one 5-minute budget: every call gets what is left of it, and a client that is killed at the deadline can still
    # leave a daemon start behind (KILLED_CLIENT makes the stops run twice).
    local remaining rc=0
    remaining=$(( SWITCH_DEADLINE - $(date +%s) ))
    if (( remaining <= 0 )); then
      KILLED_CLIENT=1
      log "ERROR: the switch passed its 5 minutes"
      return 1
    fi
    compose_raw "$mode" --timeout "$remaining" -- "$@" || rc=$?
    if [[ "$rc" == 124 || "$rc" == 137 ]]; then KILLED_CLIENT=1; fi
    return "$rc"
  fi
  compose_raw "$mode" -- "$@"
}

# --- Signup readiness -------------------------------------------------------------------------------------------------

# Sets PROOF_PROBLEM and returns 1 when the operator's proof file cannot be trusted. The gateway never reads it (it reads
# the copy this script publishes), so only its writers matter: it must belong to root (or to whoever runs this script)
# and be writable by nobody else, or a different writer could open signup for a release the operator never attested.
check_signup_proof_file() {
  local me mode uid path
  me="$(id -u)"
  PROOF_PROBLEM=""
  for path in "$SIGNUP_DIR" "$SIGNUP_FILE"; do
    if [[ -L "$path" ]]; then
      PROOF_PROBLEM="$path must not be a symlink"; return 1
    fi
    if [[ ! -e "$path" ]]; then
      PROOF_PROBLEM="readiness proof $SIGNUP_FILE is missing"; return 1
    fi
    uid="$(file_owner "$path")"
    # Production requires root; elsewhere (the repository's tests) the invoking user's own files pass.
    if [[ "$uid" != 0 && ( "$ENVIRONMENT" == prod || "$uid" != "$me" ) ]]; then
      PROOF_PROBLEM="$path must be owned by root"; return 1
    fi
    mode="00$(file_mode "$path")"
    if [[ "${mode: -2:1}" == [2367] || "${mode: -1}" == [2367] ]]; then
      PROOF_PROBLEM="$path must not be group or world writable"; return 1
    fi
  done
  [[ -d "$SIGNUP_DIR" && -f "$SIGNUP_FILE" ]] || { PROOF_PROBLEM="$SIGNUP_FILE must be a regular file in a directory"; return 1; }
}

# The release's own gateway code answers whether a readiness proof is valid: signupEnabled() from the built signup
# module, run in the auth image with the environment the gateway will have. It prints one "SIGNUP_CHECK" line and exits
# 3 when the proof is not valid for the release. Only fixed messages and the proof's commit are printed, never the
# proof's text or any setting.
signup_check_js() {
  cat <<'JS'
Promise.all([import('node:fs'), import('/app/auth/signup.js')]).then(([fs, { signupEnabled }]) => {
  try {
    if (signupEnabled() === true) {
      console.log('SIGNUP_CHECK ok');
      return;
    }
    console.log('SIGNUP_CHECK signup did not enable');
    process.exit(3);
  } catch (e) {
    const message = String((e && e.message) || '');
    let reason = /^(Public )?[Ss]ignup /.test(message)
      ? message
      : 'readiness proof is unreadable or invalid JSON, or the gateway configuration is invalid';
    try {
      const proof = JSON.parse(fs.readFileSync(process.env.SIGNUP_READINESS_FILE, 'utf8'));
      if (/^[a-f0-9]{40}$/.test(String(proof.releaseCommit)) && proof.releaseCommit !== process.env.RELEASE_COMMIT) {
        reason = 'readiness proof names commit ' + proof.releaseCommit + ', not ' + process.env.RELEASE_COMMIT;
      }
    } catch (ignored) {}
    console.log('SIGNUP_CHECK ' + reason);
    process.exit(3);
  }
}, () => { console.log('SIGNUP_CHECK the release gateway code could not be loaded'); process.exit(4); });
JS
}

# Prints the commit the operator's proof names in releaseCommit (nothing when it names no 40-hex commit).
proof_named_commit() {
  grep -oE '"releaseCommit"[[:space:]]*:[[:space:]]*"[0-9a-f]{40}"' "$SIGNUP_FILE" 2>/dev/null | head -n 1 | grep -oE '[0-9a-f]{40}' || true
}

# Copies the proof $1 to $2 with its releaseCommit changed from the commit $3 to the commit $4 (both 40-hex).
copy_proof_for_commit() {
  sed -E "s/(\"releaseCommit\"[[:space:]]*:[[:space:]]*\")$3(\")/\1$4\2/" "$1" > "$2"
}

# Sets PROOF_PROBLEM and returns 1 unless the operator's proof is valid for the release $1, judged by that release's own
# image. With a commit in $2 the proof is judged as if its releaseCommit $2 read $1 (a carried-forward proof; the
# operator's file is not touched). The proof is first copied to a staging directory, which is what the check mounts (in place of the snapshot
# directory); only if that exact copy passes is it moved into signup-active/$1.json in one rename. Each release has its
# own file, so a gateway still running another release keeps the file it was started with. A check that cannot run (no
# image, no Docker, a timeout) or a failed publish counts as not valid.
signup_proof_problem() {
  local commit="$1" carry_from="${2:-}" js out line status=0 prefix=()
  PROOF_PROBLEM=""
  check_signup_proof_file || return 1
  SIGNUP_STAGE="$(mktemp -d "$PRIZECHECK_HOME/.signup-stage.XXXXXX")" || { SIGNUP_STAGE=""; PROOF_PROBLEM="cannot stage the readiness proof"; return 1; }
  chmod 755 "$SIGNUP_STAGE"
  if [[ -n "$carry_from" ]]; then
    copy_proof_for_commit "$SIGNUP_FILE" "$SIGNUP_STAGE/readiness.json" "$carry_from" "$commit" || rm -f -- "$SIGNUP_STAGE/readiness.json"
  else
    cp "$SIGNUP_FILE" "$SIGNUP_STAGE/readiness.json"
  fi
  if [[ ! -f "$SIGNUP_STAGE/readiness.json" ]] || ! chmod 644 "$SIGNUP_STAGE/readiness.json"; then
    rm -rf -- "$SIGNUP_STAGE"; SIGNUP_STAGE=""; PROOF_PROBLEM="cannot stage the readiness proof"; return 1
  fi
  js="$(signup_check_js)"
  if command -v timeout >/dev/null 2>&1; then prefix=(--timeout 120); fi
  out="$(PRIZECHECK_IMAGE_TAG="$commit" compose_raw public ${prefix[@]+"${prefix[@]}"} -- \
    run --rm --no-deps -T -v "$SIGNUP_STAGE:/run/prizecheck/candidate:ro" -e SIGNUP_READINESS_FILE=/run/prizecheck/candidate/readiness.json \
    auth node -e "$js" </dev/null 2>&1)" || status=$?
  line="$(grep '^SIGNUP_CHECK ' <<<"$out" | tail -n 1 || true)"
  if [[ "$status" -eq 0 && "$line" == "SIGNUP_CHECK ok" ]]; then
    if ! mkdir -p "$SNAPSHOT_DIR" || ! chmod 755 "$SNAPSHOT_DIR"; then
      rm -rf -- "$SIGNUP_STAGE"; SIGNUP_STAGE=""; PROOF_PROBLEM="cannot publish the validated proof"; return 1
    fi
    if [[ "$(id -u)" == 0 ]]; then chown 0:0 "$SNAPSHOT_DIR" "$SIGNUP_STAGE/readiness.json" || true; fi
    mv -f -- "$SIGNUP_STAGE/readiness.json" "$SNAPSHOT_DIR/$commit.json" \
      || { rm -rf -- "$SIGNUP_STAGE"; SIGNUP_STAGE=""; PROOF_PROBLEM="cannot publish the validated proof"; return 1; }
    rm -rf -- "$SIGNUP_STAGE"; SIGNUP_STAGE=""
    if [[ ! -f "$SNAPSHOT_DIR/$commit.json" || -L "$SNAPSHOT_DIR/$commit.json" ]]; then
      PROOF_PROBLEM="cannot publish the validated proof"; return 1
    fi
    return 0
  fi
  rm -rf -- "$SIGNUP_STAGE"; SIGNUP_STAGE=""
  if [[ "$status" -eq 3 && -n "$line" && "$line" != "SIGNUP_CHECK ok" ]]; then
    PROOF_PROBLEM="${line#SIGNUP_CHECK }"
  else
    PROOF_PROBLEM="the readiness check could not run in the release's gateway image"
  fi
  return 1
}

# Removes the published proofs no running or starting gateway needs: every one except the release $1 when it is public,
# all of them when it is owner-only. Only called once the new gateway is up.
prune_signup_snapshots() {
  local file
  for file in "$SNAPSHOT_DIR"/*.json; do
    [[ -e "$file" || -L "$file" ]] || continue
    if [[ "$EFFECTIVE_SIGNUP_MODE" == public && "$file" == "$SNAPSHOT_DIR/$1.json" ]]; then continue; fi
    rm -rf -- "$file"
  done
}

# Sets EFFECTIVE_SIGNUP_MODE for the release in PRIZECHECK_IMAGE_TAG and remembers it for compose(). Public only when the
# env file asks for it and the proof is valid for this release's commit; otherwise owner-only, with the reason logged.
# The proof names exactly one commit. When it names the release that is running public (its snapshot is still there,
# because snapshots of other releases are pruned once a gateway is up), the proof is carried forward: it is checked as if
# it named this release, and commit_signup_carry updates the operator's file once the release is recorded.
resolve_signup_mode() {
  local commit="${PRIZECHECK_IMAGE_TAG:-}" named=""
  [[ -z "$commit" || "$SIGNUP_RESOLVED_FOR" != "$commit" ]] || return 0
  EFFECTIVE_SIGNUP_MODE=owner-only
  SIGNUP_CARRIED_FROM=""; SIGNUP_CARRIED_TO=""
  if [[ "$SIGNUP_CONFIG" != public ]] || ! valid_commit "$commit"; then
    SIGNUP_RESOLVED_FOR=""
    return 0
  fi
  if [[ -f "$SIGNUP_FILE" && ! -L "$SIGNUP_FILE" ]]; then named="$(proof_named_commit)"; fi
  if [[ -n "$named" && "$named" != "$commit" && "$named" == "$(read_state current)" && -f "$SNAPSHOT_DIR/$named.json" && ! -L "$SNAPSHOT_DIR/$named.json" ]]; then
    if signup_proof_problem "$commit" "$named"; then
      EFFECTIVE_SIGNUP_MODE=public
      SIGNUP_CARRIED_FROM="$named"; SIGNUP_CARRIED_TO="$commit"
      log "Signup: public for release $commit (readiness proof carried forward from $named)"
    else
      log "Signup: owner-only for release $commit; the readiness proof carried forward from $named is refused: $PROOF_PROBLEM"
    fi
  elif signup_proof_problem "$commit"; then
    EFFECTIVE_SIGNUP_MODE=public
    log "Signup: public for release $commit (readiness proof valid)"
  else
    log "Signup: owner-only for release $commit; SIGNUP_MODE=public is not applied: $PROOF_PROBLEM"
  fi
  SIGNUP_RESOLVED_FOR="$commit"
}

# Once release $1 is recorded as current and came up public by carrying the proof forward, points the operator's proof
# at it, so the next release can carry again. Atomic, root-owned, mode 600. A failure only warns: the release is already
# public through its snapshot.
commit_signup_carry() {
  local commit="$1" from="$SIGNUP_CARRIED_FROM" tmp
  [[ -n "$from" && "$SIGNUP_CARRIED_TO" == "$commit" && "$EFFECTIVE_SIGNUP_MODE" == public ]] || return 0
  SIGNUP_CARRIED_FROM=""; SIGNUP_CARRIED_TO=""
  if ! check_signup_proof_file; then
    log "Warning: the readiness proof was not updated to name release $commit: $PROOF_PROBLEM (the next release will not carry signup forward; fix it and run signup-apply)"
    return 0
  fi
  if [[ "$(proof_named_commit)" != "$from" ]]; then
    log "Warning: the readiness proof was edited during the release and no longer names $from; leaving it as it is (the next release will not carry signup forward; update the proof and run signup-apply)"
    return 0
  fi
  if tmp="$(mktemp "$SIGNUP_DIR/.readiness.XXXXXX")" \
    && chmod 600 "$tmp" \
    && { [[ "$(id -u)" != 0 ]] || chown 0:0 "$tmp"; } \
    && copy_proof_for_commit "$SIGNUP_FILE" "$tmp" "$from" "$commit" \
    && [[ "$(grep -c "\"releaseCommit\"[[:space:]]*:[[:space:]]*\"$commit\"" "$tmp")" -ge 1 ]] \
    && mv -f -- "$tmp" "$SIGNUP_FILE"; then
    log "Signup: readiness proof now names release $commit"
  else
    [[ -z "${tmp:-}" ]] || rm -f -- "$tmp"
    log "Warning: could not update $SIGNUP_FILE to name release $commit; it is public now, but the next release will not carry signup forward until the proof names $commit (edit it, then signup-apply)"
  fi
}

read_state() { [[ -f "$STATE_DIR/$1" ]] && cat "$STATE_DIR/$1" || true; }

# replace_file DEST CONTENT [MODE]: replaces the file DEST with CONTENT (and a newline), mode 600 unless given: written to a
# temporary file next to it, synced, renamed over it, then the directory is synced. Returns 0 only when the exact path DEST is
# a regular file, not a symlink, holding exactly the new content: mv would move the temporary file into a directory at DEST
# instead of replacing it, and says nothing. Whatever stands at DEST in that case stays as it was, and no temporary file is left.
replace_file() {
  local dest="$1" content="$2" dir tmp
  dir="$(dirname -- "$dest")"
  if [[ -L "$dest" ]] || { [[ -e "$dest" ]] && [[ ! -f "$dest" ]]; }; then
    log "$dest is not a regular file; refusing to replace it"; return 1
  fi
  tmp="$(mktemp "$dir/.${dest##*/}.XXXXXX")" || { log "Could not create a temporary file in $dir"; return 1; }
  if ! printf '%s\n' "$content" > "$tmp" || ! chmod "${3:-600}" "$tmp" || ! sync "$tmp" || ! mv -f -- "$tmp" "$dest"; then
    rm -f -- "$tmp"; log "Could not replace $dest"; return 1
  fi
  if [[ -L "$dest" || ! -f "$dest" || "$(cat -- "$dest")" != "$content" ]]; then
    rm -f -- "$tmp" "$dest/${tmp##*/}" 2>/dev/null || true; log "Could not replace $dest"; return 1
  fi
  sync "$dir" || { log "Could not sync $dir"; return 1; }
}

write_state() {
  replace_file "$STATE_DIR/$1" "$2" || die "Could not record state/$1"
}

# A dev host with the clone on waits up to 420 s: a clone switch holds the lock for its 5 minutes plus the lock waits. The recovery
# of a failed switch can take longer, and a deploy that waits through it may then fail with the message below; that fails safe.
take_lock() {
  local wait=120
  if [[ "$ENVIRONMENT" == dev && "$STAGING_CLONE" == on ]]; then wait=420; fi
  exec 9>"$STATE_DIR/deploy.lock"
  flock -w "$wait" 9 || die "Another deployment holds $STATE_DIR/deploy.lock"
}

valid_commit() { [[ "$1" =~ ^[0-9a-f]{40}$ ]]; }

# --- Datasets (dev only) ---------------------------------------------------------------------------------------------
#
# A dataset is a pair: one database and one public store directory. `base` is `prizecheck` and `public`; a clone
# `cYYYYMMDDtHHMMSS` is `prizecheck_<id>` and `public_<id>`. On the dev host state/dataset names the active one; on production
# the file is ignored and every call gets `base`. The script sets PRIZECHECK_DB and PRIZECHECK_PUBLIC_DIR for every
# Compose call (as plain variables that compose_raw passes on; compose.deploy.yml defaults them to the base pair, and the env
# file may not set either).
#
# state/clone-closed exists from before a switch stops the first container until the recorded pair serves again.
# state/dataset.lock keeps commands and switches apart: admitted commands hold it shared until they end, a switch holds it
# exclusively. Lock order is deploy.lock (fd 9), then dataset.lock (fd 7). Raw `docker` commands bypass all of it.
DATASET_FILE="$STATE_DIR/dataset"
CLOSED_MARKER="$STATE_DIR/clone-closed"
DATASET_LOCK="$STATE_DIR/dataset.lock"
DATASET_SHARED_WAIT=120
DATASET_EXCLUSIVE_WAIT=60
DATASET_LOCK_HELD=""
DATASET_ID=base
DATASET_PREVIOUS=-
DATASET_SNAPSHOT=-
DATASET_PROBLEM=""
DATASET_ID_PATTERN='(base|c[0-9]{8}t[0-9]{6})'
DATASET_TIME_PATTERN='[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}:[0-9]{2}:[0-9]{2}Z'
# Set by cmd_deploy and cmd_rollback when they began with the closed marker present.
MARKED_RUN=0
HUP_IGNORED=0

valid_dataset_id() { [[ "$1" =~ ^${DATASET_ID_PATTERN}$ ]]; }

# True for a real UTC time written YYYY-MM-DDTHH:MM:SSZ: a month 1-12, a day the month has (leap years included), an hour below 24,
# a minute and a second below 60.
valid_utc_time() {
  local time="$1" year month day hour minute second max
  [[ "$time" =~ ^${DATASET_TIME_PATTERN}$ ]] || return 1
  year=$((10#${time:0:4})); month=$((10#${time:5:2})); day=$((10#${time:8:2}))
  hour=$((10#${time:11:2})); minute=$((10#${time:14:2})); second=$((10#${time:17:2}))
  (( month >= 1 && month <= 12 && hour < 24 && minute < 60 && second < 60 )) || return 1
  case "$month" in
    4|6|9|11) max=30 ;;
    2) if (( year % 4 == 0 && (year % 100 != 0 || year % 400 == 0) )); then max=29; else max=28; fi ;;
    *) max=31 ;;
  esac
  (( day >= 1 && day <= max ))
}

# Sets DATASET_ID, DATASET_PREVIOUS and DATASET_SNAPSHOT from state/dataset: one line "<active> <previous|-> <time|->",
# nothing else, not even an extra space or a missing newline. An absent file is `base - -`; production never reads it.
# Returns 1 with DATASET_PROBLEM set when the file is malformed.
read_dataset_problem() {
  DATASET_ID=base; DATASET_PREVIOUS=-; DATASET_SNAPSHOT=-
  [[ "$ENVIRONMENT" == dev ]] || return 0
  if [[ ! -e "$DATASET_FILE" && ! -L "$DATASET_FILE" ]]; then
    return 0
  fi
  local line="" active previous snapshot copy
  local pattern="^${DATASET_ID_PATTERN} (${DATASET_ID_PATTERN}|-) (${DATASET_TIME_PATTERN}|-)\$"
  if [[ -L "$DATASET_FILE" || ! -f "$DATASET_FILE" ]]; then
    DATASET_PROBLEM="$DATASET_FILE must be a regular file"; return 1
  fi
  # The file is opened once: everything below checks this copy, so a writer cannot change it between two reads.
  copy="$(mktemp "${TMPDIR:-/tmp}/prizecheck-dataset.XXXXXX")" || { DATASET_PROBLEM="Could not read $DATASET_FILE"; return 1; }
  if ! cat -- "$DATASET_FILE" > "$copy" 2>/dev/null; then
    rm -f -- "$copy"; DATASET_PROBLEM="Could not read $DATASET_FILE"; return 1
  fi
  IFS= read -r line < "$copy" || true
  if [[ ! "$line" =~ $pattern ]]; then
    rm -f -- "$copy"; DATASET_PROBLEM="$DATASET_FILE is malformed (expected: <active> <previous|-> <snapshot time|->)"; return 1
  fi
  read -r active previous snapshot <<<"$line"
  # Exactly this line and its newline: no further bytes, no NUL, no second line.
  if ! printf '%s %s %s\n' "$active" "$previous" "$snapshot" | cmp -s - "$copy"; then
    rm -f -- "$copy"; DATASET_PROBLEM="$DATASET_FILE is malformed (expected one line and nothing else)"; return 1
  fi
  rm -f -- "$copy"
  if [[ "$snapshot" != - ]] && ! valid_utc_time "$snapshot"; then
    DATASET_PROBLEM="$DATASET_FILE is malformed (the snapshot time is not a real UTC time)"; return 1
  fi
  DATASET_ID="$active"
  # The previous id and the snapshot time are read by the clone commands of a later slice.
  # shellcheck disable=SC2034
  DATASET_PREVIOUS="$previous"
  # shellcheck disable=SC2034
  DATASET_SNAPSHOT="$snapshot"
}

# Binds the dataset the pointer names, once per run: sets the database and store directory every Compose call uses (base on
# production, whatever the pointer or the caller's environment say), checks the clone's store directory, then checks the
# rendered model against that pair. Called under the locks (or, for the exempt compose subcommands, with none). Returns 1 with
# DATASET_PROBLEM set. A later reading that names another dataset is refused: one run serves one dataset.
bind_dataset_problem() {
  if [[ "$ENVIRONMENT" != dev ]]; then
    DATASET_ID=base; PRIZECHECK_DB=prizecheck; PRIZECHECK_PUBLIC_DIR=public; DATASET_BOUND=base
    return 0
  fi
  read_dataset_problem || return 1
  if [[ "$DATASET_ID" == base ]]; then
    PRIZECHECK_DB=prizecheck; PRIZECHECK_PUBLIC_DIR=public
  else
    PRIZECHECK_DB="prizecheck_$DATASET_ID"; PRIZECHECK_PUBLIC_DIR="public_$DATASET_ID"
  fi
  # (Base's own store is checked with the other directories by validate_config.)
  if [[ "$DATASET_ID" != base && ! -d "$DATA_DIR/$PRIZECHECK_PUBLIC_DIR" ]]; then
    DATASET_PROBLEM="Missing $DATA_DIR/$PRIZECHECK_PUBLIC_DIR, the public store of dataset $DATASET_ID"; return 1
  fi
  if [[ -n "$DATASET_BOUND" && "$DATASET_BOUND" != "$DATASET_ID" ]]; then
    DATASET_PROBLEM="state/dataset changed during this command"; return 1
  fi
  DATASET_BOUND="$DATASET_ID"
  rendered_model_problem
}

# Re-reads the pointer while the locks are held: it must still name the dataset this run bound.
dataset_unchanged_problem() {
  [[ "$ENVIRONMENT" == dev ]] || return 0
  read_dataset_problem || return 1
  if [[ "$DATASET_ID" != "$DATASET_BOUND" ]]; then
    DATASET_PROBLEM="state/dataset changed during this command"; return 1
  fi
}

# Replaces state/dataset with `<active> <previous> <snapshot>` (see replace_file). All three fields change together. No command
# sets the pointer yet; a clone switch and a clone rollback will.
write_dataset() {
  local active="$1" previous="$2" snapshot="$3"
  valid_dataset_id "$active" || die "Refusing to write a malformed dataset id"
  [[ "$previous" == - ]] || valid_dataset_id "$previous" || die "Refusing to write a malformed previous dataset id"
  [[ "$snapshot" == - ]] || valid_utc_time "$snapshot" || die "Refusing to write a malformed snapshot time"
  replace_file "$DATASET_FILE" "$active $previous $snapshot" || die "Could not replace $DATASET_FILE"
}

marker_present() { [[ -e "$CLOSED_MARKER" || -L "$CLOSED_MARKER" ]]; }

# The cloned-dataset guard. Unless the dataset is `base`, refuse when MAIL_MODE is not file (an absent or empty one is file:
# that is compose.deploy.yml's default), when any MAIL_RELAY_* key is present at all, or when the requested signup mode is not
# owner-only. Evaluated by the caller after it holds the dataset lock, against the dataset it has just read; never in
# load_config. Returns 1 with DATASET_PROBLEM set; messages name keys, never values.
dataset_guard_problem() {
  local id="${1:-$DATASET_ID}" mail_mode
  valid_dataset_id "$id" || { DATASET_PROBLEM="Refusing a malformed dataset id"; return 1; }
  [[ "$id" != base ]] || return 0
  mail_mode="$(trimmed_value MAIL_MODE)"
  if [[ -n "$mail_mode" && "$mail_mode" != file ]]; then
    DATASET_PROBLEM="Dataset $id holds copied data: MAIL_MODE must be file (or unset) so nothing is mailed"; return 1
  fi
  if grep -qE '^MAIL_RELAY_[A-Za-z0-9_]*=' "$SNAP_ENV_FILE"; then
    DATASET_PROBLEM="Dataset $id holds copied data: no MAIL_RELAY_* key may be set in $ENV_FILE"; return 1
  fi
  if [[ "$SIGNUP_CONFIG" != owner-only ]]; then
    DATASET_PROBLEM="Dataset $id holds copied data: signup must be owner-only"; return 1
  fi
}
dataset_guard() { dataset_guard_problem "$@" || die "$DATASET_PROBLEM"; }

# Takes dataset.lock shared (fd 7) and keeps it until the command ends. Dev only; taken once.
dataset_lock_shared_problem() {
  [[ "$ENVIRONMENT" == dev ]] || return 0
  [[ -z "$DATASET_LOCK_HELD" ]] || return 0
  exec 7>"$DATASET_LOCK" || { DATASET_PROBLEM="Could not open $DATASET_LOCK"; return 1; }
  if ! flock -s -w "$DATASET_SHARED_WAIT" 7; then
    DATASET_PROBLEM="A dataset switch holds $DATASET_LOCK; try again when it has finished"; return 1
  fi
  DATASET_LOCK_HELD=shared
}

# Takes dataset.lock exclusively (switch, rollback, recover): waits 60 s, then gives up. Dev only.
dataset_lock_exclusive() {
  [[ "$ENVIRONMENT" == dev ]] || return 0
  [[ -z "$DATASET_LOCK_HELD" ]] || die "dataset.lock is already held by this command"
  exec 7>"$DATASET_LOCK" || die "Could not open $DATASET_LOCK"
  flock -x -w "$DATASET_EXCLUSIVE_WAIT" 7 || die "Another command holds $DATASET_LOCK; gave up after ${DATASET_EXCLUSIVE_WAIT}s"
  DATASET_LOCK_HELD=exclusive
}

# The closed marker refuses everything but a deploy, a rollback and clone-recover.
marker_problem() {
  [[ "$ENVIRONMENT" == dev ]] || return 0
  if marker_present; then
    DATASET_PROBLEM="A dataset switch did not finish (state/clone-closed exists); run clone-recover, or deploy a release, before anything else"
    return 1
  fi
}

# Admission (dev only): the lock shared first; then no closed marker; then the pointer, read and bound now; then the guard
# against that dataset. Returns 1 with DATASET_PROBLEM set.
admission_problem() {
  [[ "$ENVIRONMENT" == dev ]] || return 0
  dataset_lock_shared_problem || return 1
  marker_problem || return 1
  bind_dataset_problem || return 1
  dataset_guard_problem "$DATASET_ID"
}
admit() { admission_problem || die "$DATASET_PROBLEM"; }
# For a command that already holds the lock and is about to start another container: the marker is still absent and the
# pointer still names the dataset this run bound.
admit_recheck() {
  { marker_problem && dataset_unchanged_problem; } || die "$DATASET_PROBLEM"
}
# For a command that has just bound the dataset under both locks (take_dataset_after_deploy_lock).
admit_after_bind() {
  { marker_problem && dataset_guard_problem "$DATASET_ID"; } || die "$DATASET_PROBLEM"
}

# Takes the dataset lock shared after deploy.lock, then reads the pointer: the order every command that takes deploy.lock
# follows. The reading taken here is the one that counts.
take_dataset_after_deploy_lock() {
  dataset_lock_shared_problem || die "$DATASET_PROBLEM"
  bind_dataset_problem || die "$DATASET_PROBLEM"
}

bundle_digest() {
  read_environment
  local unit files=()
  for unit in "${HOST_UNITS[@]}"; do
    [[ -f "$UNIT_SOURCE_DIR/$unit" ]] || die "Missing $UNIT_SOURCE_DIR/$unit; install it with the other host files ($GUIDE, 'Updating the host files')"
    files+=("$UNIT_SOURCE_DIR/$unit")
  done
  for unit in "${BUNDLE_FILES[@]}"; do
    [[ -f "$unit" ]] || die "Missing $unit; install it with the other host files ($GUIDE, 'Updating the host files')"
  done
  cat "${BUNDLE_FILES[@]}" "$SCRIPT_PATH" "${files[@]}" | sha256sum | cut -d' ' -f1
}

# --- Host units ------------------------------------------------------------------------------------------------------

# True on a host that runs systemd (the Oracle host); false on Unraid.
has_systemd() { command -v systemctl >/dev/null 2>&1 && [[ -d "$SYSTEMD_RUN_DIR" ]]; }

# Prints a unit as this host should have it: the service's ExecStart runs this host's own copy of the script.
render_unit() {
  local unit="$1" source="$UNIT_SOURCE_DIR/$1" line found=0
  # systemd splits ExecStart on spaces and reads % as a specifier, so the script must live at a plain path.
  [[ "$SCRIPT_PATH" =~ ^/[A-Za-z0-9._/-]+$ ]] || die "$SCRIPT_PATH cannot go in a systemd unit (spaces, '%' and other special characters are not allowed); install the host files under a plain path such as /opt/prizecheck-prod/bin"
  [[ -f "$source" ]] || die "Missing $source; install it with the other host files ($GUIDE, 'Updating the host files')"
  if [[ "$unit" == *.timer ]]; then
    # The times of the staging-clone timers are settings, so the public unit files carry placeholders. An absent time renders as
    # 00:00; that timer is disabled then (staging_settings_problem requires the time for a timer that is on).
    while IFS= read -r line || [[ -n "$line" ]]; do
      line="${line//@STAGING_EXPORT_AT@/${STAGING_EXPORT_AT:-00:00}}"
      line="${line//@STAGING_CLONE_AT@/${STAGING_CLONE_AT:-00:00}}"
      [[ ! "$line" =~ @[A-Za-z0-9_]+@ ]] || die "$source has a placeholder this script does not know"
      printf '%s\n' "$line"
    done < "$source"
    return
  fi
  if [[ "$unit" != *.service ]]; then
    cat "$source"
    return
  fi
  local prefix='ExecStart=/bin/bash /opt/prizecheck-prod/bin/prizecheck-deploy.sh '
  while IFS= read -r line || [[ -n "$line" ]]; do
    if [[ "$line" == "$prefix"* ]]; then
      line="ExecStart=/bin/bash $SCRIPT_PATH ${line#"$prefix"}"
      found=1
    fi
    printf '%s\n' "$line"
  done < "$source"
  (( found )) || die "$source has no ExecStart line to render"
}

# Renders UNIT into $SNAP_DIR/units once per run and sets PREPARED_UNIT to that file; returns 1 when it cannot be rendered. The render
# runs in a subshell, so its die ends only the render. With a second argument (loud) the reason is shown; otherwise it is dropped,
# for the readers that only compare (readiness, check-config, deploy).
prepared_unit() {
  [[ -n "$SNAP_DIR" ]] || return 1
  PREPARED_UNIT="$SNAP_DIR/units/$1"
  [[ ! -f "$PREPARED_UNIT" ]] || return 0
  mkdir -p -- "$SNAP_DIR/units" || return 1
  if [[ -n "${2:-}" ]]; then
    ( render_unit "$1" > "$PREPARED_UNIT" ) || { rm -f -- "$PREPARED_UNIT"; return 1; }
  else
    ( render_unit "$1" > "$PREPARED_UNIT" ) 2>/dev/null || { rm -f -- "$PREPARED_UNIT"; return 1; }
  fi
}

unit_installed_current() {
  [[ -f "$SYSTEMD_UNIT_DIR/$1" && ! -L "$SYSTEMD_UNIT_DIR/$1" ]] && prepared_unit "$1" && cmp -s "$PREPARED_UNIT" "$SYSTEMD_UNIT_DIR/$1"
}

# Everything install_host_units would refuse, found before setup writes anything: the sources exist and render, the unit directory
# and each destination are absent or what a unit file is (not a directory or a symlink). The rendered files stay in $SNAP_DIR/units.
# Does nothing without systemd.
prepare_host_units() {
  has_systemd || return 0
  local unit dest
  for unit in "${HOST_UNITS[@]}"; do
    [[ -f "$UNIT_SOURCE_DIR/$unit" ]] || die "Missing $UNIT_SOURCE_DIR/$unit; install the host units with the other host files ($GUIDE, 'Updating the host files') and run setup again"
  done
  for unit in "${HOST_UNITS[@]}"; do
    prepared_unit "$unit" loud || die "Could not render $unit"
  done
  if [[ -L "$SYSTEMD_UNIT_DIR" ]] || [[ -e "$SYSTEMD_UNIT_DIR" && ! -d "$SYSTEMD_UNIT_DIR" ]]; then
    die "$SYSTEMD_UNIT_DIR must be a directory, not a symlink or a file"
  fi
  for unit in "${HOST_UNITS[@]}"; do
    dest="$SYSTEMD_UNIT_DIR/$unit"
    if [[ -L "$dest" ]] || [[ -e "$dest" && ! -f "$dest" ]]; then
      die "$dest is a directory or a symlink; remove it and run setup again"
    fi
  done
}

# The timers this host runs, one name per line, from the env snapshot alone:
#   prod: refresh and backup, plus clone-export when STAGING_EXPORT and STAGING_EXPORT_TIMER are on
#   dev, STAGING_CLONE off: refresh and backup
#   dev, STAGING_CLONE on: clone-prune, plus clone-import when STAGING_CLONE_TIMER is on, plus backup when Riftbound is on
#     (its data is in no clone, so nothing else could bring it back)
#   any host: riftbound-refresh when PRIZECHECK_RIFTBOUND is on (validate_config allows that on dev only) and RIFTBOUND_REFRESH is not off
# Every other timer is disabled by install_host_units and reported by host_units_problem when it is enabled.
selected_timers() {
  if [[ "$ENVIRONMENT" == prod ]]; then
    printf '%s\n' "$REFRESH_TIMER" "$BACKUP_TIMER"
    if [[ "$STAGING_EXPORT" == on && "$STAGING_EXPORT_TIMER" == on ]]; then printf '%s\n' "$CLONE_EXPORT_TIMER"; fi
  elif [[ "$STAGING_CLONE" == on ]]; then
    printf '%s\n' "$CLONE_PRUNE_TIMER"
    if [[ "$STAGING_CLONE_TIMER" == on ]]; then printf '%s\n' "$CLONE_IMPORT_TIMER"; fi
    if [[ "$RIFTBOUND" == on ]]; then printf '%s\n' "$BACKUP_TIMER"; fi
  else
    printf '%s\n' "$REFRESH_TIMER" "$BACKUP_TIMER"
  fi
  if [[ "$RIFTBOUND" == on && "$RIFTBOUND_REFRESH" == on ]]; then printf '%s\n' "$RIFTBOUND_REFRESH_TIMER"; fi
}
timer_selected() { selected_timers | grep -qxF -- "$1"; }

# The commands for a host without systemd (Unraid), where the operator schedules the jobs in the User Scripts plugin: only the
# entries this host's settings select. The times of the clone jobs are in the private runbook, not here.
print_user_scripts() {
  local timer
  log "No systemd on this host; installing no units. Add these entries in the User Scripts plugin (custom schedules; Unraid reads them in the server's time zone):"
  for timer in $(selected_timers); do
    log "  $(user_script_entry "$timer")"
  done
}

# What one timer's User Scripts entry says (no timestamp), for setup's log and the readiness report alike.
user_script_entry() {
  case "$1" in
    "$REFRESH_TIMER") printf "daily catalog refresh, schedule '0 4 * * *':  bash %s catalog-refresh" "$SCRIPT_PATH" ;;
    "$BACKUP_TIMER") printf "nightly backup, schedule '17 3 * * *':        bash %s backup" "$SCRIPT_PATH" ;;
    "$CLONE_PRUNE_TIMER") printf 'clone prune, daily at the time in your private runbook:  bash %s clone-prune' "$SCRIPT_PATH" ;;
    "$CLONE_IMPORT_TIMER") printf 'clone import, at the time in your private runbook:       bash %s clone-import' "$SCRIPT_PATH" ;;
    "$CLONE_EXPORT_TIMER") printf 'clone export, at the time in your private runbook:       bash %s clone-export' "$SCRIPT_PATH" ;;
    "$RIFTBOUND_REFRESH_TIMER") printf "daily Riftbound card load, schedule '0 5 * * *':  bash %s riftbound-refresh" "$SCRIPT_PATH" ;;
  esac
}

timer_label() {
  case "$1" in
    "$REFRESH_TIMER") printf 'catalog refresh' ;;
    "$BACKUP_TIMER") printf 'backup' ;;
    "$CLONE_EXPORT_TIMER") printf 'clone export' ;;
    "$CLONE_IMPORT_TIMER") printf 'clone import' ;;
    "$CLONE_PRUNE_TIMER") printf 'clone prune' ;;
    "$RIFTBOUND_REFRESH_TIMER") printf 'Riftbound card load' ;;
  esac
}

install_host_units() {
  if ! has_systemd; then
    print_user_scripts
    return 0
  fi
  local unit
  # Setup has rendered and checked everything (prepare_host_units); this only installs the rendered files.
  for unit in "${HOST_UNITS[@]}"; do
    prepared_unit "$unit" loud || die "Could not render $unit"
  done
  mkdir -p "$SYSTEMD_UNIT_DIR"
  local changed=0 tmp timer
  for unit in "${HOST_UNITS[@]}"; do
    if unit_installed_current "$unit"; then
      continue
    fi
    # mv would move the new file INTO a directory, or write through a symlink, at the destination: neither is a unit this script made.
    if [[ -d "$SYSTEMD_UNIT_DIR/$unit" || -L "$SYSTEMD_UNIT_DIR/$unit" ]]; then
      die "$SYSTEMD_UNIT_DIR/$unit is a directory or a symlink; remove it and run setup again"
    fi
    tmp="$(mktemp "$SYSTEMD_UNIT_DIR/.$unit.XXXXXX")"
    cat -- "$SNAP_DIR/units/$unit" > "$tmp" || { rm -f "$tmp"; die "Could not write $unit"; }
    chmod 0644 "$tmp"
    mv -f -- "$tmp" "$SYSTEMD_UNIT_DIR/$unit" || { rm -f "$tmp"; die "Could not install $unit"; }
    log "Installed $SYSTEMD_UNIT_DIR/$unit"
    changed=1
  done
  if (( changed )); then
    systemctl daemon-reload || die "systemctl daemon-reload failed"
  fi
  for timer in "${HOST_TIMERS[@]}"; do
    if timer_selected "$timer"; then
      systemctl enable --now "$timer" || die "Could not enable $timer"
      if (( changed )); then
        log "Timer installed and enabled ($timer)"
      else
        log "Timer already installed; enabled ($timer)"
      fi
    else
      systemctl disable --now "$timer" || die "Could not disable $timer"
      log "Timer disabled: this host's settings do not select it ($timer)"
    fi
  done
  # The timer replaces the hand-made cron entry; leaving both would back up twice.
  if [[ -e "$CRON_BACKUP_FILE" || -L "$CRON_BACKUP_FILE" ]]; then
    rm -f -- "$CRON_BACKUP_FILE" || die "Could not remove $CRON_BACKUP_FILE"
    log "Removed $CRON_BACKUP_FILE: $BACKUP_TIMER runs the nightly backup now"
  fi
}

# On a systemd host the installed units must be the rendered bin/ copies and the timers enabled. Prints the first problem
# and returns 1 (never dies, so a deploy can warn); returns 0 when all is well or the host has no systemd.
host_units_problem() {
  has_systemd || return 0
  local unit timer
  staging_settings_problem || { printf '%s\n' "$STAGING_PROBLEM"; return 1; }
  for unit in "${HOST_UNITS[@]}"; do
    unit_installed_current "$unit" || { printf '%s\n' "$SYSTEMD_UNIT_DIR/$unit is missing or differs from the host file; run '$SCRIPT_PATH setup'"; return 1; }
  done
  for timer in "${HOST_TIMERS[@]}"; do
    if timer_selected "$timer"; then
      systemctl is-enabled --quiet "$timer" || { printf '%s\n' "$timer is not enabled; run '$SCRIPT_PATH setup'"; return 1; }
    elif systemctl is-enabled --quiet "$timer"; then
      printf '%s\n' "$timer is enabled but this host's settings do not select it; run '$SCRIPT_PATH setup'"; return 1
    fi
  done
}

check_host_units() {
  local problem
  problem="$(host_units_problem)" || die "$problem"
}

# --- Registry -----------------------------------------------------------------------------------------------------------

# A token on stdin (from CI) logs in to a throwaway config that is deleted on exit. Sets PULL_DOCKER_CONFIG, which
# only the pull uses: exporting DOCKER_CONFIG globally can hide a Compose plugin installed under ~/.docker.
PULL_DOCKER_CONFIG=""
registry_login_from_stdin() {
  local user="" token=""
  if [[ ! -t 0 ]]; then
    IFS=' ' read -r -t 10 user token || true
  fi
  if [[ -n "$user" && -n "$token" ]]; then
    TEMP_DOCKER_CONFIG="$(mktemp -d)"
    PULL_DOCKER_CONFIG="$TEMP_DOCKER_CONFIG"
    link_cli_plugins "$TEMP_DOCKER_CONFIG"
    printf '%s' "$token" | run_docker --docker-config "$TEMP_DOCKER_CONFIG" -- login ghcr.io -u "$user" --password-stdin >/dev/null \
      || die "GHCR login failed"
  elif [[ -f "$PERSISTENT_DOCKER_CONFIG/config.json" ]]; then
    PULL_DOCKER_CONFIG="$PERSISTENT_DOCKER_CONFIG"
    link_cli_plugins "$PERSISTENT_DOCKER_CONFIG"
  fi
}

# Docker looks for CLI plugins under $DOCKER_CONFIG/cli-plugins; keep a Compose plugin installed in ~/.docker visible.
link_cli_plugins() {
  if [[ -d "$HOME/.docker/cli-plugins" && ! -e "$1/cli-plugins" ]]; then
    ln -s "$HOME/.docker/cli-plugins" "$1/cli-plugins"
  fi
}

pull_images() {
  if [[ -n "$PULL_DOCKER_CONFIG" ]]; then
    compose_raw owner-only --docker-config "$PULL_DOCKER_CONFIG" -- pull --quiet "${PULL_SERVICES[@]}"
  else
    compose pull --quiet "${PULL_SERVICES[@]}"
  fi
}

# --- Database and storage -----------------------------------------------------------------------------------------------

# First line "schema" or "empty" (does the database already hold this app?), then the release's migration files that
# the database has not applied.
# Runs only in the release being deployed (compose uses its image tag), which always ships migration_tracks.py; the smoke
# check below also runs in older releases and cannot assume it.
# `migration_state riftbound-tools` answers for Riftbound's database: only Riftbound's containers have RIFTBOUND_DATABASE_URL
# and no DATABASE_URL.
migration_state() { migration_state_py | compose run --rm --no-deps -T "${1:-tools}" -; }
migration_state_py() {
  cat <<'PY'
import os
import sys
from pathlib import Path
import psycopg
# The Pokémon entry names this database's tracks (IM-12); the ledger holds each file under its track-qualified name.
sys.dont_write_bytecode = True
sys.path.insert(0, '/app/scripts')
import migration_tracks
if 'DATABASE_URL' in os.environ:
    import migrate as entry
    url = os.environ['DATABASE_URL']
else:
    import migrate_riftbound as entry
    url = os.environ['RIFTBOUND_DATABASE_URL']
files = [name for name, _ in migration_tracks.planned(Path('/app/migrations'), entry.TRACKS)]
with psycopg.connect(url, connect_timeout=10) as conn:
    exists = conn.execute("SELECT to_regclass('public.schema_migration') IS NOT NULL").fetchone()[0]
    applied = {r[0] for r in conn.execute('SELECT name FROM schema_migration')} if exists else set()
print('schema' if exists else 'empty')
for name in files:
    if name not in applied:
        print(name)
PY
}

# backup_database <label> <retention group>: pre-deploy and manual dumps are retained separately.
backup_database() {
  local label="$1" target
  target="$BACKUP_DIR/$(date -u +%Y%m%dT%H%M%SZ)-$label.dump"
  log "Backing up PostgreSQL to $target"
  if ! compose exec -T db pg_dump -U prizecheck -d prizecheck -Fc > "$target.partial"; then
    rm -f -- "$target.partial"
    die "Database backup failed"
  fi
  mv -f -- "$target.partial" "$target"
  prune_backups "*-$2.dump"
}

# prune_backups PATTERN [DIR]: keeps the newest $KEEP_BACKUPS files matching a pattern in $BACKUP_DIR (or DIR).
prune_backups() {
  find "${2:-$BACKUP_DIR}" -maxdepth 1 -name "$1" -printf '%T@ %p\n' | sort -rn | tail -n +$((KEEP_BACKUPS + 1)) \
    | cut -d' ' -f2- | while IFS= read -r old; do rm -f -- "$old"; done
}

store_initialized() {
  [[ -f "$DATA_DIR/$PRIZECHECK_PUBLIC_DIR/current.json" && -f "$DATA_DIR/$PRIZECHECK_PUBLIC_DIR/records/current.json" ]]
}

# --- Health -------------------------------------------------------------------------------------------------------------

http_status() {
  curl -sS -o /dev/null -w '%{http_code}' --max-time 10 --noproxy '*' "http://$WEB_BIND:$WEB_PORT$1" || true
}

# Same checks as scripts/release.py smoke, plus schema and image identity, all over the host's loopback.
smoke() {
  local commit="$1" route actual service image
  for _ in $(seq 1 12); do
    [[ "$(http_status /api/health)" == "200" ]] && break
    sleep 5
  done
  # shellcheck disable=SC2086 # "route status" pairs
  for route in "/api/health 200" "/api/locations 401" "/api/public/decks/unknown-smoke-token 404"; do
    set -- $route
    actual="$(http_status "$1")"
    if [[ "$actual" != "$2" ]]; then
      log "Smoke: GET $1 returned $actual, expected $2"; return 1
    fi
  done
  local served bundled asset
  served="$(curl -sS --max-time 10 --noproxy '*' "http://$WEB_BIND:$WEB_PORT/")" || { log "Smoke: index unavailable"; return 1; }
  bundled="$(compose exec -T web cat /usr/share/nginx/html/index.html)" || { log "Smoke: cannot read bundled index"; return 1; }
  [[ "$served" == "$bundled" ]] || { log "Smoke: served index differs from the release image"; return 1; }
  local assets
  assets="$(grep -oE '(src|href)="/assets/[^" ]+"' <<<"$served" | sed -E 's/^(src|href)="//; s/"$//' || true)"
  [[ -n "$assets" ]] || { log "Smoke: built assets missing from index"; return 1; }
  while IFS= read -r asset; do
    actual="$(http_status "$asset")"
    [[ "$actual" == "200" ]] || { log "Smoke: $asset returned $actual"; return 1; }
  done <<<"$assets"
  # The API container itself reaches PostgreSQL and sees every migration its release ships.
  compose exec -T api python - <<'PY' || { log "Smoke: API database/schema check failed"; return 1; }
import os, sys
from pathlib import Path
import psycopg
sys.dont_write_bytecode = True
# This runs in whichever release is being started, including the previous one on a rollback or a restore. An image from
# before migration tracks has no migration_tracks.py, and its migrate.py migrates when imported: never import it, and
# keep the flat root glob that image always had.
scripts = Path('/app/scripts')
if (scripts / 'migration_tracks.py').exists():
    sys.path.insert(0, str(scripts))
    import migrate, migration_tracks
    files = {name for name, _ in migration_tracks.planned(Path('/app/migrations'), migrate.TRACKS)}
else:
    files = {p.name for p in Path('/app/migrations').glob('*.sql')}
with psycopg.connect(os.environ['DATABASE_URL'], connect_timeout=5) as conn:
    applied = {r[0] for r in conn.execute('SELECT name FROM schema_migration')}
sys.exit(0 if files <= applied else 1)
PY
  # Modules only the detached catalog import and the price import job load; /api/health never imports them.
  compose exec -T api python -c 'import app.games.pokemon.catalog.catalog, app.catalog_import, app.games.pokemon.prices.price_import, app.games.pokemon.catalog.rule_rollout' \
    || { log "Smoke: API background-job modules fail to import"; return 1; }
  for service in "${APP_SERVICES[@]}"; do
    image="$(run_docker -- inspect --format '{{.Config.Image}}' "$(compose ps -q "$service")" 2>/dev/null || true)"
    [[ "$image" == *":$commit" ]] || { log "Smoke: $service runs '$image', expected tag $commit"; return 1; }
  done
}

# The catalog refresh runs its price import, check, scanner index and record calls as one-off containers labelled
# prizecheck.job=catalog-refresh. The check's pull is a child of its container, so `compose stop` of the app services does not
# reach it: a deploy or rollback stops these first, or the importer could race the migrations or promote old code into a
# new schema. The interrupted run is reconciled as failed by the next dispatch and counts toward the check's pause.
CATALOG_REFRESH_LABEL="prizecheck.job=catalog-refresh"
stop_catalog_refresh_jobs() {
  local ids filter=(--filter "label=$CATALOG_REFRESH_LABEL" --filter "label=com.docker.compose.project=$SNAP_PROJECT") stop_ids=()
  if ! ids="$(run_docker -- ps -q "${filter[@]}" 2>/dev/null </dev/null)"; then
    log "Warning: could not list catalog refresh containers (listing them failed); any running refresh is not stopped"
    return 0
  fi
  [[ -n "$ids" ]] || return 0
  read -r -a stop_ids <<<"$(tr '\n' ' ' <<<"$ids")"
  log "Stopping catalog refresh containers before the release changes: ${stop_ids[*]}"
  run_docker -- stop "${stop_ids[@]}" >/dev/null || log "Warning: could not stop every catalog refresh container"
}

# Starts the application services on a release and checks them. Does not touch state files.
start_release() {
  local commit="$1"
  PRIZECHECK_IMAGE_TAG="$commit"
  resolve_signup_mode
  compose up -d --wait --wait-timeout 240 --remove-orphans "${APP_SERVICES[@]}" || { log "Services did not become healthy"; return 1; }
  # Other releases' published proofs are needed only until the new gateway is up.
  prune_signup_snapshots "$commit"
  smoke "$commit"
}

restore_release() {
  local commit="$1"
  if [[ -z "$commit" ]]; then
    log "No previous release; stopping application services"
    compose stop "${APP_SERVICES[@]}" || true
    return 1
  fi
  log "Restoring release $commit (database migrations are not reversed)"
  if start_release "$commit"; then
    log "Release $commit restored and healthy"
  else
    log "Restored release $commit is NOT healthy; operator attention required"
    return 1
  fi
}

# Stops every container of this Compose project that serves or uses a dataset (web, auth, api and one-off containers; not the
# database) and confirms with `docker inspect` that none is running. A container that no longer exists counts as stopped;
# a failed listing, a failed stop, or an inspect that cannot show a container gone or stopped is a failure. Returns 1 with
# the reason logged; never dies, so its caller decides what a failure costs.
stop_and_confirm() {
  local project="$SNAP_PROJECT" listing id service oneoff ids=() out rc
  if ! listing="$(run_docker -- ps --filter "label=com.docker.compose.project=$project" \
    --format '{{.ID}} {{.Label "com.docker.compose.service"}} {{.Label "com.docker.compose.oneoff"}}' 2>/dev/null </dev/null)"; then
    log "Could not list the containers of project $project"; return 1
  fi
  while read -r id service oneoff; do
    [[ -n "$id" ]] || continue
    case "$service" in
      web|auth|api) ids+=("$id") ;;
      riftbound-tools) ;;   # a card load uses no dataset
      *) [[ "$oneoff" == True ]] && ids+=("$id") ;;
    esac
  done <<<"$listing"
  if (( ${#ids[@]} )); then
    log "Stopping ${#ids[@]} container(s) before the dataset can change"
    run_docker -- stop "${ids[@]}" >/dev/null </dev/null || { log "Could not stop every container"; return 1; }
  fi
  for id in ${ids[@]+"${ids[@]}"}; do
    rc=0
    out="$(run_docker -- inspect --format '{{.State.Running}}' "$id" 2>&1 </dev/null)" || rc=$?
    if [[ "$rc" == 0 && "$out" == false ]]; then
      continue
    elif [[ "$rc" != 0 && "$out" == *"No such"* ]]; then
      continue
    fi
    log "Could not confirm that container $id has stopped"; return 1
  done
}

# --- Export role and fence ------------------------------------------------------------------------------------------------
#
# Production's clone-export (docs/deployment-oracle.md, "Exporting a sanitized copy for dev") logs in as one role, only while an
# export runs. Every deploy and rollback, on both hosts and whatever the STAGING_* settings say, first closes that door: the
# role cannot log in, its sessions are gone and its container is stopped, before anything else changes.
EXPORT_ROLE=prizecheck_export
EXPORT_LABEL="prizecheck.job=clone-export"
EXPORT_FENCE_FAILED="the export fence failed; nothing was changed"
DB_INT=""

# The only way this script talks SQL to PostgreSQL: the statements come on stdin (never in an argv), against the `postgres`
# database, which no dataset binds. Roles and pg_stat_activity are cluster-wide. Returns psql's status.
db_sql() {
  compose exec -T db psql -X -q -At -v ON_ERROR_STOP=1 -U prizecheck -d postgres
}

# db_int SQL: runs one statement; DB_INT is its output, which must be exactly a whole number, else it returns 1.
db_int() {
  local out
  out="$(db_sql <<<"$1" 2>/dev/null)" || return 1
  [[ "$out" =~ ^[0-9]+$ ]] || return 1
  DB_INT="$out"
}

export_session_count() {
  db_int "SELECT count(*) FROM pg_stat_activity WHERE usesysid = (SELECT oid FROM pg_roles WHERE rolname='$EXPORT_ROLE');"
}
export_terminate() {
  db_int "SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE usesysid = (SELECT oid FROM pg_roles WHERE rolname='$EXPORT_ROLE');"
}
# At most 20 counts, 0.5 s apart (iterations, not seconds): 0 when no session of the role is left, 1 when one will not end,
# 2 when a query failed.
export_drain() {
  local i
  for i in $(seq 1 20); do
    export_session_count || return 2
    [[ "$DB_INT" != 0 ]] || return 0
    export_terminate || return 2
    sleep 0.5
  done
  return 1
}

# set_bound [SECS|--budget]: BOUND is the --timeout option for one docker call: none, a fixed number of seconds, or what the export
# close budget has left (close_slot). Returns 1 when the budget has no time left. Never call it inside $(...): the once-only
# "ran out" flag would be lost with the subshell.
set_bound() {
  BOUND=()
  case "${1:-}" in
    "") ;;
    --budget) close_slot 30 5 || return 1; BOUND=(--timeout "$CLOSE_SLOT") ;;
    *) BOUND=(--timeout "$1") ;;
  esac
}

# confirm_stopped ID [SECS|--budget]: 0 when `docker inspect` shows the container stopped or gone; a failed inspect is not a confirmation.
confirm_stopped() {
  local out rc=0
  set_bound "${2:-}" || return 1
  out="$(run_docker ${BOUND[@]+"${BOUND[@]}"} -- inspect --format '{{.State.Running}}' "$1" 2>&1 </dev/null)" || rc=$?
  if [[ "$rc" == 0 && "$out" == false ]]; then
    return 0
  elif [[ "$rc" != 0 && "$out" == *"No such"* ]]; then
    return 0
  fi
  return 1
}

# Stops every running container of this project with the label LABEL and confirms each with `docker inspect`; none, or one that
# no longer exists, is fine. A failed listing, stop or confirmation returns 1 with the reason logged.
stop_labelled_and_confirm() {
  local label="$1" ids id stop_ids=()
  set_bound "${2:-}" || { log "Could not list the containers labelled $label"; return 1; }
  if ! ids="$(run_docker ${BOUND[@]+"${BOUND[@]}"} -- ps -q --filter "label=$label" --filter "label=com.docker.compose.project=$SNAP_PROJECT" 2>/dev/null </dev/null)"; then
    log "Could not list the containers labelled $label"; return 1
  fi
  [[ -n "$ids" ]] || return 0
  read -r -a stop_ids <<<"$(tr '\n' ' ' <<<"$ids")"
  log "Stopping the containers labelled $label: ${stop_ids[*]}"
  set_bound "${2:-}" || { log "Could not stop every container labelled $label"; return 1; }
  run_docker ${BOUND[@]+"${BOUND[@]}"} -- stop "${stop_ids[@]}" >/dev/null </dev/null || { log "Could not stop every container labelled $label"; return 1; }
  for id in "${stop_ids[@]}"; do
    confirm_stopped "$id" "${2:-}" || { log "Could not confirm that container $id has stopped"; return 1; }
  done
}

# The fence (design: "Export (production, read-only)"). Any failed query, or an answer that is not the expected integer, is a failed
# deploy; it never counts as a missing role. The call that sets NOLOGIN is its own psql call, so it is committed before anything
# else: no new session can authenticate after it, one that authenticated just before belongs to an already running container, and
# the labelled stop below ends that container. The only way to start one is clone-export under deploy.lock, which the caller holds.
export_fence() {
  local rc=0
  db_int "SELECT count(*) FROM pg_roles WHERE rolname='$EXPORT_ROLE';" || die "$EXPORT_FENCE_FAILED"
  if [[ "$DB_INT" == 0 ]]; then
    log "No export role; nothing to fence"
    return 0
  fi
  [[ "$DB_INT" == 1 ]] || die "$EXPORT_FENCE_FAILED"
  db_sql <<<"ALTER ROLE $EXPORT_ROLE NOLOGIN PASSWORD NULL VALID UNTIL '-infinity';" >/dev/null 2>&1 || die "$EXPORT_FENCE_FAILED"
  export_terminate || die "$EXPORT_FENCE_FAILED"
  export_drain || rc=$?
  case "$rc" in
    0) ;;
    1) die "export sessions did not end within 10 s; nothing was changed" ;;
    *) die "$EXPORT_FENCE_FAILED" ;;
  esac
  stop_labelled_and_confirm "$EXPORT_LABEL" || die "$EXPORT_FENCE_FAILED"
  export_session_count || die "$EXPORT_FENCE_FAILED"
  [[ "$DB_INT" == 0 ]] || die "export sessions did not end within 10 s; nothing was changed"
  log "The export role is closed: no login, no session, no export container"
}

# HUP is ignored for the whole run under --ssh-gate (a dropped session must not end a deploy); TERM and INT are default.
restore_signal_traps() {
  trap - TERM INT
  if [[ "${HUP_IGNORED:-0}" == 1 ]]; then trap '' HUP; else trap - HUP; fi
}

# Removes the closed marker, which only a release that has passed its checks may do, and disarms the cleanup only once the
# marker is confirmed gone: if it cannot be removed the run dies armed, and cleanup stops the application again.
clear_marker() {
  # Removing the marker and disarming are one step: a signal that arrived between them would stop a healthy application that no
  # longer has a marker. The signals are held off for the step (and discarded, as the run is about to finish anyway).
  trap '' TERM INT HUP
  rm -f -- "$CLOSED_MARKER" 2>/dev/null || true
  if marker_present; then
    restore_signal_traps
    die "Could not remove $CLOSED_MARKER; the application is stopped again and the marker stays"
  fi
  MARKED_RUN=0
  restore_signal_traps
  log "Removed the closed marker: the recorded dataset serves again"
}

# With the closed marker present: stops everything, then starts the pair state/dataset names with the release in
# state/current, and removes the marker only when that release passes its checks. Without the marker it does nothing. The
# caller holds deploy.lock and dataset.lock exclusively and has bound the dataset. A failure keeps the marker.
recover_dataset() {
  if ! marker_present; then
    log "No closed marker; nothing to recover"
    return 0
  fi
  log "Recovering: the closed marker is present (recorded dataset: $DATASET_ID)"
  dataset_guard "$DATASET_ID"
  # From here until clear_marker has confirmed the marker gone, any exit stops and confirms the application again (cleanup)
  # and keeps the marker.
  MARKED_RUN=1
  stop_and_confirm || die "Could not stop and confirm every container; the closed marker stays"
  restore_release "$(read_state current)" || die "The recorded dataset $DATASET_ID did not start; the closed marker stays"
  clear_marker
}

# A deploy or rollback that began with the marker present must not serve a pair the marker calls unsafe, so when it fails
# it leaves the application stopped instead of restarting the previous release.
restore_unless_marked() {
  if [[ "$MARKED_RUN" == 1 ]]; then
    log "The closed marker stays and the application stays stopped; the previous release is not restarted"
    compose stop "${APP_SERVICES[@]}" || true
    return 0
  fi
  restore_release "$1"
}

prune_images() {
  local keep_current keep_previous keep_riftbound ref
  keep_current="$(read_state current)"; keep_previous="$(read_state previous)"
  # Riftbound can still be on an older release than Pokémon's two.
  keep_riftbound="$(read_state riftbound-current)"
  run_docker -- image ls --format '{{.Repository}}:{{.Tag}}' \
    | grep -E "^$REGISTRY/prizecheck-(api|auth|web):[0-9a-f]{40}$" \
    | while IFS= read -r ref; do
        case "$ref" in
          *":$keep_current"|*":$keep_previous"|"$REGISTRY/prizecheck-api:$keep_riftbound") ;;
          *) run_docker -- image rm "$ref" >/dev/null 2>&1 || true ;;
        esac
      done
}

# --- Riftbound (dev only) -----------------------------------------------------------------------------------------------
#
# With PRIZECHECK_RIFTBOUND=on, compose.riftbound.yml adds Riftbound's API, a one-off tools service and the gateway's settings.
# Riftbound has its own role, database and dumps in this stack's PostgreSQL. No dataset command reads or changes them.
# state/riftbound-current is the last release Riftbound passed its checks on: it is where a failed one goes back to.
RIFTBOUND_ROLE=prizecheck_riftbound
RIFTBOUND_DB=prizecheck_riftbound
RIFTBOUND_SCRATCH_DB=prizecheck_riftbound_restore
RIFTBOUND_LABEL="prizecheck.job=riftbound"
RIFTBOUND_BACKUP_DIR="$BACKUP_DIR/riftbound"
POKEMON_DB_PATTERN='^prizecheck(_c[0-9]{8}t[0-9]{6})?$'

# The rendered model with Riftbound on: each game's key, database and public folder reach only that game's containers (the keys
# also reach the gateway), and Riftbound's containers mount nothing but their public folder. Sets DATASET_PROBLEM like
# rendered_model_problem, which calls it.
riftbound_model_problem() {
  local service path volume
  for service in riftbound-api riftbound-tools; do
    [[ "$(model_get "services/$service/environment/RIFTBOUND_DATABASE_URL")" == "postgresql://$RIFTBOUND_ROLE:"*"@db:5432/$RIFTBOUND_DB" ]] \
      || { DATASET_PROBLEM="Compose does not give $service Riftbound's database; reinstall compose.riftbound.yml"; return 1; }
    volume="services/$service/volumes/0"
    [[ "$(model_get "services/$service/environment/RIFTBOUND_PUBLIC_DIR")" == "$RIFTBOUND_PUBLIC_TARGET" \
      && "$(model_get "$volume/type")" == bind && "$(model_get "$volume/source")" == "$DATA_DIR/riftbound-public" \
      && "$(model_get "$volume/target")" == "$RIFTBOUND_PUBLIC_TARGET" && "$(model_get "$volume/read_only")" != true ]] \
      || { DATASET_PROBLEM="Compose does not give $service Riftbound's public folder; reinstall compose.riftbound.yml"; return 1; }
  done
  for path in $(model_paths '^services/riftbound-[^/]+/(environment/(DATABASE_URL|INTERNAL_AUTH_SECRET|BETTER_AUTH_SECRET|PUBLIC_PROJECTION_[A-Z]+)$|volumes/|ports/|tmpfs/|configs/|secrets/|devices/)') \
    $(model_paths '^services/[^/]+/(environment/RIFTBOUND_|volumes_from/)'); do
    case "$path" in
      services/riftbound-api/environment/RIFTBOUND_*|services/riftbound-tools/environment/RIFTBOUND_DATABASE_URL) ;;
      services/riftbound-tools/environment/RIFTBOUND_PUBLIC_DIR) ;;
      services/riftbound-api/volumes/0/type|services/riftbound-api/volumes/0/source|services/riftbound-api/volumes/0/target) ;;
      services/riftbound-tools/volumes/0/type|services/riftbound-tools/volumes/0/source|services/riftbound-tools/volumes/0/target) ;;
      services/riftbound-api/volumes/0/bind/create_host_path|services/riftbound-tools/volumes/0/bind/create_host_path) ;;
      services/riftbound-api/tmpfs/0|services/riftbound-tools/tmpfs/0)
        [[ "$(model_get "$path")" == /tmp ]] \
          || { DATASET_PROBLEM="Compose renders $path, which that service must not have; reinstall compose.riftbound.yml"; return 1; } ;;
      services/auth/environment/RIFTBOUND_API_ORIGIN|services/auth/environment/RIFTBOUND_INTERNAL_AUTH_SECRET) ;;
      *) DATASET_PROBLEM="Compose renders $path, which that service must not have; reinstall compose.riftbound.yml"; return 1 ;;
    esac
  done
}

# True unless Riftbound is on and its public folder is missing: then 1 with RIFTBOUND_PROBLEM set. `setup` makes the folder, and
# Docker would make a missing one that belongs to root.
riftbound_folder_problem() {
  RIFTBOUND_PROBLEM=""
  [[ "$RIFTBOUND" == on ]] || return 0
  if [[ -L "$DATA_DIR/riftbound-public" || ! -d "$DATA_DIR/riftbound-public" ]]; then
    RIFTBOUND_PROBLEM="Riftbound's public folder $DATA_DIR/riftbound-public is missing; run '$SCRIPT_PATH setup'"
    return 1
  fi
}
riftbound_folder_check() { riftbound_folder_problem || die "$RIFTBOUND_PROBLEM. Nothing was changed"; }

# The restore marker, which riftbound-restore leaves before it swaps the databases. A backup can be older than a link that a
# collector took down since, so a release that has Riftbound's public folder script doesn't start while the marker is there:
# riftbound_public_steps first corrects the database from the public file, and that removes the marker.
riftbound_marker() { printf '%s' "$DATA_DIR/riftbound-public/restore-pending"; }
riftbound_restore_waiting() { [[ -e "$(riftbound_marker)" || -L "$(riftbound_marker)" ]]; }

# riftbound_mark_restore TEXT: Riftbound's containers can write to the folder, so a symlink they left there is not followed. The
# caller has stopped them.
riftbound_mark_restore() {
  local marker; marker="$(riftbound_marker)"
  if [[ -L "$marker" ]]; then rm -f -- "$marker" || return 1; fi
  replace_file "$marker" "$1" 644
}

# riftbound_unmark_restore TEXT: the databases were not swapped, so the marker goes, or is as the earlier restore left it.
riftbound_unmark_restore() {
  if [[ -n "$1" ]]; then riftbound_mark_restore "$1"; else rm -f -- "$(riftbound_marker)"; fi \
    || log "WARNING: could not take back $(riftbound_marker); the next start of Riftbound runs a restore's last steps, which is safe"
}

# scripts/riftbound_public_store.py in the release PRIZECHECK_IMAGE_TAG names.
riftbound_public_store() { compose run --rm --no-deps -T riftbound-tools /app/scripts/riftbound_public_store.py "$@" </dev/null; }

# Whether that release has the script: 0 yes, 3 no (an older release), 1 when its image can't be inspected.
riftbound_has_public_store() {
  local probe=0
  compose run --rm --no-deps -T riftbound-tools -c "import os, sys; sys.exit(0 if os.path.exists('/app/scripts/riftbound_public_store.py') else 3)" \
    </dev/null || probe=$?
  [[ "$probe" != 0 && "$probe" != 3 ]] || return "$probe"
  log "Could not inspect release $PRIZECHECK_IMAGE_TAG's image for Riftbound's public folder script (status $probe)"
  return 1
}

# Before each start of Riftbound: the last steps of a restore if one waits, then a fresh public card file. It never makes a
# missing current.json, which holds the Published Decks: that would hide a lost one.
riftbound_public_steps() {
  local probe=0
  riftbound_has_public_store || probe=$?
  if [[ "$probe" == 3 ]]; then
    log "Release $PRIZECHECK_IMAGE_TAG has no Riftbound publishing; its public files stay as they are"
    if riftbound_restore_waiting; then log "WARNING: a database restore's last steps still wait for a release that has them"; fi
    return 0
  fi
  [[ "$probe" == 0 ]] || return 1
  if riftbound_restore_waiting; then
    log "A database restore's last steps come before Riftbound can start"
    stop_labelled_and_confirm "$RIFTBOUND_LABEL" || return 1
    riftbound_public_store rebuild --after-restore || { log "The restore's last steps failed; Riftbound can't start until they pass"; return 1; }
  fi
  riftbound_public_store start || { log "Riftbound's public files are not ready"; return 1; }
}

# Everything riftbound-provision does, as one script that can be run again. $1 stands where the password's verifier goes.
riftbound_provision_sql() {
  cat <<EOF
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$RIFTBOUND_ROLE') THEN
    CREATE ROLE $RIFTBOUND_ROLE;
  END IF;
END \$\$;
ALTER ROLE $RIFTBOUND_ROLE LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS PASSWORD '$1';
SELECT 'CREATE DATABASE $RIFTBOUND_DB OWNER $RIFTBOUND_ROLE TEMPLATE template0 ENCODING ''UTF8'''
  WHERE NOT EXISTS (SELECT FROM pg_database WHERE datname = '$RIFTBOUND_DB') \\gexec
REVOKE ALL ON DATABASE $RIFTBOUND_DB FROM PUBLIC;
SELECT format('REVOKE CONNECT ON DATABASE %I FROM PUBLIC', datname)
  FROM pg_database WHERE datname ~ '$POKEMON_DB_PATTERN' \\gexec
EOF
}

# PostgreSQL lets every role connect to a new database, so each new Pokémon database is closed to Riftbound's role.
riftbound_keep_out() {
  [[ "$RIFTBOUND" == on ]] || return 0
  db_sql >/dev/null 2>&1 <<<"REVOKE CONNECT ON DATABASE \"$1\" FROM PUBLIC;"
}

# The role is a plain login, it owns its database and no Pokémon database lets it in.
riftbound_provisioned() {
  local out
  out="$(db_sql 2>/dev/null <<EOF
SELECT (SELECT count(*) FROM pg_roles r WHERE rolname = '$RIFTBOUND_ROLE' AND rolcanlogin
          AND NOT (rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
          AND NOT EXISTS (SELECT FROM pg_auth_members WHERE member = r.oid))
  || ' ' || (SELECT count(*) FROM pg_database WHERE datname = '$RIFTBOUND_DB' AND pg_get_userbyid(datdba) = '$RIFTBOUND_ROLE')
  || ' ' || (SELECT count(*) FROM pg_database WHERE datname ~ '$POKEMON_DB_PATTERN'
               AND has_database_privilege((SELECT oid FROM pg_roles WHERE rolname = '$RIFTBOUND_ROLE'), oid, 'CONNECT'));
EOF
)" && [[ "$out" == "1 1 0" ]] && return 0
  log "Riftbound's role or database is missing, or its role can reach a Pokémon database; run '$SCRIPT_PATH riftbound-provision --apply'"
  return 1
}

# riftbound_dump LABEL GROUP: a dump of Riftbound's database, named for the game. Kept by count, never by age: unlike a dev
# dataset, nothing else holds this data.
riftbound_dump() {
  local target head
  target="$RIFTBOUND_BACKUP_DIR/$(date -u +%Y%m%dT%H%M%SZ)-riftbound-$1.dump"
  mkdir -p -m 700 "$RIFTBOUND_BACKUP_DIR" || return 1
  head="$(db_sql_in "$RIFTBOUND_DB" 2>/dev/null <<<"SELECT max(name) FROM schema_migration WHERE name LIKE 'riftbound/%';")" \
    || { log "Could not read Riftbound's migration ledger; no dump was made"; return 1; }
  log "Backing up Riftbound (database $RIFTBOUND_DB, ledger head ${head:-none}) to $target"
  if ! compose exec -T db pg_dump -U prizecheck -d "$RIFTBOUND_DB" -Fc </dev/null > "$target.partial" || ! mv -f -- "$target.partial" "$target"; then
    rm -f -- "$target.partial"
    log "The Riftbound dump failed"; return 1
  fi
  prune_backups "*-riftbound-$2.dump" "$RIFTBOUND_BACKUP_DIR"
}

# The nightly dump, on any dataset. Nothing to do before Riftbound's first good release.
riftbound_backup() {
  [[ "$RIFTBOUND" == on && -n "$(read_state riftbound-current)" ]] || return 0
  local PRIZECHECK_IMAGE_TAG; PRIZECHECK_IMAGE_TAG="$(read_state riftbound-current)"
  riftbound_dump manual manual
}

# True when the dump's own migration ledger is Riftbound's. The dump says which game it is, so no file beside it can be lost.
dump_is_riftbound() {
  local ledger
  ledger="$(compose exec -T db pg_restore --data-only --table=schema_migration -f - < "$1" 2>/dev/null)" || return 1
  grep -q '^riftbound/' <<<"$ledger"
}

# Riftbound's database is current, its API reaches it, the gateway reaches the API, a link that doesn't exist is not found (a
# broken public folder answers 503), and a signed-out request is turned away.
riftbound_smoke() {
  local state status
  state="$(migration_state_py | compose exec -T riftbound-api python - 2>/dev/null)" || state=unreadable
  [[ "$state" == schema ]] || { log "Riftbound: its API cannot read its database, or migrations are pending"; return 1; }
  compose exec -T auth node -e "fetch(process.env.RIFTBOUND_API_ORIGIN+'/api/health').then(r=>process.exit(r.status===200?0:1),()=>process.exit(1))" </dev/null \
    || { log "Riftbound: the gateway cannot reach its API"; return 1; }
  compose exec -T auth node -e "fetch(process.env.RIFTBOUND_API_ORIGIN+'/api/public/decks/'+'A'.repeat(32)).then(r=>process.exit(r.status===404?0:1),()=>process.exit(1))" </dev/null \
    || { log "Riftbound: its API did not answer 404 for a public link that does not exist"; return 1; }
  status="$(http_status /api/riftbound/catalog/sets)"
  [[ "$status" == 401 ]] || { log "Riftbound: a signed-out request returned $status, expected 401"; return 1; }
}

# riftbound_start COMMIT [migrate]: Riftbound on that release. Called in conditions, where errexit is off: every step returns.
riftbound_start() {
  local PRIZECHECK_IMAGE_TAG="$1" state pending
  riftbound_provisioned || return 1
  if [[ "${2:-}" == migrate ]]; then
    state="$(migration_state riftbound-tools)" || { log "Could not read Riftbound's migration state"; return 1; }
    pending="$(tail -n +2 <<<"$state")"
    if [[ -n "$pending" ]]; then
      log "Riftbound's pending migrations: $(tr '\n' ' ' <<<"$pending")"
      stop_labelled_and_confirm "$RIFTBOUND_LABEL" || return 1
      if [[ "$(head -n 1 <<<"$state")" != empty ]]; then
        riftbound_dump "pre-${1:0:12}" "pre-*" || return 1
      fi
      compose run --rm --no-deps -T riftbound-tools /app/scripts/migrate_riftbound.py </dev/null \
        || { log "Riftbound's migration failed; no migration from this run was committed"; return 1; }
    fi
  fi
  riftbound_public_steps || return 1
  compose up -d --no-deps --wait --wait-timeout 120 riftbound-api || { log "Riftbound's API did not become healthy"; return 1; }
  riftbound_smoke
}

# riftbound_release COMMIT [migrate]: brings Riftbound to the release Pokémon is on, or stops it when the switch is off. It never
# touches a Pokémon container or database. Returns 1 when Riftbound is not on COMMIT afterwards.
riftbound_release() {
  local good; good="$(read_state riftbound-current)"
  if [[ "$RIFTBOUND" != on ]]; then
    [[ -n "$good" ]] || return 0
    stop_labelled_and_confirm "$RIFTBOUND_LABEL" || return 1
    rm -f -- "$STATE_DIR/riftbound-current" || return 1
    log "Riftbound is off. Its database $RIFTBOUND_DB and the dumps in $RIFTBOUND_BACKUP_DIR stay"
    return 0
  fi
  # Only a rollback gets here without the folder: the other commands refuse first.
  if ! riftbound_folder_problem; then
    log "WARNING: $RIFTBOUND_PROBLEM. Riftbound stays as it is"
    return 1
  fi
  log "Starting Riftbound on $1 (last good release: ${good:-none})"
  if riftbound_start "$1" "${2:-}"; then
    replace_file "$STATE_DIR/riftbound-current" "$1" || return 1
    log "Riftbound is serving on $1"
    return 0
  fi
  compose logs --no-color --tail 50 riftbound-api >&2 || true
  if [[ -n "$good" && "$good" != "$1" ]] && riftbound_start "$good"; then
    log "Riftbound went back to $good"
    return 1
  fi
  log "Riftbound stays stopped"
  compose stop riftbound-api || true
  return 1
}

# --- Commands -----------------------------------------------------------------------------------------------------------

# A deploy or rollback that finds the closed marker does not start the recorded pair first: it stops and confirms everything
# as recover does, runs as usual on the recorded dataset, and removes the marker once its own release has passed its
# checks and is recorded.
begin_marked_run() {
  if [[ "$ENVIRONMENT" == dev ]] && marker_present; then
    MARKED_RUN=1
    log "The closed marker is present: stopping everything before this release starts"
    stop_and_confirm || die "Could not stop and confirm every container; the closed marker stays"
  fi
}
finish_marked_run() {
  [[ "$MARKED_RUN" != 1 ]] || clear_marker
}

cmd_deploy() {
  local commit="${1:-}" expected_bundle="${2:-}"
  valid_commit "$commit" || die "deploy requires a full 40-character commit"
  [[ "$expected_bundle" =~ ^[0-9a-f]{64}$ ]] || die "deploy requires the 64-character bundle digest"
  load_config
  if [[ "$(bundle_digest)" != "$expected_bundle" ]]; then
    die "Host deployment files differ from commit $commit; reinstall ${BUNDLE_FILES[*]##*/}, prizecheck-deploy.sh and the host units ($GUIDE, 'Updating the host files')"
  fi
  riftbound_folder_check
  # The daily jobs must not stop quietly after a host-file update, but a stale timer is no reason to refuse a deploy.
  local unit_problem
  unit_problem="$(host_units_problem)" || log "WARNING: $unit_problem"
  take_lock
  take_dataset_after_deploy_lock
  dataset_guard "$DATASET_ID"
  prune_old_dumps || log "WARNING: the dump pruning failed"
  if ! clone_stale_problem; then log "WARNING: $CLONE_STALE_NOTE"; fi
  if ! riftbound_refresh_problem; then log "WARNING: $RIFTBOUND_REFRESH_NOTE"; fi
  begin_marked_run
  registry_login_from_stdin
  local current; current="$(read_state current)"
  log "Deploying $commit (current: ${current:-none})"
  PRIZECHECK_IMAGE_TAG="$commit"

  pull_images || die "Image pull failed"
  stop_catalog_refresh_jobs
  compose up -d --wait --wait-timeout 120 db || die "PostgreSQL did not become healthy"
  export_fence

  local state existing pending
  state="$(migration_state)" || die "Could not read migration state"
  existing="$(head -n 1 <<<"$state")"
  pending="$(tail -n +2 <<<"$state")"
  [[ "$existing" == schema || "$existing" == empty ]] || die "Unexpected migration state output"

  # Only a brand-new installation (empty database, empty store, nothing deployed) gets a fresh public store.
  local fresh_store=0
  if ! store_initialized; then
    if [[ -n "$current" || "$existing" == schema || -n "$(ls -A "$DATA_DIR/$PRIZECHECK_PUBLIC_DIR")" ]]; then
      die "Public projection store at $DATA_DIR/$PRIZECHECK_PUBLIC_DIR is missing or incomplete on an existing install; restore it (docs/public-projections.md). If this is a first install whose store initialization failed, run '$SCRIPT_PATH init-store $commit' on the host. Not deploying."
    fi
    fresh_store=1
  fi

  if [[ -n "$pending" ]]; then
    log "Pending migrations: $(tr '\n' ' ' <<<"$pending")"
    if [[ "$existing" == schema ]]; then
      if [[ "$DATASET_ID" == base ]]; then
        backup_database "pre-${commit:0:12}" "pre-*"
      else
        log "no pre-deploy dump of clone $DATASET_ID"
      fi
    fi
    # Stop the old release so it never serves against a half-migrated schema (see docs/operations/release.md, 026).
    compose stop "${APP_SERVICES[@]}" || true
    if ! compose run --rm --no-deps -T tools /app/scripts/migrate.py; then
      # scripts/migrate.py applies the whole pending batch in one transaction, so nothing from this run was committed.
      log "Migration failed; no migration from this run was committed"
      restore_unless_marked "$current" || true
      die "Deployment of $commit failed during migration"
    fi
  else
    log "No pending migrations"
  fi

  if [[ "$fresh_store" == 1 ]]; then
    log "New installation: initializing the public projection store"
    compose run --rm --no-deps -T tools /app/scripts/init_public_projection.py || die "Public store initialization failed"
  fi

  if ! start_release "$commit"; then
    log "Release $commit failed its health checks; rolling back"
    compose logs --no-color --tail 50 "${APP_SERVICES[@]}" >&2 || true
    # The new release may have applied newer catalog rules before it failed; hand back the ones $current knows, with the
    # new release's tool. The new release is broken, so a failure here is logged and the rollback goes on.
    if [[ -n "$current" && "$current" != "$commit" ]] && ! restore_rules "$commit" "$current"; then
      log "WARNING: restoring $current's catalog rules failed; Printings may show no_active_rule until the next release applies its rules"
    fi
    restore_unless_marked "$current" || true
    die "Deployment of $commit failed; see the log above"
  fi

  if [[ "$current" != "$commit" ]]; then
    if [[ -n "$current" ]]; then write_state previous "$current"; fi
    write_state current "$commit"
  fi
  finish_marked_run
  commit_signup_carry "$commit"
  log "Deployed $commit"
  # Bookkeeping after the release is recorded must not turn a successful deploy into a failed job.
  printf '%s deploy %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$commit" >> "$STATE_DIR/history.log" || true
  # Riftbound comes last, so nothing that goes wrong with it can undo or stop the release above.
  local riftbound_failed=0
  riftbound_release "$commit" migrate || riftbound_failed=1
  prune_images || true
  [[ "$riftbound_failed" == 0 ]] || die "Pokémon is deployed and serving on $commit, but Riftbound is not; see the log above, then run '$SCRIPT_PATH riftbound-apply'"
}

# restore_rules TOOL_RELEASE TARGET_RELEASE: make the catalog rules TARGET_RELEASE knows current again, with TOOL_RELEASE's
# tool (ADR 0021). The API stops first so TOOL_RELEASE cannot apply its newer rules again after the restore. A tool release
# that predates catalog rule rollout has no script; there is nothing to restore with then.
restore_rules() {
  local tool="$1" target="$2"
  PRIZECHECK_IMAGE_TAG="$tool" compose stop api || true
  # The probe exits 3 only when the script is missing; any other failure (docker, the image, Python) is a failed restore.
  local probe=0
  PRIZECHECK_IMAGE_TAG="$tool" compose run --rm --no-deps -T tools -c "import os, sys; sys.exit(0 if os.path.exists('/app/scripts/rule_rollout.py') else 3)" || probe=$?
  if [[ "$probe" == 3 ]]; then
    log "Release $tool predates catalog rule rollout; not restoring catalog rules"
    return 0
  elif [[ "$probe" != 0 ]]; then
    log "Could not inspect release $tool's image for its rule tool (status $probe)"
    return 1
  fi
  PRIZECHECK_IMAGE_TAG="$tool" compose run --rm --no-deps -T tools /app/scripts/rule_rollout.py restore --to "$target"
}

cmd_rollback() {
  load_config
  take_lock
  take_dataset_after_deploy_lock
  dataset_guard "$DATASET_ID"
  begin_marked_run
  local current previous
  current="$(read_state current)"; previous="$(read_state previous)"
  [[ -n "$previous" ]] || die "No previous release recorded"
  log "Rolling back from ${current:-none} to $previous. Migrations are not reversed: $previous runs against the current schema."
  stop_catalog_refresh_jobs
  PRIZECHECK_IMAGE_TAG="${current:-$previous}"
  export_fence
  # Restore the catalog rules the previous release knows, with the current release's tool.
  if [[ -n "$current" ]]; then
    if ! restore_rules "$current" "$previous"; then
      restore_unless_marked "$current" || true
      die "Rollback to $previous refused: restoring its catalog rules failed; $current was restarted"
    fi
  fi
  if ! start_release "$previous"; then
    compose logs --no-color --tail 50 "${APP_SERVICES[@]}" >&2 || true
    [[ -n "$current" ]] && restore_unless_marked "$current" || true
    die "Rollback to $previous failed"
  fi
  write_state current "$previous"
  if [[ -n "$current" ]]; then write_state previous "$current"; fi
  finish_marked_run
  commit_signup_carry "$previous"
  log "Rolled back to $previous"
  printf '%s rollback %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$previous" >> "$STATE_DIR/history.log" || true
  # An older release may not have Riftbound at all, so its trouble is a warning here.
  riftbound_release "$previous" || log "WARNING: Riftbound is not on $previous; see the log above"
}

cmd_status() {
  load_config
  printf 'current:  %s\nprevious: %s\n' "$(read_state current)" "$(read_state previous)"
  local current; current="$(read_state current)"
  PRIZECHECK_IMAGE_TAG="${current:-none}"
  compose ps --format 'table {{.Service}}\t{{.Image}}\t{{.Status}}'
  read_environment
  if [[ "$ENVIRONMENT" == dev && "$STAGING_CLONE" == on ]] && read_dataset_problem && ! clone_stale_problem; then
    printf 'WARNING: %s (clone-status shows the dataset)\n' "$CLONE_STALE_NOTE"
  fi
  # What the running gateway was started with, not a fresh judgement (signup-apply applies a changed proof).
  local running
  running="$(compose exec -T auth printenv SIGNUP_MODE 2>/dev/null </dev/null || true)"
  printf 'signup:   %s requested, gateway running %s\n' "$SIGNUP_CONFIG" "${running:-unknown}"
  if [[ "$RIFTBOUND" == on ]]; then
    local riftbound; riftbound="$(read_state riftbound-current)"
    printf 'riftbound: on, last good release %s\n' "${riftbound:-none}"
    if ! riftbound_folder_problem; then printf 'WARNING: %s\n' "$RIFTBOUND_PROBLEM"; fi
    if riftbound_restore_waiting; then
      printf 'WARNING: a database restore of Riftbound still waits for its last steps, so publishing stays off; riftbound-apply runs them, or a newer release if this one has none\n'
    fi
    riftbound_refresh_status
  fi
}

# Everything setup can refuse, in order, before it changes anything on the host: it writes nothing outside $SNAP_DIR, calls no
# systemctl and no Docker. The messages name keys and paths, never values.
setup_preflight() {
  [[ -e "$ENV_FILE" || -L "$ENV_FILE" ]] || die "Create $ENV_FILE first (deploy/host/prizecheck-<dev|prod>.env.example)"
  [[ -f "$ENV_FILE" && ! -L "$ENV_FILE" ]] || die "$ENV_FILE must be a regular file, not a symlink or a directory"
  [[ -n "$SNAP_ENV_FILE" ]] || die "Could not read $ENV_FILE"
  check_env_file_syntax
  check_reserved_keys
  check_no_export_password_key
  read_environment
  check_contract_keys
  staging_settings_problem || die "$STAGING_PROBLEM"
  riftbound_settings_problem || die "$RIFTBOUND_PROBLEM"
  [[ -n "$DATA_DIR" ]] || die "Set PRIZECHECK_DATA_DIR in $ENV_FILE"
  local export_on=0 path
  if [[ "$ENVIRONMENT" == prod && "$STAGING_EXPORT" == on ]]; then
    export_on=1
    # The export directory is made by the runbook (its group is the pull account's); setup only checks it.
    export_dir_problem || die "$EXPORT_PROBLEM"
  fi
  local paths=("$DATA_DIR" "$DATA_DIR/postgres" "$DATA_DIR/public" "$DATA_DIR/mail" "$DATA_DIR/art" "$STATE_DIR" "$BACKUP_DIR" "$SIGNUP_DIR" "$SNAPSHOT_DIR")
  (( ! export_on )) || paths+=("$DATA_DIR/clone-export-tmp")
  [[ "$ENVIRONMENT" != dev || "$STAGING_CLONE" != on ]] || paths+=("$DATA_DIR/clone-import-tmp")
  [[ "$RIFTBOUND" != on ]] || paths+=("$DATA_DIR/riftbound-public")
  local ancestor
  for path in "${paths[@]}"; do
    if [[ -L "$path" ]] || [[ -e "$path" && ! -d "$path" ]]; then
      die "$path must be a directory, not a symlink or a file"
    fi
    # The nearest ancestor that exists is what mkdir -p will build under: it must be a directory (a symlink to one is how a host
    # is usually laid out) that can be entered and written.
    ancestor="$path"
    while [[ ! -e "$ancestor" && ! -L "$ancestor" && "$ancestor" != / && "$ancestor" != . ]]; do ancestor="$(dirname -- "$ancestor")"; done
    if [[ "$ancestor" != "$path" ]]; then
      [[ -d "$ancestor" ]] || die "$path cannot be created: $ancestor is not a directory"
      [[ -x "$ancestor" && -w "$ancestor" ]] || die "$path cannot be created: $ancestor cannot be entered and written"
    fi
  done
  prepare_host_units
}

cmd_setup() {
  setup_preflight
  chmod 600 "$ENV_FILE"
  LOG_TO_FILE=1
  mkdir -p "$DATA_DIR"/{postgres,public,mail,art} "$STATE_DIR" "$BACKUP_DIR"
  chown "$API_UID:$API_UID" "$DATA_DIR/public" "$DATA_DIR/art"
  chown "$AUTH_UID:$AUTH_UID" "$DATA_DIR/mail"
  chmod 700 "$DATA_DIR/public" "$DATA_DIR/mail" "$DATA_DIR/art" "$STATE_DIR" "$BACKUP_DIR"
  if [[ "$ENVIRONMENT" == prod && "$STAGING_EXPORT" == on ]]; then
    ensure_export_scratch
  fi
  if [[ "$ENVIRONMENT" == dev && "$STAGING_CLONE" == on ]]; then
    ensure_import_scratch
  fi
  if [[ "$RIFTBOUND" == on ]]; then
    # Left empty: `riftbound_public_store.py rebuild` writes the files once Riftbound runs, and a later loss must show.
    mkdir -p "$DATA_DIR/riftbound-public"
    chown "$API_UID:$API_UID" "$DATA_DIR/riftbound-public"
    chmod 700 "$DATA_DIR/riftbound-public"
  fi
  # The readiness proof goes in signup/; signup-active/ holds the validated copy the gateway reads (no secrets in either).
  mkdir -p "$SIGNUP_DIR" "$SNAPSHOT_DIR"
  chown 0:0 "$SIGNUP_DIR" "$SNAPSHOT_DIR"
  chmod 755 "$SIGNUP_DIR" "$SNAPSHOT_DIR"
  # A missing Compose is reported by the readiness report below instead of stopping the rest of the setup.
  if find_compose; then
    log "Compose: $(compose_version)"
  else
    log "Docker Compose v2 not found; the readiness report below names the next step"
  fi
  log "Directories ready under $DATA_DIR"
  install_host_units
  cmd_readiness
}

cmd_backup() {
  load_config
  take_lock
  # Dumps stay specific to the base pair (prizecheck and public) until clone datasets are handled with their own commands.
  take_dataset_after_deploy_lock
  prune_old_dumps || log "WARNING: the dump pruning failed"
  # Riftbound's dump comes first: the rest of this command can end early or die, and its failure must not stop Pokémon's.
  local riftbound_failed=0
  riftbound_backup || riftbound_failed=1
  if [[ "$DATASET_ID" != base ]]; then
    log "Dataset $DATASET_ID is a clone: its data is reproducible (clone-now, clone-rollback); no backup made"
    [[ "$riftbound_failed" == 0 ]] || die "The Riftbound backup failed; see the log above"
    return 0
  fi
  local current; current="$(read_state current)"
  # The nightly timer starts before the first release (setup installs it), when there is no database to dump.
  if [[ -z "$current" ]]; then
    log "Nothing deployed yet; skipping the backup"
    return 0
  fi
  PRIZECHECK_IMAGE_TAG="$current"
  # A deployed host without a running database is a problem: fail, so the timer unit shows failed.
  if [[ -z "$(compose ps -q db 2>/dev/null </dev/null || true)" ]]; then
    die "No database container is running although release $current is deployed; no backup was made (start the stack, or roll back, then run backup again)"
  fi
  backup_database manual manual
  local target
  target="$BACKUP_DIR/$(date -u +%Y%m%dT%H%M%SZ)-public.tar.gz"
  # art/ is regenerable card art (ADR 0020) and is left out on purpose
  tar -C "$DATA_DIR" -czf "$target" public
  prune_backups '*-public.tar.gz'
  log "Public projection store archived to $target"
  [[ "$riftbound_failed" == 0 ]] || die "The Riftbound backup failed; Pokémon's was made"
}

# Recovery for a first install whose migrations committed but whose store initialization failed. Never for an
# install that has served data: init_public_projection.py creates a NEW empty store.
cmd_init_store() {
  local commit="${1:-}"
  valid_commit "$commit" || die "init-store requires the full commit whose images are on this host"
  load_config
  take_lock
  take_dataset_after_deploy_lock
  admit_after_bind
  [[ -z "$(read_state current)" ]] || die "A release has been deployed; restore the store instead (docs/public-projections.md)"
  [[ -z "$(ls -A "$DATA_DIR/$PRIZECHECK_PUBLIC_DIR")" ]] || die "$DATA_DIR/$PRIZECHECK_PUBLIC_DIR is not empty; inspect it before initializing"
  PRIZECHECK_IMAGE_TAG="$commit"
  compose run --rm --no-deps -T tools /app/scripts/init_public_projection.py || die "Public store initialization failed"
  log "Public store initialized; re-run the deploy"
}

cmd_sign_in_code() {
  load_config
  [[ "$ENVIRONMENT" != prod ]] || die "Production delivers codes by mail relay, not to a file"
  [[ -f "$DATA_DIR/mail/codes.jsonl" ]] || die "No codes delivered yet"
  tail -n "${1:-1}" "$DATA_DIR/mail/codes.jsonl"
}

# Every check on the env file, the host files and the signup proof, except the installed units. `check-config` and the
# readiness report share it.
check_config_files() {
  validate_config
  if [[ "$SIGNUP_CONFIG" == public ]]; then
    check_signup_proof_file || die "SIGNUP_MODE=public: $PROOF_PROBLEM"
    # A different commit is a warning only: this release runs owner-only until the proof names it and signup-apply has run.
    local named current
    named="$(proof_named_commit)"
    current="$(read_state current)"
    if [[ -n "$current" && "$named" != "$current" ]]; then
      log "Warning: the readiness proof does not name the current release $current; until it does, signup-apply runs it owner-only and the next release will not carry signup forward"
    fi
  fi
}

cmd_check_config() {
  check_config_files
  riftbound_folder_check
  check_host_units
  log "Configuration OK ($ENVIRONMENT)"
}

# --- Readiness report ---------------------------------------------------------------------------------------------------

# One line per item: `ok`, `missing` (a pre-deploy prerequisite; makes the report fail) or `warning` (detection can be wrong,
# so it never fails). Each missing item and warning is followed by the next step. Messages name keys and files, never the
# env file's values.
READINESS_MISSING=0
readiness_line() { printf '%-8s %s\n' "$1" "$2"; }
readiness_next() { printf '         next: %s\n' "$1"; }
readiness_ok() { readiness_line ok "$1"; }
readiness_missing() {
  READINESS_MISSING=$((READINESS_MISSING + 1))
  readiness_line missing "$1"; shift
  local step; for step in "$@"; do readiness_next "$step"; done
}
readiness_warning() {
  readiness_line warning "$1"; shift
  local step; for step in "$@"; do readiness_next "$step"; done
}

# Runs a command in a subshell with errexit on and keeps its output and status in CAPTURED_OUT and CAPTURED_RC, so a die
# inside a check ends only that check.
capture() {
  set +e
  CAPTURED_OUT="$( ( set -e; "$@" ) 2>&1 )"
  CAPTURED_RC=$?
  set -e
}

# The last error a captured check reported, without its timestamp.
captured_error() {
  local line
  line="$(grep 'ERROR: ' <<<"$CAPTURED_OUT" | tail -n 1 || true)"
  printf '%s' "${line#*ERROR: }"
}

readiness_docker() {
  local version
  if command -v docker >/dev/null 2>&1; then
    readiness_ok "Docker is installed"
  elif [[ "$ENVIRONMENT" == prod ]]; then
    readiness_missing "Docker is not installed" \
      "sudo apt install -y docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin (add Docker's apt repository first: $GUIDE, step 3)"
  else
    readiness_missing "Docker is not installed" "enable Docker in the Unraid settings ($GUIDE, step 1)"
  fi
  if find_compose; then
    version="$(compose_version 2>/dev/null || true)"
    readiness_ok "Docker Compose${version:+ $version}"
  elif [[ "$ENVIRONMENT" == prod ]]; then
    readiness_missing "Docker Compose v2 is not installed" "sudo apt install -y docker-compose-plugin ($GUIDE, step 3)"
  else
    readiness_missing "Docker Compose v2 is not installed" "install the Docker Compose Manager plugin from Apps ($GUIDE, step 2)"
  fi
}

# Sets READINESS_ENV_OK to 1 when the env file passes every check-config check.
readiness_env() {
  READINESS_ENV_OK=0
  if [[ ! -f "$ENV_FILE" ]]; then
    readiness_missing "The env file $ENV_FILE does not exist" \
      "cp $PRIZECHECK_HOME/bin/prizecheck-<dev|prod>.env.example $ENV_FILE; chmod 600 $ENV_FILE; fill it in ($GUIDE, 'Create the env file')"
    return 0
  fi
  capture check_config_files
  if [[ "$CAPTURED_RC" == 0 ]]; then
    readiness_ok "The env file and host files pass check-config"
    READINESS_ENV_OK=1
    riftbound_folder_problem || readiness_missing "$RIFTBOUND_PROBLEM" "bash $SCRIPT_PATH setup"
  else
    readiness_missing "check-config: $(captured_error)" "fix it, then run: $(readiness_sudo)bash $SCRIPT_PATH check-config ($GUIDE)"
  fi
}

# What an operator types before a command: Oracle's operator is `ubuntu` and needs sudo; Unraid's is root.
readiness_sudo() { if [[ "$ENVIRONMENT" == prod ]]; then printf 'sudo '; fi; }

readiness_units() {
  if ! staging_settings_problem; then
    readiness_missing "Timers: $STAGING_PROBLEM" "fix it in $ENV_FILE, then run: $(readiness_sudo)bash $SCRIPT_PATH setup"
    return 0
  fi
  local timer entries=() labels="" entry
  for timer in $(selected_timers); do
    entries+=("$(user_script_entry "$timer")")
    labels="${labels:+$labels, }$(timer_label "$timer")"
  done
  if ! has_systemd; then
    readiness_warning "No systemd on this host: these jobs need User Scripts entries" "${entries[@]}"
    return 0
  fi
  capture check_host_units
  if [[ "$CAPTURED_RC" == 0 ]]; then
    readiness_ok "Host units installed and current; timers enabled: $labels"
  else
    readiness_missing "Timers: $(captured_error)" "$(readiness_sudo)bash $SCRIPT_PATH setup"
  fi
}

# Warnings only: each detection can be wrong, and none is needed to deploy.
readiness_network() {
  if ! command -v tailscale >/dev/null 2>&1; then
    readiness_warning "The tailscale command was not found (fine when Tailscale runs in a container)" \
      "check that the host is on the tailnet ($GUIDE)"
  elif tailscale status >/dev/null 2>&1; then
    readiness_ok "Tailscale is up"
  elif [[ "$ENVIRONMENT" == prod ]]; then
    readiness_warning "Tailscale is not up" "sudo tailscale up --ssh=false --advertise-tags=tag:prizecheck-prod ($GUIDE, step 2)"
  else
    readiness_warning "Tailscale is not up" "start Tailscale on the host ($GUIDE, step 4)"
  fi
  [[ "$ENVIRONMENT" == prod ]] || return 0
  local origin host rules
  origin="$(trimmed_value PUBLIC_ORIGIN)"
  host="${origin#https://}"; host="${host%%[:/]*}"
  if command -v systemctl >/dev/null 2>&1 && systemctl is-active --quiet caddy 2>/dev/null; then
    if [[ -n "$host" ]] && grep -qF -- "$host" "$CADDYFILE" 2>/dev/null; then
      readiness_ok "Caddy is running and its Caddyfile names the host of PUBLIC_ORIGIN"
    else
      readiness_warning "Caddy is running but $CADDYFILE does not name the host of PUBLIC_ORIGIN" \
        "install the Caddyfile with your domain, then: sudo systemctl reload caddy ($GUIDE, step 7)"
    fi
  else
    readiness_warning "Caddy is not running" "sudo apt install -y caddy, then install the Caddyfile ($GUIDE, step 7)"
  fi
  if ! command -v iptables >/dev/null 2>&1 || ! rules="$(iptables -S INPUT 2>/dev/null)"; then
    readiness_warning "Could not read the iptables INPUT rules (needs root)" "sudo iptables -S INPUT ($GUIDE, step 4)"
  elif grep -Eq -- '--dport 80 .*-j ACCEPT' <<<"$rules" && grep -Eq -- '--dport 443 .*-j ACCEPT' <<<"$rules"; then
    readiness_ok "iptables accepts ports 80 and 443"
  else
    readiness_warning "iptables INPUT does not accept ports 80 and 443" \
      "add the three ACCEPT lines above the final REJECT in /etc/iptables/rules.v4, then reboot ($GUIDE, step 4)"
  fi
}

# After a deploy: the app's own state, read through the tools image. It never fails the report.
readiness_deployed() {
  local current="$1" rc=0
  PRIZECHECK_IMAGE_TAG="$current"
  printf '\nAfter the first deploy (release %s)\n' "${current:0:12}"
  # The env checks ran in a subshell, so nothing they set survived: read the settings again, in this shell, from the
  # snapshot (the data root, the project, the signup request, the scrub list the probe's container runs under).
  read_environment
  # The probe starts a container on the dataset, so it is admitted like any other (the pointer is read here, and only here);
  # a refusal is a warning, not a failure.
  if ! admission_problem; then
    readiness_warning "Could not read the app's state: $DATASET_PROBLEM" "$(readiness_sudo)bash $SCRIPT_PATH status"
    return 0
  fi
  if ! clone_stale_problem; then
    readiness_warning "$CLONE_STALE_NOTE" "$(readiness_sudo)bash $SCRIPT_PATH clone-status"
  fi
  if ! riftbound_refresh_problem; then
    readiness_warning "$RIFTBOUND_REFRESH_NOTE" "$(readiness_sudo)bash $SCRIPT_PATH status"
  fi
  compose run --rm --no-deps -T -l prizecheck.job=readiness \
    -e "READINESS_SIGNUP_MODE=$SIGNUP_CONFIG" -e "READINESS_SCRIPT=$(readiness_sudo)bash $SCRIPT_PATH" -e "READINESS_GUIDE=$GUIDE" \
    tools -m app.host_readiness </dev/null || rc=$?
  if [[ "$rc" != 0 ]]; then
    readiness_warning "Could not read the app's state (the readiness job exited $rc)" "$(readiness_sudo)bash $SCRIPT_PATH status"
  fi
}

cmd_readiness() {
  READINESS_MISSING=0
  if [[ -f "$ENV_FILE" ]] && ( read_environment ) >/dev/null 2>&1; then
    read_environment
  else
    ENVIRONMENT=dev; GUIDE="docs/deployment-unraid.md"
    snapshot_settings
  fi
  printf 'Host readiness (%s)\n\nBefore the first deploy\n' "$ENVIRONMENT"
  readiness_docker
  readiness_env
  readiness_units
  local current=""
  if [[ "$READINESS_ENV_OK" == 1 ]]; then
    readiness_network
    current="$(read_state current)"
  fi
  if [[ -n "$current" ]] && find_compose; then
    readiness_deployed "$current"
  fi
  printf '\n'
  if [[ "$READINESS_MISSING" != 0 ]]; then
    printf '%s pre-deploy item(s) missing; fix them, then run: %sbash %s readiness\n' "$READINESS_MISSING" "$(readiness_sudo)" "$SCRIPT_PATH"
    return 1
  fi
  if [[ -z "$current" ]]; then
    local step="Perform the first release"
    [[ "$ENVIRONMENT" == prod ]] || step="Perform the initial deployment"
    printf 'This host is ready for the first deploy (%s, "%s").\n' "$GUIDE" "$step"
  fi
}

# Re-evaluates the readiness proof for the current release and restarts the gateway on the result, so an edited proof
# takes effect without a deploy. Compose would not restart it: a new proof changes nothing Compose compares.
cmd_signup_apply() {
  load_config
  take_lock
  take_dataset_after_deploy_lock
  admit_after_bind
  local current; current="$(read_state current)"
  [[ -n "$current" ]] || die "Nothing deployed yet"
  PRIZECHECK_IMAGE_TAG="$current"
  SIGNUP_RESOLVED_FOR=""
  local before after running
  before="$(cat "$SNAPSHOT_DIR/$current.json" 2>/dev/null || true)"
  resolve_signup_mode
  after="$(cat "$SNAPSHOT_DIR/$current.json" 2>/dev/null || true)"
  running="$(compose exec -T auth printenv SIGNUP_MODE 2>/dev/null </dev/null || true)"
  if [[ "$running" == "$EFFECTIVE_SIGNUP_MODE" && "$before" == "$after" ]]; then
    log "The gateway already runs $EFFECTIVE_SIGNUP_MODE with this proof; not restarting it"
  else
    log "Restarting the gateway; /api is unavailable for about 5 to 15 seconds"
    compose up -d --no-deps --force-recreate --wait --wait-timeout 120 auth || die "The gateway did not become healthy; see 'compose logs auth'"
  fi
  start_release "$current" || die "Release $current did not pass its checks after the restart"
  log "Signup mode for release $current: $EFFECTIVE_SIGNUP_MODE"
}

cmd_tool() {
  load_config
  admit
  local current; current="$(read_state current)"
  [[ -n "$current" ]] || die "Nothing deployed yet"
  PRIZECHECK_IMAGE_TAG="$current"
  compose run --rm --no-deps tools "$@"
}

# The daily catalog refresh (ADR 0018, #339; prices ADR 0019, #355), run by hand or by the timer: the TCGCSV price import
# (scripts/price_import_job.py; its exit codes are in that file), then the change check in the current API image, then
# the scanner index job on every run except after a pull the check started that failed, then the index's exit status
# written on the check's row. Takes its own non-blocking lock (fd 8, not deploy.lock's fd 9) and never deploy.lock: the pull
# can run for an hour, and a deploy waits only 120 s for deploy.lock. Exit codes of the check are in api/app/games/pokemon/catalog/catalog_refresh.py.
# True while a deploy or rollback holds deploy.lock. Only probed, never held. Only flock's status 1 means "held"; any other
# failure (flock missing, the file cannot be opened) stops the refresh rather than being read as a free lock.
deploy_lock_held() {
  local rc=0
  flock -n "$STATE_DIR/deploy.lock" true || rc=$?
  case "$rc" in
    0) return 1 ;;
    1) return 0 ;;
    *) die "Could not probe $STATE_DIR/deploy.lock (flock exited $rc)" ;;
  esac
}

cmd_catalog_refresh() {
  load_config
  exec 8>"$STATE_DIR/catalog-refresh.lock"
  local lock_rc=0
  flock -n 8 || lock_rc=$?
  case "$lock_rc" in
    0) ;;
    1) log "Another catalog refresh holds $STATE_DIR/catalog-refresh.lock; nothing to do"; return 0 ;;
    *) die "Could not take $STATE_DIR/catalog-refresh.lock (flock exited $lock_rc)" ;;
  esac
  # A deploy or rollback in progress would run this against the release it is replacing; skip, and the next run catches
  # up. Only probed, never held: a deploy that starts after this point stops the refresh's containers itself.
  if deploy_lock_held; then
    log "A deployment holds $STATE_DIR/deploy.lock; skipping this catalog refresh"
    return 0
  fi
  # Admission (dev only): holds dataset.lock shared until the refresh ends, and refuses while a switch has left its marker.
  admit
  local current; current="$(read_state current)"
  if [[ -z "$current" ]]; then
    log "Nothing deployed yet; skipping the catalog refresh"
    return 0
  fi
  PRIZECHECK_IMAGE_TAG="$current"

  local failed=0 price_rc=0 check_rc=0 check_out="" check_id="" index_rc=0 record_rc=0 run_index=1
  local id_line='^catalog_check_id=[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'

  # `admit` above looked at the marker, the pointer and the guard just before the first container; every later container is
  # preceded by a fresh look (admit_recheck).
  # The daily price import runs first; whatever it returns, the check and the index still run. Exit 0 (imported, unchanged, or
  # another run holds its lock) changes nothing; every other status fails the refresh at the end.
  compose run --rm --no-deps -T -l "$CATALOG_REFRESH_LABEL" tools /app/scripts/price_import_job.py </dev/null || price_rc=$?
  case "$price_rc" in
    0) ;;
    1) log "The price import exited with status 1 (database unreachable); continuing with the catalog check"; failed=1 ;;
    2) log "The price import exited with status 2 (failed); continuing with the catalog check"; failed=1 ;;
    3) log "The price import exited with status 3 (partial); continuing with the catalog check"; failed=1 ;;
    *)
      if (( price_rc >= 128 )); then
        log "The price import was killed (exit $price_rc); continuing with the catalog check"
      else
        log "The price import exited with unexpected status $price_rc; continuing with the catalog check"
      fi
      failed=1 ;;
  esac
  # The import can run long: a deploy that began meanwhile stops these containers itself, so the check would run against the
  # release it is replacing.
  if deploy_lock_held; then
    log "A deployment holds $STATE_DIR/deploy.lock; skipping the catalog check and the scanner index"
    log "Catalog refresh finished with errors"
    return 1
  fi
  # A deploy may have started and finished while the import ran; the check and the index belong to the release now current.
  current="$(read_state current)"
  if [[ -z "$current" ]]; then
    log "Nothing deployed yet; skipping the catalog refresh"
    return 0
  fi
  PRIZECHECK_IMAGE_TAG="$current"
  admit_recheck

  # stdout is exactly one line, catalog_check_id=<uuid>; the check logs to stderr, which passes through to this log.
  check_out="$(compose run --rm --no-deps -T -l "$CATALOG_REFRESH_LABEL" tools -m app.catalog_refresh </dev/null)" || check_rc=$?
  if [[ -n "$check_out" && "$check_out" != *$'\n'* && "$check_out" =~ $id_line ]]; then
    check_id="${check_out#catalog_check_id=}"
  else
    log "Warning: the catalog check printed no usable check id; its index status will not be recorded"
  fi
  if (( check_rc >= 128 )); then
    # Killed by a signal (137, 143): a deploy stopped it, or the host did. Its pull is interrupted; do not index on top of it.
    log "The catalog check was killed (exit $check_rc); skipping the scanner index"
    failed=1; run_index=0
    check_rc=-1
  fi
  case "$check_rc" in
    -1) ;;
    0) [[ -n "$check_id" ]] || failed=1 ;;
    2) log "Catalog check failed (exit 2); running the scanner index anyway"; failed=1 ;;
    4) log "The pull the catalog check started failed (exit 4); skipping the scanner index"; failed=1; run_index=0 ;;
    *)
      log "Catalog check exited with status $check_rc"; failed=1
      [[ -n "$check_id" ]] || run_index=0 ;;
  esac

  # A deploy that began while the check ran stops these containers itself; the index and the record call would otherwise
  # run against the release it is replacing, so each step looks again.
  if [[ "$run_index" == 1 ]] && deploy_lock_held; then
    log "A deployment holds $STATE_DIR/deploy.lock; skipping the scanner index"
    failed=1; run_index=0
  fi
  if [[ "$run_index" == 1 ]]; then
    admit_recheck
    compose run --rm --no-deps -T -l "$CATALOG_REFRESH_LABEL" scanner-index </dev/null || index_rc=$?
    if [[ "$index_rc" != 0 ]]; then
      log "The scanner index job exited with status $index_rc (1 database, 2 systemic failure, 3 another run holds its lock)"
      failed=1
    fi
    if [[ -n "$check_id" ]]; then
      if deploy_lock_held; then
        log "A deployment holds $STATE_DIR/deploy.lock; not recording the scanner index status on check $check_id"
        failed=1
      else
        admit_recheck
        compose run --rm --no-deps -T -l "$CATALOG_REFRESH_LABEL" tools -m app.catalog_refresh --record-index "$check_id" "$index_rc" </dev/null || record_rc=$?
        if [[ "$record_rc" != 0 ]]; then
          log "Could not record the scanner index status on check $check_id (exit $record_rc)"
          failed=1
        fi
      fi
    fi
  fi

  if [[ "$failed" != 0 ]]; then
    log "Catalog refresh finished with errors"
    return 1
  fi
  log "Catalog refresh finished"
}

# `compose <args>`: the stack's Compose with the script's pinned files, env file and project. It is admitted on the first word
# only, nothing else is parsed. While a clone is the active dataset it is refused, except for the read-only first words (which
# start no container): a forwarded option or argument could change what runs in ways this script cannot check, so a clone's
# container-changing workflows are the named commands below, each with an argv the script builds itself.
cmd_compose() {
  load_config
  case "${1:-}" in
    ps|logs|config|images|top|version) bind_dataset_problem || die "$DATASET_PROBLEM" ;;
    *)
      admit
      if [[ "$ENVIRONMENT" == dev && "$DATASET_ID" != base ]]; then
        die "compose is not available while dataset $DATASET_ID is active; use scanner-index-run, db-restore or stack-down (ps, logs, config, images, top and version still work as the first word)"
      fi ;;
  esac
  # The subcommand for the signup check: the first word that is not an option (or a --profile name).
  local sub="" skip=0 arg current running
  for arg in "$@"; do
    if [[ "$skip" == 1 ]]; then skip=0; continue; fi
    case "$arg" in
      --profile) skip=1 ;;
      -*) ;;
      *) sub="$arg"; break ;;
    esac
  done
  current="$(read_state current)"
  PRIZECHECK_IMAGE_TAG="${current:-none}"
  # Only `up` and `create` can start the gateway, so only they re-check the proof. Anything else passes the mode the
  # gateway is running now (owner-only if unknown) and prints nothing extra.
  case "$sub" in
    up|create) resolve_signup_mode ;;
    *)
      if [[ "$SIGNUP_CONFIG" == public ]]; then
        running="$(compose exec -T auth printenv SIGNUP_MODE 2>/dev/null </dev/null || true)"
        if [[ "$running" == public ]]; then
          EFFECTIVE_SIGNUP_MODE=public
          SIGNUP_RESOLVED_FOR="$PRIZECHECK_IMAGE_TAG"
        fi
      fi ;;
  esac
  compose "$@"
}

# The named commands: the workflows the dev guide used to run through `compose`. Each admits like any container-starting
# command, builds its own argv (no Compose option or argument comes from the caller) and works on base and on a clone.

# Runs the scanner's fingerprint index job once in the current release.
cmd_scanner_index_run() {
  [[ $# -eq 0 ]] || die "scanner-index-run takes no arguments"
  load_config
  admit
  local current; current="$(read_state current)"
  [[ -n "$current" ]] || die "Nothing deployed yet"
  PRIZECHECK_IMAGE_TAG="$current"
  compose run --rm scanner-index
}

# Stops and removes the stack's containers and networks (the data stays).
cmd_stack_down() {
  [[ $# -eq 0 ]] || die "stack-down takes no arguments"
  load_config
  admit
  local current; current="$(read_state current)"
  PRIZECHECK_IMAGE_TAG="${current:-none}"
  # Compose leaves a disabled profile's containers running.
  if [[ "$RIFTBOUND" == on ]]; then
    compose --profile riftbound down
  elif [[ -n "$(read_state riftbound-current)" ]]; then
    # The switch was set to off and no riftbound-apply or deploy has stopped Riftbound since. It is in no compose file now.
    stop_labelled_and_confirm "$RIFTBOUND_LABEL" || die "Could not stop Riftbound; the rest of the stack is still running"
    compose down --remove-orphans
  else
    compose down
  fi
}

# Replaces the active dataset's database with a dump from $BACKUP_DIR: checks that pg_restore can read all of it, stops the
# application, recreates the database empty, restores the dump. The dump format has no checksum, so altered bytes can pass the
# check; a dump that was cut short cannot. The caller starts the matching release afterwards (rollback or deploy). The only
# operand is the dump, which must be a regular file named *.dump directly inside $BACKUP_DIR; it is never part of an argv.
cmd_db_restore() {
  [[ $# -eq 1 ]] || die "db-restore takes one argument: a dump file in $BACKUP_DIR"
  local dump="$1" dump_dir backup_dir
  load_config
  take_lock
  take_dataset_after_deploy_lock
  admit_after_bind
  [[ "$dump" =~ ^/[A-Za-z0-9._/-]+\.dump$ && "$dump" != *..* && -f "$dump" && ! -L "$dump" && -r "$dump" ]] \
    && dump_dir="$(cd -- "$(dirname -- "$dump")" && pwd -P)" && backup_dir="$(cd -- "$BACKUP_DIR" && pwd -P)" \
    && [[ "$dump_dir" == "$backup_dir" ]] \
    || die "db-restore needs a readable regular file named *.dump directly inside $BACKUP_DIR"
  local current; current="$(read_state current)"
  PRIZECHECK_IMAGE_TAG="${current:-none}"
  # Only a host that has had Riftbound on can hold a dump of it.
  if [[ -d "$RIFTBOUND_BACKUP_DIR" ]]; then
    ! dump_is_riftbound "$dump" || die "$dump is a dump of Riftbound; use riftbound-restore. Nothing was changed"
  fi
  compose exec -T db pg_restore -f /dev/null < "$dump" \
    || die "pg_restore could not read all of $dump: it is cut short or damaged, or the database container is not running. Nothing was changed"
  log "Restoring $dump into the database of dataset $DATASET_ID"
  compose stop "${APP_SERVICES[@]}" || die "Could not stop the application"
  compose exec -T db dropdb -U prizecheck "$PRIZECHECK_DB" </dev/null || die "Could not drop the database"
  compose exec -T db createdb -U prizecheck "$PRIZECHECK_DB" </dev/null || die "Could not create the database"
  riftbound_keep_out "$PRIZECHECK_DB" || die "Could not close the new database to Riftbound's role"
  compose exec -T db pg_restore -U prizecheck -d "$PRIZECHECK_DB" --no-owner < "$dump" || die "pg_restore failed; the database may be partly restored"
  log "Restored. The application is stopped: start the release that matches this schema (rollback, or deploy)"
}

# Dev only. With the closed marker present, stops everything, starts the dataset state/dataset names with the release in
# state/current, and removes the marker once that passes (see recover_dataset); without it, does nothing, before it reads the
# pointer or checks anything else. It needs no STAGING_CLONE setting.
cmd_clone_recover() {
  read_environment
  [[ "$ENVIRONMENT" == dev ]] || die "clone-recover is for the dev host only"
  if [[ ! -d "$STATE_DIR" ]]; then
    log "No closed marker; nothing to recover"
    return 0
  fi
  take_lock
  dataset_lock_exclusive
  if ! marker_present; then
    log "No closed marker; nothing to recover"
    return 0
  fi
  load_config
  bind_dataset_problem || die "$DATASET_PROBLEM"
  recover_dataset
}

# --- clone-export (production) --------------------------------------------------------------------------------------------
#
# Writes a sanitized copy of production's data as one tar, latest.tar in STAGING_EXPORT_DIR (design: "Export (production,
# read-only)"). The export container logs in as the prizecheck_export role, which can log in only between the LOGIN below and the end
# of the run, and reads one repeatable-read snapshot. deploy.lock is held only until that snapshot is open. The tar goes to a partial
# file and replaces latest.tar only after a status of 0 and the shape checks: every other outcome leaves latest.tar as it was.
EXPORT_MIN_FREE_KB=4194304   # 4 GiB, twice the artifact cap (2 GiB); a pilot-tunable default
EXPORT_MAX_BYTES=2147483648
EXPORT_HARD_LIMIT_SECONDS=7200   # the export role's login expires this long after a run opens it, whatever else fails
EXPORT_CLOSE_BUDGET_SECONDS=60   # every step that closes an export (revoke, stop, settle) shares this much time, from the first
EXPORT_CLOCK=/proc/uptime        # monotonic seconds, so a wall-clock jump cannot stretch the budget (tests rewrite this line)
EXPORT_CLOSE_DEADLINE=""
EXPORT_CLOSED=0
EXPORT_CANCELLED=0   # a TERM, INT or HUP arrived while the close was running
EXPORT_CLOSE_SHORT=0
CLOSE_SLOT=0
EXPORT_PROBLEM=""

file_size() { stat -c '%s' "$1" 2>/dev/null || stat -f '%z' "$1"; }
file_inode() { stat -c '%i' "$1" 2>/dev/null || stat -f '%i' "$1"; }
file_group() { stat -c '%g' "$1" 2>/dev/null || stat -f '%g' "$1"; }
free_kb() { df -Pk -- "$1" | awk 'NR == 2 { print $4 }'; }

# lock_held FILE: true while another process holds the lock FILE. Only probed, never held. Only flock's status 1 means "held".
lock_held() {
  local rc=0
  flock -n "$1" true || rc=$?
  case "$rc" in
    0) return 1 ;;
    1) return 0 ;;
    *) die "Could not probe $1 (flock exited $rc)" ;;
  esac
}

# The uids whose ownership the export path may rely on: root only. The tests run a copy of this script with the next line rewritten
# (it is the one line that differs); there is no variable, flag or file that changes it on a real host.
EXPORT_TRUSTED_UIDS="0"

# trusted_chain_problem PATH: every component from / down to PATH is owned by a trusted uid, writable by no group or other user
# (a sticky world-writable directory such as /tmp is refused too) and not a symlink. Sets CHAIN_PROBLEM and returns 1 otherwise.
trusted_chain_problem() {
  local path="$1" file_uid mode uid trusted
  CHAIN_PROBLEM=""
  [[ "$path" == /* ]] || { CHAIN_PROBLEM="$path is not an absolute path"; return 1; }
  while :; do
    [[ -n "$path" ]] || path=/
    if [[ -L "$path" ]]; then CHAIN_PROBLEM="$path is a symlink"; return 1; fi
    file_uid="$(file_owner "$path")" || { CHAIN_PROBLEM="$path cannot be inspected"; return 1; }
    mode="$(file_mode "$path")" || { CHAIN_PROBLEM="$path cannot be inspected"; return 1; }
    trusted=0
    for uid in $EXPORT_TRUSTED_UIDS; do
      if [[ "$file_uid" == "$uid" ]]; then trusted=1; fi
    done
    (( trusted )) || { CHAIN_PROBLEM="$path must be owned by root"; return 1; }
    if (( 8#$mode & 8#022 )); then CHAIN_PROBLEM="$path must not be writable by its group or others"; return 1; fi
    [[ "$path" != / ]] || return 0
    path="${path%/*}"
  done
}

# The export directory: it exists, is a real directory (not a symlink) that no group member or other user can write and no other
# user can read, is outside $DATA_DIR, and so is every directory above it: all owned by root, none writable by anyone else, none a
# symlink. Sets EXPORT_PROBLEM and returns 1.
export_dir_problem() {
  local dir="$STAGING_EXPORT_DIR" mode real data_real
  if [[ -z "$dir" || -L "$dir" || ! -d "$dir" ]]; then
    EXPORT_PROBLEM="STAGING_EXPORT_DIR must be an existing directory, not a symlink"; return 1
  fi
  if ! trusted_chain_problem "$dir"; then
    EXPORT_PROBLEM="STAGING_EXPORT_DIR: $CHAIN_PROBLEM"; return 1
  fi
  mode=$((8#$(file_mode "$dir")))
  if (( mode & 8#027 )); then
    EXPORT_PROBLEM="STAGING_EXPORT_DIR must not be writable by its group or others, nor readable by others"; return 1
  fi
  real="$(cd -- "$dir" && pwd -P)" || { EXPORT_PROBLEM="STAGING_EXPORT_DIR cannot be entered"; return 1; }
  data_real="$(cd -- "$DATA_DIR" && pwd -P)" || data_real="$DATA_DIR"
  if [[ "$dir" == "$DATA_DIR" || "$dir" == "$DATA_DIR"/* || "$real" == "$data_real" || "$real" == "$data_real"/* ]]; then
    EXPORT_PROBLEM="STAGING_EXPORT_DIR must be outside PRIZECHECK_DATA_DIR"; return 1
  fi
}

# $DATA_DIR/clone-export-tmp: the export's scratch directory, a real directory owned by the API's user, mode 700. It is not a store;
# the export stages compressed tables there before it writes the tar.
ensure_export_scratch() {
  local dir="$DATA_DIR/clone-export-tmp"
  if [[ -L "$dir" || ( -e "$dir" && ! -d "$dir" ) ]]; then
    die "$dir must be a directory, not a symlink or a file"
  fi
  mkdir -p -- "$dir"
  chown "$API_UID:$API_UID" "$dir"
  chmod 700 "$dir"
  if [[ -L "$dir" || ! -d "$dir" || "$(file_owner "$dir")" != "$API_UID" || "$(file_mode "$dir")" != 700 ]]; then
    die "$dir must be a directory owned by uid $API_UID with mode 700"
  fi
  EXPORT_SCRATCH="$dir"
}

# The clone-export service as Compose renders it for --profile export must be exactly the isolated one in compose.deploy.yml:
# read-only, the database network only, no port, the four settings and nothing else, one scratch bind, no capability. Returns 1 with
# EXPORT_PROBLEM set; never prints a rendered value (DATABASE_URL holds the password's place).
export_model_problem() {
  local config path value base="services/clone-export" names count entries
  EXPORT_PROBLEM="The clone-export service does not render as compose.deploy.yml defines it; check $COMPOSE_FILE"
  if ! config="$(compose_raw owner-only -- --profile export config --format json 2>/dev/null)"; then
    EXPORT_PROBLEM="Docker Compose cannot render the clone-export service; check $ENV_FILE"; return 1
  fi
  MODEL_FLAT="$(flatten_model <<<"$config")"
  [[ -n "$(model_paths "^$base/")" ]] || return 1
  [[ "$(model_get "$base/read_only")" == true && "$(model_get "$base/logging/driver")" == none ]] || return 1
  names="$(model_paths "^$base/networks/" | awk -F/ '{ print $4 }' | sort -u | tr '\n' ' ')"
  [[ "$names" == "backend " && -z "$(model_paths "^$base/ports")" ]] || return 1
  names="$(model_paths "^$base/environment/" | awk -F/ '{ print $4 }' | sort -u | tr '\n' ' ')"
  [[ "$names" == "DATABASE_URL PYTHONDONTWRITEBYTECODE RELEASE_COMMIT TMPDIR " ]] || return 1
  value="$(model_get "$base/environment/DATABASE_URL")"
  [[ "$value" == "postgresql://$EXPORT_ROLE:"* && "$value" == *"@db:5432/prizecheck" ]] || return 1
  [[ "$(model_get "$base/environment/RELEASE_COMMIT")" == "$PRIZECHECK_IMAGE_TAG" ]] || return 1
  [[ "$(model_get "$base/environment/TMPDIR")" == /var/tmp/clone-export && "$(model_get "$base/environment/PYTHONDONTWRITEBYTECODE")" == 1 ]] || return 1
  entries="$(model_paths "^$base/volumes/" | awk -F/ '{ print $4 }' | sort -u | tr '\n' ' ')"
  [[ "$entries" == "0 " && "$(model_get "$base/volumes/0/type")" == bind \
    && "$(model_get "$base/volumes/0/source")" == "$DATA_DIR/clone-export-tmp" \
    && "$(model_get "$base/volumes/0/target")" == /var/tmp/clone-export ]] || return 1
  count=0
  for path in $(model_paths "^$base/cap_drop/[0-9]+\$"); do if [[ "$(model_get "$path")" == ALL ]]; then count=$((count + 1)); fi; done
  [[ "$count" -ge 1 ]] || return 1
  count=0
  for path in $(model_paths "^$base/security_opt/[0-9]+\$"); do if [[ "$(model_get "$path")" == no-new-privileges:true ]]; then count=$((count + 1)); fi; done
  [[ "$count" -ge 1 ]] || return 1
  [[ "$(model_get "$base/entrypoint/0")" == python && -z "$(model_paths "^$base/entrypoint/1")" ]] || return 1
  [[ "$(model_get "$base/command/0")" == /app/scripts/staging_clone.py && "$(model_get "$base/command/1")" == export \
    && -z "$(model_paths "^$base/command/2")" ]] || return 1
  [[ "$(model_get "$base/labels/prizecheck.job")" == clone-export ]] || return 1
  EXPORT_PROBLEM=""
}

# publish_artifact SRC DEST: replaces exactly the path DEST with SRC (mode 0640, DEST's directory's group), or refuses and leaves
# whatever stands there as it was. Returns 1 when nothing was published, 2 when DEST was replaced but the directory could not be
# synced. A directory or symlink at DEST is refused; mv would move SRC into a directory and say nothing, so the result is checked
# by inode, and anything moved into a directory is removed again.
publish_artifact() {
  local src="$1" dest="$2" dir inode name
  dir="$(dirname -- "$dest")"
  name="${src##*/}"
  if [[ -L "$dest" ]] || { [[ -e "$dest" ]] && [[ ! -f "$dest" ]]; }; then
    log "$dest is not a regular file; refusing to replace it"; return 1
  fi
  if ! chgrp "$(file_group "$dir")" "$src" || ! chmod 0640 "$src" || ! sync "$src"; then
    log "Could not prepare $src for publication"; return 1
  fi
  inode="$(file_inode "$src")"
  if ! mv -f -- "$src" "$dest" || [[ -L "$dest" || ! -f "$dest" || "$(file_inode "$dest")" != "$inode" ]]; then
    if [[ -n "$name" && -d "$dest" && ! -L "$dest" ]]; then
      rm -f -- "$dest/$name" || true
    fi
    log "Could not replace $dest"; return 1
  fi
  [[ "$src" != "$EXPORT_PARTIAL" ]] || EXPORT_PARTIAL=""
  sync "$dir" || return 2
}

# Seconds on the monotonic clock (the integer part of the first field of EXPORT_CLOCK); wall time when that file cannot be read.
now_s() {
  local up=""
  if [[ -r "$EXPORT_CLOCK" ]] && read -r up _ <"$EXPORT_CLOCK" && [[ "$up" =~ ^[0-9]+ ]]; then
    printf '%s\n' "${up%%.*}"
  else
    date -u +%s
  fi
}

# The close phase has one deadline, set when it begins and never moved: EXPORT_CLOSE_BUDGET_SECONDS for the revoke, the container
# stop and the session settle together, on the success path and in the EXIT cleanup alike.
export_close_begin() {
  [[ -n "$EXPORT_CLOSE_DEADLINE" ]] || EXPORT_CLOSE_DEADLINE=$(( $(now_s) + EXPORT_CLOSE_BUDGET_SECONDS ))
}

# close_slot CAP GRACE: CLOSE_SLOT becomes the time one bounded call may take: CAP, or what is left of the budget minus GRACE (the
# call's kill-after delay), and the function returns 0 when that is at least 1 second. Otherwise it returns 1 and records that the
# budget is spent (export_close says so, once per run: its callers redirect this function's output). It sets variables, so it is
# never called inside $(...).
close_slot() {
  local cap="$1" grace="$2" left
  export_close_begin
  # One second is held back for the clock's granularity: the deadline and the reading are both truncated to whole seconds, so each
  # can be up to a second off, and the time left is never more than the truth minus this one second.
  left=$(( EXPORT_CLOSE_DEADLINE - $(now_s) - 1 - grace ))
  if (( left > cap )); then left="$cap"; fi
  if (( left >= 1 )); then CLOSE_SLOT="$left"; return 0; fi
  [[ "$EXPORT_CLOSE_SHORT" == 2 ]] || EXPORT_CLOSE_SHORT=1   # 2: already said
  return 1
}

# One psql call inside the close budget (compose_raw kills what is still running 10 s after its timeout, hence the grace of 10).
# Returns 124 when the budget has no time left for it.
db_sql_bounded() {
  close_slot 20 10 || return 124
  compose_raw owner-only --timeout "$CLOSE_SLOT" -- exec -T db psql -X -q -At -v ON_ERROR_STOP=1 -U prizecheck -d postgres
}

# db_query_bounded: SQL on stdin; its output lands in DB_OUT. Not a command substitution, so close_slot's flag survives.
db_query_bounded() {
  local rc=0
  DB_OUT=""
  db_sql_bounded >"$SNAP_DIR/close.out" 2>/dev/null || rc=$?
  [[ "$rc" != 0 ]] || DB_OUT="$(cat "$SNAP_DIR/close.out")"
  return "$rc"
}

# Revokes the export credential: no login, no password, already expired, and no session left. Up to three tries, each inside the
# close budget. This runs FIRST among the close steps that need Docker, so a credential cannot outlive the run because Docker is
# slow. Returns 1 (and says when the credential expires anyway) when the revoke cannot be confirmed.
export_revoke() {
  for _ in 1 2 3; do
    if db_sql_bounded >/dev/null 2>&1 <<EOF
DO \$\$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = '$EXPORT_ROLE') THEN
    ALTER ROLE $EXPORT_ROLE NOLOGIN PASSWORD NULL VALID UNTIL '-infinity';
  END IF;
END \$\$;
EOF
    then
      db_sql_bounded >/dev/null 2>&1 <<<"SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE usesysid = (SELECT oid FROM pg_roles WHERE rolname='$EXPORT_ROLE');" || true
      if db_query_bounded 2>/dev/null <<EOF
SELECT CASE WHEN NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$EXPORT_ROLE') THEN 1
            ELSE (SELECT count(*) FROM pg_authid WHERE rolname = '$EXPORT_ROLE' AND NOT rolcanlogin AND rolpassword IS NULL
                  AND rolvaliduntil <= now()) END;
EOF
      then
        [[ "$DB_OUT" != 1 ]] || return 0
      fi
    fi
    [[ "$EXPORT_CLOSE_SHORT" == 0 ]] || break
  done
  log "WARNING: could not confirm that the export credential is revoked; it expires on its own at ${EXPORT_EXPIRES:-the time recorded when the run opened it} (run: ALTER ROLE $EXPORT_ROLE NOLOGIN PASSWORD NULL)"
  return 1
}

# Until the export role has no session: rounds (at most 30) that terminate the role's sessions (a failed termination fails the
# round) and count what is left, inside the close budget. Returns 1, saying only how many are left, when the budget or the rounds
# run out.
export_settle() {
  local round left=""
  for ((round = 0; round < 30; round++)); do
    if db_sql_bounded >/dev/null 2>&1 <<<"SELECT count(pg_terminate_backend(pid)) FROM pg_stat_activity WHERE usesysid = (SELECT oid FROM pg_roles WHERE rolname='$EXPORT_ROLE');"; then
      if db_query_bounded <<<"SELECT count(*) FROM pg_stat_activity WHERE usesysid = (SELECT oid FROM pg_roles WHERE rolname='$EXPORT_ROLE');" && [[ "$DB_OUT" =~ ^[0-9]+$ ]]; then
        [[ "$DB_OUT" != 0 ]] || return 0
        left="$DB_OUT"
      fi
    fi
    close_slot 1 0 || break
    sleep 1
  done
  log "The export role still has ${left:-an unknown number of} session(s) when the close ended"
  return 1
}

# The two local steps of a cleanup. They never wait on Docker or on the budget.
export_remove_partial() {
  [[ -n "$EXPORT_PARTIAL" ]] || return 0
  rm -f -- "$EXPORT_PARTIAL" || { log "WARNING: could not remove the partial export"; return 1; }
}

export_empty_scratch() {
  [[ -n "$EXPORT_SCRATCH" && -d "$EXPORT_SCRATCH" && ! -L "$EXPORT_SCRATCH" ]] || return 0
  find "$EXPORT_SCRATCH" -mindepth 1 -delete || { log "WARNING: could not empty the export scratch directory"; return 1; }
}

# export_close MODE: closes the export, in an order that bounds the damage of a slow Docker. MODE cleanup (the EXIT trap) removes
# the partial file first, before any Docker call, and empties the scratch directory last, even when the budget is spent. MODE
# before-publish (the success path) only closes. Once the remote steps have all succeeded (EXPORT_CLOSED), a later call skips them.
# Returns 1 when any step failed (the reasons are logged).
export_close() {
  local mode="$1" failed=0 remote=0
  # From here a signal cannot cut the close short, on either path: the budget bounds it, and the exit cleanup runs after it. It is
  # recorded, not dropped: the run then ends without publishing (EXPORT_CANCELLED).
  trap 'EXPORT_CANCELLED=1' TERM INT HUP
  export_close_begin
  [[ "$mode" != cleanup ]] || export_remove_partial || failed=1
  if [[ "$EXPORT_CLOSED" != 1 ]]; then
    export_revoke || remote=1
    stop_labelled_and_confirm "$EXPORT_LABEL" --budget || remote=1
    export_settle || remote=1
    (( remote )) || EXPORT_CLOSED=1
  fi
  if [[ "$EXPORT_CLOSE_SHORT" == 1 ]]; then
    EXPORT_CLOSE_SHORT=2
    log "The export close ran out of its $EXPORT_CLOSE_BUDGET_SECONDS s budget"
  fi
  [[ "$mode" != cleanup ]] || export_empty_scratch || failed=1
  return $(( failed || remote ))
}

# SCRAM-SHA-256 verifier (RFC 7677 form, as PostgreSQL stores it) of the password on stdin: the server never sees the password, so
# no statement, error message or log can quote it. The password is read from stdin, never an argument.
scram_verifier() {
  # shellcheck disable=SC2016  # the program is Python, not shell
  python3 -c '
import base64, hashlib, hmac, os, sys
password = sys.stdin.read().rstrip("\n").encode()
salt = os.urandom(16)
salted = hashlib.pbkdf2_hmac("sha256", password, salt, 4096)
client = hmac.new(salted, b"Client Key", hashlib.sha256).digest()
server = hmac.new(salted, b"Server Key", hashlib.sha256).digest()
b64 = lambda data: base64.b64encode(data).decode()
print("SCRAM-SHA-256$4096:%s$%s:%s" % (b64(salt), b64(hashlib.sha256(client).digest()), b64(server)))
'
}

# utc_in SECONDS: the UTC time that far from now, as PostgreSQL reads it.
utc_in() {
  local at=$(( $(date -u +%s) + $1 ))
  date -u -d "@$at" '+%Y-%m-%d %H:%M:%S+00' 2>/dev/null || date -u -r "$at" '+%Y-%m-%d %H:%M:%S+00'
}

# The role and its grants (design: "Export (production, read-only)"): created NOLOGIN when absent, refused when it holds any
# privilege, membership or object, then granted by the release's own reviewed policy (staging_clone.py grants).
export_role_ready() {
  local out
  out="$(db_sql 2>/dev/null <<EOF
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = '$EXPORT_ROLE') THEN
    CREATE ROLE $EXPORT_ROLE NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END \$\$;
SELECT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)::int
       + (SELECT count(*) FROM pg_auth_members m WHERE m.member = r.oid OR m.roleid = r.oid)
       + (SELECT count(*) FROM pg_class WHERE relowner = r.oid)
       + (SELECT count(*) FROM pg_namespace WHERE nspowner = r.oid)
       + (SELECT count(*) FROM pg_database WHERE datdba = r.oid)
       + (SELECT count(*) FROM pg_proc WHERE proowner = r.oid)
       + (SELECT count(*) FROM pg_shdepend WHERE refclassid = 'pg_authid'::regclass AND refobjid = r.oid AND deptype = 'o')
  FROM pg_roles r WHERE r.rolname = '$EXPORT_ROLE';
EOF
)" || die "Could not create or check the export role"
  [[ "$out" == 0 ]] || die "the export role has privileges or memberships it must not have"
  compose run --rm --no-deps -T tools /app/scripts/staging_clone.py grants </dev/null || die "Could not grant the export role its read access"
}

cmd_clone_export() {
  [[ $# -eq 0 ]] || die "clone-export takes no arguments"
  read_environment
  [[ "$ENVIRONMENT" == prod ]] || die "clone-export is for the production host only"
  # xtrace would write the password to the journal.
  [[ "$-" != *x* && ":${SHELLOPTS:-}:" != *:xtrace:* ]] || die "clone-export refuses to run with shell tracing on"
  load_config
  [[ "$STAGING_EXPORT" == on ]] || die "clone-export is off: set STAGING_EXPORT=on in $ENV_FILE"
  export_dir_problem || die "$EXPORT_PROBLEM"
  ensure_export_scratch
  local lock_rc=0
  exec 6>"$STATE_DIR/clone-export.lock"
  flock -n 6 || lock_rc=$?
  case "$lock_rc" in
    0) ;;
    1) log "Another export holds $STATE_DIR/clone-export.lock; nothing to do"; return 0 ;;
    *) die "Could not take $STATE_DIR/clone-export.lock (flock exited $lock_rc)" ;;
  esac
  # Under the lock, no export is writing: a partial file still here is left over from a run that could not remove it.
  local stale n=0 dir
  while IFS= read -r stale; do
    [[ "${stale##*/}" =~ ^c[0-9]{8}t[0-9]{6}\.tar\.partial$ ]] || continue
    rm -f -- "$stale" && n=$((n + 1))
  done < <(find "$STAGING_EXPORT_DIR" -maxdepth 1 -type f -name 'c*.tar.partial')
  if (( n > 0 )); then log "Removed $n stale partial export(s)"; fi
  for dir in "$STAGING_EXPORT_DIR" "$EXPORT_SCRATCH"; do
    if [[ "$(free_kb "$dir")" -lt "$EXPORT_MIN_FREE_KB" ]]; then
      log "Skipping the export: less than 4 GiB free"
      exit 1
    fi
  done
  if [[ -z "$(read_state current)" ]]; then
    log "Nothing deployed yet; skipping the export"
    return 0
  fi
  if lock_held "$STATE_DIR/catalog-refresh.lock"; then
    log "A catalog refresh is running; skipping the export"
    return 0
  fi
  exec 9>"$STATE_DIR/deploy.lock"
  lock_rc=0
  flock -n 9 || lock_rc=$?
  case "$lock_rc" in
    0) ;;
    1) log "A deployment holds $STATE_DIR/deploy.lock; skipping the export"; return 0 ;;
    *) die "Could not take $STATE_DIR/deploy.lock (flock exited $lock_rc)" ;;
  esac
  local current; current="$(read_state current)"
  [[ -n "$current" ]] || { log "Nothing deployed yet; skipping the export"; return 0; }
  PRIZECHECK_IMAGE_TAG="$current"
  # From here every exit stops the export container, closes the role and removes the partial file (cleanup). A signal ends the run
  # through a real handler: the default termination would run the cleanup in the signal's own context, where bash cannot ignore the
  # repeat signals the close relies on (bash 3.2 dies on the second one).
  trap 'exit 143' TERM
  trap 'exit 130' INT
  trap 'exit 129' HUP
  EXPORT_ARMED=1
  bind_dataset_problem || die "$DATASET_PROBLEM"
  export_model_problem || die "$EXPORT_PROBLEM"
  [[ -n "$(compose ps -q db 2>/dev/null </dev/null || true)" ]] || die "No database container is running; the export does not start it"
  export_role_ready
  find "$EXPORT_SCRATCH" -mindepth 1 -delete || die "Could not empty $EXPORT_SCRATCH"
  local id verifier export_pid status=0
  id="c$(date -u +%Y%m%dt%H%M%S)"
  valid_dataset_id "$id" || die "Refusing a malformed export id"
  EXPORT_PARTIAL="$STAGING_EXPORT_DIR/$id.tar.partial"
  [[ ! -e "$EXPORT_PARTIAL" && ! -L "$EXPORT_PARTIAL" ]] || die "$EXPORT_PARTIAL already exists"
  # The cleartext password lives in a variable of this script's own (unset, so never exported, at the top of the script), is turned into a SCRAM-SHA-256 verifier
  # on python's stdin, and reaches nothing but the export client's environment, inside the launch subshell below. The SQL carries
  # only the verifier, so no statement, error or server log can quote the password.
  [[ "$-" != *a* && ":${SHELLOPTS:-}:" != *:allexport:* ]] || die "clone-export refuses to run with auto-export (set -a) on"
  EXPORT_RUN_SECRET="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
  [[ "$EXPORT_RUN_SECRET" =~ ^[0-9a-f]{64}$ ]] || die "Could not generate the export password"
  command -v python3 >/dev/null 2>&1 || die "python3 is required to open the export role"
  verifier="$(scram_verifier <<<"$EXPORT_RUN_SECRET")" || die "Could not prepare the export credential"
  [[ "$verifier" =~ ^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$ ]] || die "Could not prepare the export credential"
  # The login is always bounded: VALID UNTIL, set in the same statement as LOGIN, is the backstop if every cleanup step fails.
  EXPORT_EXPIRES="$(utc_in "$EXPORT_HARD_LIMIT_SECONDS")" || die "Could not compute the export credential's expiry"
  printf "ALTER ROLE %s LOGIN CONNECTION LIMIT 1 PASSWORD '%s' VALID UNTIL '%s';\n" "$EXPORT_ROLE" "$verifier" "$EXPORT_EXPIRES" | db_sql >/dev/null 2>&1 \
    || die "Could not open the export role for this run"
  # The child holds neither lock: a leaked fd would keep deploy.lock held for the whole export. The log file exists before the poll
  # below reads it (the child's own redirect could come after the first read).
  : >"$SNAP_DIR/export.err"
  ( export PRIZECHECK_EXPORT_PASSWORD="$EXPORT_RUN_SECRET"
    compose_raw owner-only --timeout 600 -- --profile export run --rm --no-deps -T clone-export
  ) >"$EXPORT_PARTIAL" 2>"$SNAP_DIR/export.err" </dev/null 6>&- 9>&- &
  export_pid=$!
  local i result opened=0
  for ((i = 0; i < 150; i++)); do
    result="$(awk '/^snapshot open$/ { print "open"; exit } /^(refused:|database error|unexpected)/ { print "failed"; exit }' "$SNAP_DIR/export.err")"
    if [[ "$result" == open ]]; then opened=1; break; fi
    [[ -z "$result" ]] || break
    if ! kill -0 "$export_pid" 2>/dev/null; then
      [[ "$(awk '/^snapshot open$/ { print "open"; exit }' "$SNAP_DIR/export.err")" != open ]] || opened=1
      break
    fi
    sleep 0.2
  done
  if [[ "$opened" != 1 ]]; then
    log "The export did not open its snapshot within 30 s; stopping it"
    exit 1
  fi
  # Closing the descriptor, not `flock -u 9`: unlocking would release the lock for every process sharing the open file, which
  # would also hide a descriptor a child had inherited.
  exec 9>&-
  log "Export snapshot open; deploy.lock released"
  wait "$export_pid" || status=$?
  local line
  while IFS= read -r line || [[ -n "$line" ]]; do log "export: $line"; done < "$SNAP_DIR/export.err"
  unset EXPORT_RUN_SECRET verifier
  # A failed exporter goes straight to the EXIT cleanup, which removes the partial file before any Docker call.
  if [[ "$status" != 0 ]]; then
    log "The export exited with status $status; latest.tar is unchanged"
    exit 1
  fi
  export_close before-publish || { log "Could not close the export role; not publishing"; exit 1; }
  # The close left its note-only handlers in place: restore the real ones, so a signal during the size check or the publish ends the
  # run instead of being recorded and ignored.
  trap 'exit 143' TERM
  trap 'exit 130' INT
  trap 'exit 129' HUP
  if [[ "$EXPORT_CANCELLED" == 1 ]]; then
    log "The export was cancelled while its role was closing; latest.tar is unchanged"
    exit 143
  fi
  local size=0
  if [[ ! -L "$EXPORT_PARTIAL" && -f "$EXPORT_PARTIAL" ]]; then size="$(file_size "$EXPORT_PARTIAL")"; fi
  if (( size < 1 || size > EXPORT_MAX_BYTES )) || [[ "$(head -c 13 -- "$EXPORT_PARTIAL")" != manifest.json ]]; then
    log "The export is not a tar of the expected size and shape; latest.tar is unchanged"
    exit 1
  fi
  export_dir_problem || { log "$EXPORT_PROBLEM; latest.tar is unchanged"; exit 1; }
  local publish_rc=0
  publish_artifact "$EXPORT_PARTIAL" "$STAGING_EXPORT_DIR/latest.tar" || publish_rc=$?
  case "$publish_rc" in
    0) log "Export published ($id)" ;;
    2) log "Export published ($id) but the directory could not be synced"; exit 1 ;;
    *) log "The export could not be published; latest.tar is unchanged"; exit 1 ;;
  esac
}

# --- clone-import and the dataset switch (dev) ----------------------------------------------------------------------------------
#
# Dev only, and only with STAGING_CLONE=on (design: docs/planning/dev-staging-clone/design.md, "Import (dev)"). clone-import (the timer)
# and clone-now (by hand) build a sanitized clone as a candidate dataset without serving it, then switch to it under the closed
# marker. The build holds clone.lock only; the switch also takes deploy.lock and dataset.lock and has one 5-minute budget. Every
# command run against a candidate prints only a fixed step name and a status: whatever the child prints goes to a root-only file.
IMPORT_ROLE=prizecheck_import
IMPORT_LABEL="prizecheck.job=clone-import"
IMPORT_STEPS="preflight load audit fixup migrate check init-store rule-rollout backfill rebind backfill-strict ready"
# The two backfill runs are the same script; the second one adds --strict, which fails on a recovery conflict or an undelivered target.
IMPORT_BACKFILL_STRICT_ARGS=(--strict)
CLONE_PAUSED_FILE="$STATE_DIR/clone-paused"
CLONE_LAST_FILE="$STATE_DIR/clone-last"
CLONE_STALE_HOURS=36
CLONE_DUMP_DAYS=14
SWITCH_SECONDS=300
CLONE_STALE_NOTE=""
IMPORT_PROBLEM=""
PULL_PROBLEM=""
CAPTURED=""
BUILD_ACTIVE=""
BUILD_PREVIOUS=""
BUILD_SNAPSHOT=""
BUILD_CURRENT=""
BUILD_NEW_SNAPSHOT=""
CANDIDATE=""
CLONE_MODE=""
# Fixed programs run in the candidate's API container (they print one fixed shape).
SMOKE_DB_PY='import os, psycopg
with psycopg.connect(os.environ["DATABASE_URL"], connect_timeout=5) as c:
    name = c.execute("SELECT current_database()").fetchone()[0]
print(name, int(os.path.exists(os.path.join(os.environ["PUBLIC_PROJECTION_DIR"], "current.json"))))'
SMOKE_HEALTH_PY="import urllib.request,sys; sys.exit(0 if urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=4).status == 200 else 1)"

# A refusal that writes nothing, not even the deploy log.
refuse() { printf '%s ERROR: %s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$*" >&2; exit 1; }

# The gates of every clone command that works on a clone: dev, with STAGING_CLONE=on. They come before any lock, container or file.
clone_gate() {
  read_environment
  [[ "$ENVIRONMENT" == dev ]] || refuse "$1 is for the dev host only"
  [[ "$STAGING_CLONE" == on ]] || refuse "$1 is off: set STAGING_CLONE=on in $ENV_FILE"
}

use_dataset() {
  if [[ "$1" == base ]]; then
    PRIZECHECK_DB=prizecheck; PRIZECHECK_PUBLIC_DIR=public
  else
    PRIZECHECK_DB="prizecheck_$1"; PRIZECHECK_PUBLIC_DIR="public_$1"
  fi
}

# --- Times -------------------------------------------------------------------------------------------------------------------
# GNU date first, then BSD date (the repository's tests run on a Mac).
utc_stamp_days_ago() {
  date -u -d "-$1 days" +%Y%m%dT%H%M%SZ 2>/dev/null || date -u -v-"$1"d +%Y%m%dT%H%M%SZ
}
utc_time_after_days() {
  date -u -d "+$1 days" +%Y-%m-%dT%H:%M:%SZ 2>/dev/null || date -u -v+"$1"d +%Y-%m-%dT%H:%M:%SZ
}
utc_epoch() {
  date -u -d "$1" +%s 2>/dev/null || date -u -j -f '%Y-%m-%dT%H:%M:%SZ' "$1" +%s
}

# state/clone-paused: one line, an expiry time. Prints `active <until>`, `expired` or `none`; returns 1 (printing nothing) for a file
# that is not exactly one real UTC time.
pause_state() {
  local file="$CLONE_PAUSED_FILE" line="" now
  if [[ ! -e "$file" && ! -L "$file" ]]; then printf 'none\n'; return 0; fi
  [[ -f "$file" && ! -L "$file" ]] || return 1
  IFS= read -r line < "$file" || true
  valid_utc_time "$line" || return 1
  printf '%s\n' "$line" | cmp -s - "$file" || return 1
  now="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if [[ "$line" < "$now" ]]; then printf 'expired\n'; else printf 'active %s\n' "$line"; fi
}

# True (0) unless the active dataset is a clone whose snapshot is over 36 hours old; then 1 with CLONE_STALE_NOTE set. Reads the
# pointer's fields as the caller has already read them (DATASET_ID, DATASET_SNAPSHOT).
clone_stale_problem() {
  CLONE_STALE_NOTE=""
  [[ "$ENVIRONMENT" == dev && "$DATASET_ID" != base && "$DATASET_SNAPSHOT" != - ]] || return 0
  local taken now
  taken="$(utc_epoch "$DATASET_SNAPSHOT")" || return 0
  now="$(date -u +%s)"
  if (( now - taken > CLONE_STALE_HOURS * 3600 )); then
    CLONE_STALE_NOTE="the clone is over $CLONE_STALE_HOURS h old"
    return 1
  fi
}

# --- Retention ---------------------------------------------------------------------------------------------------------------
# With the clone on, dumps and store archives whose file-name time is over 14 days old are removed, wherever they came from. Nothing
# else in the directory is touched. It never touches a database or a store.
prune_old_dumps() {
  [[ "$ENVIRONMENT" == dev && "$STAGING_CLONE" == on ]] || return 0
  local cutoff file name removed=0 failed=0 pattern='^([0-9]{8}T[0-9]{6}Z)-.+\.(dump|tar\.gz)$'
  cutoff="$(utc_stamp_days_ago "$CLONE_DUMP_DAYS")" || cutoff=""
  [[ "$cutoff" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || { log "Could not compute the retention cutoff; no dump was pruned"; return 1; }
  for file in "$BACKUP_DIR"/*; do
    [[ -f "$file" && ! -L "$file" ]] || continue
    name="${file##*/}"
    [[ "$name" =~ $pattern ]] || continue
    if [[ "${BASH_REMATCH[1]}" < "$cutoff" ]]; then
      if rm -f -- "$file"; then removed=$((removed + 1)); else failed=1; fi
    fi
  done
  if (( removed > 0 )); then log "Removed $removed dump file(s) older than $CLONE_DUMP_DAYS days"; fi
  return "$failed"
}

# --- Datasets: the database calls and the drops ------------------------------------------------------------------------------
# db_sql against one dataset's database: the name is validated before it reaches psql.
db_sql_in() {
  [[ "$1" =~ ^prizecheck(_c[0-9]{8}t[0-9]{6}|_riftbound(_restore)?)?$ ]] || die "Refusing a malformed database name"
  compose exec -T db psql -X -q -At -v ON_ERROR_STOP=1 -U prizecheck -d "$1"
}

# Drops every clone database and store directory but `base`, KEEP_A and KEEP_B (the active and the previous dataset). Names are
# found by pattern and checked again before they reach SQL or a path; `prizecheck` and `public` are never in either list. Returns 1
# (and logs) when a listing or a drop fails.
drop_unreferenced_datasets() {
  local keep_a="$1" keep_b="$2" names name id dir failed=0 pattern='^prizecheck_(c[0-9]{8}t[0-9]{6})$' dir_pattern='^public_(c[0-9]{8}t[0-9]{6})$'
  names="$(db_sql 2>/dev/null <<<"SELECT datname FROM pg_database WHERE datname ~ '^prizecheck_c[0-9]{8}t[0-9]{6}\$' ORDER BY 1;")" \
    || { log "Could not list the clone databases"; return 1; }
  while IFS= read -r name; do
    [[ "$name" =~ $pattern ]] || continue
    id="${BASH_REMATCH[1]}"
    valid_dataset_id "$id" || continue
    [[ "$id" != "$keep_a" && "$id" != "$keep_b" ]] || continue
    if db_sql >/dev/null 2>&1 <<<"DROP DATABASE IF EXISTS \"prizecheck_$id\" WITH (FORCE);"; then
      log "Dropped the unreferenced clone database $id"
    else
      log "Could not drop the clone database $id"; failed=1
    fi
  done <<<"$names"
  for dir in "$DATA_DIR"/public_c*; do
    [[ -d "$dir" && ! -L "$dir" ]] || continue
    [[ "${dir##*/}" =~ $dir_pattern ]] || continue
    id="${BASH_REMATCH[1]}"
    valid_dataset_id "$id" || continue
    [[ "$id" != "$keep_a" && "$id" != "$keep_b" ]] || continue
    if rm -rf -- "$dir"; then log "Removed the unreferenced clone store $id"; else log "Could not remove the clone store $id"; failed=1; fi
  done
  return "$failed"
}

# Drops one candidate that never became active: its database (WITH (FORCE)) and its store. Logs; returns 1 on a failure.
drop_candidate() {
  local id="$1" rc=0 dir
  valid_dataset_id "$id" && [[ "$id" != base ]] || return 1
  if ! db_sql >/dev/null 2>&1 <<<"DROP DATABASE IF EXISTS \"prizecheck_$id\" WITH (FORCE);"; then
    log "Could not drop the candidate database $id"; rc=1
  fi
  dir="$DATA_DIR/public_$id"
  if [[ -L "$dir" ]]; then
    log "The candidate store $id is a symlink; left as it is"; rc=1
  elif [[ -e "$dir" ]]; then
    rm -rf -- "$dir" || { log "Could not remove the candidate store $id"; rc=1; }
  fi
  if [[ "$rc" == 0 ]]; then log "Dropped the candidate $id"; fi
  return "$rc"
}

# --- The import role ---------------------------------------------------------------------------------------------------------
# Created NOLOGIN when absent, given the five server-log defaults every time, and refused when it holds any privilege, membership,
# database or parameter right it must not have. It logs in only during a build, with a per-run password.
import_role_ready() {
  local out
  out="$(db_sql 2>/dev/null <<EOF
DO \$\$ BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname = 'prizecheck_import') THEN
    CREATE ROLE prizecheck_import NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS;
  END IF;
END \$\$;
ALTER ROLE prizecheck_import SET log_min_messages = panic;
ALTER ROLE prizecheck_import SET log_min_error_statement = panic;
ALTER ROLE prizecheck_import SET log_error_verbosity = terse;
ALTER ROLE prizecheck_import SET log_statement = none;
ALTER ROLE prizecheck_import SET log_min_duration_statement = -1;
SELECT (r.rolsuper OR r.rolcreatedb OR r.rolcreaterole OR r.rolreplication OR r.rolbypassrls)::int
       + (SELECT count(*) FROM pg_auth_members m WHERE m.member = r.oid OR m.roleid = r.oid)
       + (SELECT count(*) FROM pg_database WHERE datdba = r.oid)
       + (SELECT count(*) FROM unnest(ARRAY['log_min_messages', 'log_min_error_statement', 'log_error_verbosity', 'log_statement',
                                            'log_min_duration_statement']) AS p WHERE has_parameter_privilege('prizecheck_import', p, 'SET'))
  FROM pg_roles r WHERE r.rolname = 'prizecheck_import';
EOF
)" || die "Could not create or check the import role"
  [[ "$out" == 0 ]] || die "the import role has privileges, memberships or databases it must not have"
}

# Opens the role for this run: a fresh 64-hex password, sent as a SCRAM-SHA-256 verifier on psql's stdin (so no statement, error or
# server log can quote it), valid for six hours at most.
import_open_role() {
  local verifier
  [[ "$-" != *a* && ":${SHELLOPTS:-}:" != *:allexport:* ]] || die "clone-import refuses to run with auto-export (set -a) on"
  IMPORT_RUN_SECRET="$(od -An -tx1 -N32 /dev/urandom | tr -d ' \n')"
  [[ "$IMPORT_RUN_SECRET" =~ ^[0-9a-f]{64}$ ]] || die "Could not generate the import password"
  command -v python3 >/dev/null 2>&1 || die "python3 is required to open the import role"
  verifier="$(scram_verifier <<<"$IMPORT_RUN_SECRET")" || die "Could not prepare the import credential"
  [[ "$verifier" =~ ^SCRAM-SHA-256\$4096:[A-Za-z0-9+/=]+\$[A-Za-z0-9+/=]+:[A-Za-z0-9+/=]+$ ]] || die "Could not prepare the import credential"
  printf "ALTER ROLE %s LOGIN PASSWORD '%s' VALID UNTIL '%s';\n" "$IMPORT_ROLE" "$verifier" "$(utc_in 21600)" | db_sql >/dev/null 2>&1 \
    || die "Could not open the import role for this run"
}

# The artifact's scratch directory: a real directory owned by root, group the API's, mode 750 (the import container reads it
# read-only). setup makes it when STAGING_CLONE=on, and every build repairs it.
ensure_import_scratch() {
  local dir="$DATA_DIR/clone-import-tmp" uid trusted=0 u
  if [[ -L "$dir" || ( -e "$dir" && ! -d "$dir" ) ]]; then
    die "$dir must be a directory, not a symlink or a file"
  fi
  mkdir -p -- "$dir"
  chown "0:$API_UID" "$dir"
  chmod 750 "$dir"
  uid="$(file_owner "$dir")"
  for u in $EXPORT_TRUSTED_UIDS; do
    if [[ "$uid" == "$u" ]]; then trusted=1; fi
  done
  if [[ -L "$dir" || ! -d "$dir" || "$trusted" != 1 || "$(file_mode "$dir")" != 750 ]]; then
    die "$dir must be a directory owned by root with mode 750"
  fi
}

# pull_file_problem PATH NAME MASK: a regular file (not a symlink) owned by root whose mode has none of the MASK bits. Sets
# PULL_PROBLEM; never prints a path's content.
pull_file_problem() {
  local path="$1" name="$2" mask="$3" uid trusted=0 u
  if [[ ! -f "$path" || -L "$path" ]]; then PULL_PROBLEM="$name must be a regular file, not a symlink"; return 1; fi
  uid="$(file_owner "$path")"
  for u in $EXPORT_TRUSTED_UIDS; do
    if [[ "$uid" == "$u" ]]; then trusted=1; fi
  done
  if [[ "$trusted" != 1 ]]; then PULL_PROBLEM="$name must be owned by root"; return 1; fi
  if (( 8#$(file_mode "$path") & 8#$mask )); then PULL_PROBLEM="$name has a mode that is too open"; return 1; fi
}

# The clone-import service as Compose renders it for --profile import, under the candidate pair, must be exactly the isolated one in
# compose.deploy.yml: read-only, no logging, the database network only, no port, the candidate's own database, three binds. Returns 1
# with IMPORT_PROBLEM set; never prints a rendered value (DATABASE_URL holds the password's place).
import_model_problem() {
  local config path value base="services/clone-import" names entries count i source target kind ro art=0 store=0 scratch=0
  local want_db="$PRIZECHECK_DB" want_store="$PRIZECHECK_PUBLIC_DIR"
  # The service is checked for the pair this command renders it under: the globals, or the candidate's own when a caller has set them.
  IMPORT_PROBLEM="The clone-import service does not render as compose.deploy.yml defines it; check $COMPOSE_FILE"
  if ! config="$(compose_raw owner-only -- --profile import config --format json 2>/dev/null)"; then
    IMPORT_PROBLEM="Docker Compose cannot render the clone-import service; check $ENV_FILE"; return 1
  fi
  MODEL_FLAT="$(flatten_model <<<"$config")"
  [[ -n "$(model_paths "^$base/")" ]] || return 1
  [[ "$(model_get "$base/read_only")" == true && "$(model_get "$base/logging/driver")" == none ]] || return 1
  names="$(model_paths "^$base/networks/" | awk -F/ '{ print $4 }' | sort -u | tr '\n' ' ')"
  [[ "$names" == "backend " && -z "$(model_paths "^$base/ports")" ]] || return 1
  value="$(model_get "$base/environment/DATABASE_URL")"
  [[ "$value" == "postgresql://$IMPORT_ROLE:"* && "$value" == *"@db:5432/$want_db" ]] || return 1
  [[ "$(model_get "$base/environment/STAGING_CLONE_PREFLIGHT")" == import ]] || return 1
  model_has "$base/environment/OWNER_EMAIL" || return 1
  entries="$(model_paths "^$base/volumes/" | awk -F/ '{ print $4 }' | sort -u | tr '\n' ' ')"
  [[ "$entries" == "0 1 2 " ]] || return 1
  for i in 0 1 2; do
    kind="$(model_get "$base/volumes/$i/type")"; source="$(model_get "$base/volumes/$i/source")"
    target="$(model_get "$base/volumes/$i/target")"; ro="$(model_get "$base/volumes/$i/read_only")"
    [[ "$kind" == bind ]] || return 1
    case "$target" in
      /var/lib/prizecheck/art) [[ "$source" == "$DATA_DIR/art" && "$ro" != true ]] || return 1; art=$((art + 1)) ;;
      /var/lib/prizecheck/public) [[ "$source" == "$DATA_DIR/$want_store" && "$ro" != true ]] || return 1; store=$((store + 1)) ;;
      /var/tmp/clone-import) [[ "$source" == "$DATA_DIR/clone-import-tmp" && "$ro" == true ]] || return 1; scratch=$((scratch + 1)) ;;
      *) return 1 ;;
    esac
  done
  [[ "$art" == 1 && "$store" == 1 && "$scratch" == 1 ]] || return 1
  count=0
  for path in $(model_paths "^$base/cap_drop/[0-9]+\$"); do if [[ "$(model_get "$path")" == ALL ]]; then count=$((count + 1)); fi; done
  [[ "$count" -ge 1 ]] || return 1
  count=0
  for path in $(model_paths "^$base/security_opt/[0-9]+\$"); do if [[ "$(model_get "$path")" == no-new-privileges:true ]]; then count=$((count + 1)); fi; done
  [[ "$count" -ge 1 ]] || return 1
  [[ "$(model_get "$base/entrypoint/0")" == python && -z "$(model_paths "^$base/entrypoint/1")" ]] || return 1
  [[ "$(model_get "$base/labels/prizecheck.job")" == clone-import ]] || return 1
  IMPORT_PROBLEM=""
}

# --- Child output ------------------------------------------------------------------------------------------------------------
# candidate_step NAME -- ARGS...: the only way a command runs against a candidate. NAME is one of the fixed steps; the child's
# stdout and stderr go to the root-only output file, never to this script's output or the journal, and the child holds none of this
# script's locks. The script prints the step name and a status, then dies on a failure. It never reads, prints or greps the file.
candidate_step() {
  local name="$1" rc=0
  shift
  [[ "${1:-}" == -- ]] || die "unknown clone step"
  shift
  case " $IMPORT_STEPS " in *" $name "*) ;; *) die "unknown clone step" ;; esac
  printf '== %s ==\n' "$name" >>"$IMPORT_OUT"
  # shellcheck disable=SC2030,SC2031 # the secret is exported only inside this subshell, on purpose: the parent never holds it in its environment
  ( export PRIZECHECK_IMPORT_PASSWORD="${IMPORT_RUN_SECRET:-}"; compose --profile import run --rm --no-deps -T clone-import "$@" ) \
    </dev/null >>"$IMPORT_OUT" 2>&1 5>&- 7>&- 9>&- || rc=$?
  if [[ "$rc" == 0 ]]; then
    log "clone step $name: ok"
  else
    log "clone step $name: failed (status $rc)"
    die "The clone build stopped at step $name; dev keeps serving $BUILD_ACTIVE"
  fi
}

# candidate_capture snapshot-time -- ARGS...: as candidate_step, except the child's stdout is returned in CAPTURED (its stderr goes
# to the output file). Only the snapshot time is read this way.
candidate_capture() {
  local name="$1" rc=0
  shift
  [[ "${1:-}" == -- && "$name" == snapshot-time ]] || die "unknown clone step"
  shift
  printf '== %s ==\n' "$name" >>"$IMPORT_OUT"
  # shellcheck disable=SC2030,SC2031 # the secret is exported only inside this subshell, on purpose: the parent never holds it in its environment
  CAPTURED="$( ( export PRIZECHECK_IMPORT_PASSWORD="${IMPORT_RUN_SECRET:-}"; compose --profile import run --rm --no-deps -T clone-import "$@" ) \
    </dev/null 2>>"$IMPORT_OUT" 5>&- 7>&- 9>&- )" || rc=$?
  if [[ "$rc" == 0 ]]; then
    log "clone step $name: ok"
  else
    CAPTURED=""
    log "clone step $name: failed (status $rc)"
    die "The clone build stopped at step $name; dev keeps serving $BUILD_ACTIVE"
  fi
}

# --- Cleanup -----------------------------------------------------------------------------------------------------------------
# Stops and confirms twice (3 s apart) when a client was killed at a deadline: a daemon start already accepted can still land after.
stop_settled() {
  stop_and_confirm || return 1
  if [[ "$KILLED_CLIENT" == 1 ]]; then
    sleep 3
    stop_and_confirm || return 1
  fi
}

# The EXIT cleanup of a clone build (see cleanup). Never disarmed; idempotent; returns 1 when any step failed.
import_cleanup() {
  local rc="$1" failed=0 scratch="$DATA_DIR/clone-import-tmp"
  trap '' TERM INT HUP
  unset SWITCH_DEADLINE
  stop_labelled_and_confirm "$IMPORT_LABEL" || failed=1
  unset IMPORT_RUN_SECRET
  if ! db_sql >/dev/null 2>&1 <<EOF
DO \$\$ BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'prizecheck_import') THEN
    ALTER ROLE prizecheck_import NOLOGIN PASSWORD NULL;
  END IF;
END \$\$;
EOF
  then
    log "WARNING: could not close the import role; run: ALTER ROLE $IMPORT_ROLE NOLOGIN PASSWORD NULL"; failed=1
  fi
  if [[ -n "$IMPORT_PARTIAL" ]]; then rm -f -- "$IMPORT_PARTIAL" || failed=1; fi
  # The artifact never outlives the run; the output file stays after a failure, for the operator to read.
  if [[ ! -L "$scratch" ]]; then rm -f -- "$scratch/artifact.tar" || failed=1; fi
  if [[ "$rc" == 0 ]]; then rm -f -- "$IMPORT_OUT" || failed=1; fi
  # A candidate that never became the active dataset is dropped now, so rows nobody has audited do not sit in a database for a day.
  if [[ "$rc" != 0 && -n "$IMPORT_CANDIDATE" ]]; then
    if read_dataset_problem; then
      if [[ "$DATASET_ID" != "$IMPORT_CANDIDATE" ]]; then drop_candidate "$IMPORT_CANDIDATE" || failed=1; fi
    else
      log "The pointer cannot be read; the candidate $IMPORT_CANDIDATE is left for the next run"; failed=1
    fi
  fi
  return "$failed"
}

# The previous run's artifact and output file are removed first, by whoever holds clone.lock next.
clone_remove_leftovers() {
  local scratch="$DATA_DIR/clone-import-tmp"
  if [[ -d "$scratch" && ! -L "$scratch" ]]; then
    rm -f -- "$scratch/artifact.tar" "$scratch/artifact.tar.partial" || die "Could not remove the previous artifact"
  fi
  rm -f -- "$IMPORT_OUT" || die "Could not remove the previous output file"
}

# Takes clone.lock (fd 5, non-blocking). Returns 1 when another clone command holds it; dies when the lock cannot be probed.
clone_lock() {
  local rc=0
  exec 5>"$STATE_DIR/clone.lock"
  flock -n 5 || rc=$?
  case "$rc" in
    0) return 0 ;;
    1) return 1 ;;
    *) die "Could not take $STATE_DIR/clone.lock (flock exited $rc)" ;;
  esac
}

# --- The build ---------------------------------------------------------------------------------------------------------------
run_clone_build() {
  local scratch="$DATA_DIR/clone-import-tmp" partial artifact size_bytes size_kb need active_kb free collate ctype id lc
  # B1: the pointer is read without a lock: only a switch moves it, and a switch needs clone.lock.
  read_dataset_problem || die "$DATASET_PROBLEM"
  BUILD_ACTIVE="$DATASET_ID"; BUILD_PREVIOUS="$DATASET_PREVIOUS"; BUILD_SNAPSHOT="$DATASET_SNAPSHOT"
  BUILD_CURRENT="$(read_state current)"
  if [[ -z "$BUILD_CURRENT" ]]; then
    log "Nothing deployed yet; skipping the clone"
    exit 0
  fi
  # B2
  CANDIDATE="c$(date -u +%Y%m%dt%H%M%S)"
  valid_dataset_id "$CANDIDATE" && [[ "$CANDIDATE" != base ]] || die "Refusing a malformed candidate id"
  if [[ "$CANDIDATE" == "$BUILD_ACTIVE" || "$CANDIDATE" == "$BUILD_PREVIOUS" ]]; then
    die "A dataset with this id exists; try again in a second"
  fi
  dataset_guard "$CANDIDATE"
  # B3: from here every exit runs the cleanup. The output file exists, private, before anything writes to it.
  IMPORT_CANDIDATE="$CANDIDATE"
  IMPORT_ARMED=1
  trap 'exit 143' TERM
  trap 'exit 130' INT
  trap 'exit 129' HUP
  ( umask 077; : >"$IMPORT_OUT" ) || die "Could not create the output file"
  # B4
  PRIZECHECK_IMAGE_TAG="$BUILD_CURRENT"
  [[ -n "$(compose ps -q db 2>/dev/null </dev/null || true)" ]] || die "No database container is running; the clone does not start it"
  # B5, B6
  drop_unreferenced_datasets "$BUILD_ACTIVE" "$BUILD_PREVIOUS" || die "Could not drop the unreferenced clone datasets"
  import_role_ready
  # B7: fetch. The word `artifact` is fixed; the forced command on the other side ignores it.
  ensure_import_scratch
  pull_file_problem "$STAGING_PULL_KEY" STAGING_PULL_KEY 077 || die "$PULL_PROBLEM"
  pull_file_problem "$STAGING_PULL_KNOWN_HOSTS" STAGING_PULL_KNOWN_HOSTS 022 || die "$PULL_PROBLEM"
  partial="$scratch/artifact.tar.partial"
  artifact="$scratch/artifact.tar"
  [[ ! -e "$partial" && ! -L "$partial" ]] || die "$partial already exists"
  ( umask 077; : >"$partial" ) || die "Could not create the partial artifact"
  IMPORT_PARTIAL="$partial"
  local pipe_status=()
  set +e
  timeout --kill-after=10s 1800 ssh -F /dev/null -i "$STAGING_PULL_KEY" -o IdentitiesOnly=yes -o BatchMode=yes \
    -o StrictHostKeyChecking=yes -o UserKnownHostsFile="$STAGING_PULL_KNOWN_HOSTS" -o GlobalKnownHostsFile=/dev/null \
    -o ConnectTimeout=15 -o ServerAliveInterval=15 -o ServerAliveCountMax=4 -o ClearAllForwardings=yes -o RequestTTY=no \
    -T -- "$STAGING_PULL_DEST" artifact </dev/null 2>>"$IMPORT_OUT" 5>&- | head -c "$((EXPORT_MAX_BYTES + 1))" >"$partial"
  pipe_status=("${PIPESTATUS[@]}")
  set -e
  size_bytes="$(file_size "$partial")" || die "Could not read the partial artifact"
  if (( size_bytes > EXPORT_MAX_BYTES )); then
    die "the artifact passes the size cap"
  fi
  [[ "${pipe_status[0]}" == 0 ]] || { log "clone step fetch: failed"; die "The clone build stopped at step fetch; dev keeps serving $BUILD_ACTIVE"; }
  (( size_bytes >= 1 )) || { log "clone step fetch: failed (empty)"; die "The clone build stopped at step fetch; dev keeps serving $BUILD_ACTIVE"; }
  publish_artifact "$partial" "$artifact" || die "Could not publish the fetched artifact"
  IMPORT_PARTIAL=""
  log "clone step fetch: ok"
  # B8: the snapshot time is the one thing read from a child (stdout: exactly one line of a real UTC time). The service is checked
  # first, for the pair this command renders it under, like every other candidate command.
  import_model_problem || die "$IMPORT_PROBLEM"
  candidate_capture snapshot-time -- /app/scripts/staging_clone.py snapshot-time /var/tmp/clone-import/artifact.tar
  if [[ "$CAPTURED" == *$'\n'* ]] || ! valid_utc_time "$CAPTURED"; then die "The artifact's snapshot time is not a real UTC time"; fi
  BUILD_NEW_SNAPSHOT="$CAPTURED"
  if [[ "$CLONE_MODE" == scheduled ]]; then
    if [[ "$BUILD_SNAPSHOT" != - ]] && ! (( $(utc_epoch "$BUILD_NEW_SNAPSHOT") > $(utc_epoch "$BUILD_SNAPSHOT") )); then
      log "No newer snapshot; nothing to do"
      exit 0
    fi
  elif [[ "$BUILD_SNAPSHOT" != - ]] && (( $(utc_epoch "$BUILD_NEW_SNAPSHOT") < $(utc_epoch "$BUILD_SNAPSHOT") )); then
    die "the artifact is older than the active clone"
  fi
  # B9: disk. The filesystem of the database needs twice the active database plus the artifact.
  size_kb=$(( ($(file_size "$artifact") + 1023) / 1024 ))
  if [[ "$BUILD_ACTIVE" == base ]]; then id=prizecheck; else id="prizecheck_$BUILD_ACTIVE"; fi
  db_int "SELECT pg_database_size(datname) / 1024 FROM pg_database WHERE datname = '$id';" || die "Could not measure the active database"
  active_kb="$DB_INT"
  need=$(( 2 * active_kb + size_kb ))
  free="$(free_kb "$DATA_DIR/postgres")"
  if [[ ! "$free" =~ ^[0-9]+$ ]] || (( free < need )); then
    log "Not enough free disk for a clone"
    exit 1
  fi
  # B10: the candidate.
  lc="$(db_sql 2>/dev/null <<<"SELECT datcollate || '|' || datctype FROM pg_database WHERE datname = 'prizecheck';")" || die "Could not read the database locale"
  collate="${lc%%|*}"; ctype="${lc#*|}"
  [[ "$collate" =~ ^[A-Za-z0-9._@-]+$ && "$ctype" =~ ^[A-Za-z0-9._@-]+$ ]] || die "The database locale is not a plain name"
  db_sql >/dev/null 2>&1 <<<"CREATE DATABASE \"prizecheck_$CANDIDATE\" OWNER $IMPORT_ROLE TEMPLATE template0 ENCODING 'UTF8' LC_COLLATE '$collate' LC_CTYPE '$ctype';" \
    || die "Could not create the candidate database"
  riftbound_keep_out "prizecheck_$CANDIDATE" || die "Could not close the candidate database to Riftbound's role"
  [[ ! -e "$DATA_DIR/public_$CANDIDATE" && ! -L "$DATA_DIR/public_$CANDIDATE" ]] || die "$DATA_DIR/public_$CANDIDATE already exists"
  mkdir -m 700 -- "$DATA_DIR/public_$CANDIDATE" || die "Could not create the candidate store"
  chown "$API_UID:$API_UID" "$DATA_DIR/public_$CANDIDATE"
  chmod 700 "$DATA_DIR/public_$CANDIDATE"
  build_candidate_steps
  # B12
  db_sql >/dev/null 2>&1 <<<"ALTER ROLE $IMPORT_ROLE NOLOGIN PASSWORD NULL;" || die "Could not close the import role"
  [[ "$(db_sql 2>/dev/null <<<"SELECT (SELECT count(*) FROM pg_roles WHERE rolname = '$IMPORT_ROLE' AND rolcanlogin) || '|' || (SELECT count(*) FROM pg_stat_activity WHERE usename = '$IMPORT_ROLE');")" == "0|0" ]] \
    || die "The import role is still open"
  # B13
  rm -f -- "$artifact" "$IMPORT_OUT"
  log "The clone $CANDIDATE is built (snapshot $BUILD_NEW_SNAPSHOT)"
}

# B10 (model check, then the login) and B11 (every candidate step), under the candidate pair.
build_candidate_steps() {
  local PRIZECHECK_DB="prizecheck_$CANDIDATE" PRIZECHECK_PUBLIC_DIR="public_$CANDIDATE"
  import_model_problem || die "$IMPORT_PROBLEM"
  import_open_role
  local py=/app/scripts/staging_clone.py
  candidate_step preflight -- "$py" preflight
  candidate_step load -- "$py" load /var/tmp/clone-import/artifact.tar
  candidate_step audit -- "$py" audit /var/tmp/clone-import/artifact.tar
  candidate_step fixup -- "$py" fixup
  candidate_step preflight -- "$py" preflight
  candidate_step migrate -- /app/scripts/migrate.py
  candidate_step check -- "$py" check
  candidate_step preflight -- "$py" preflight
  candidate_step init-store -- /app/scripts/init_public_projection.py
  candidate_step preflight -- "$py" preflight
  candidate_step rule-rollout -- /app/scripts/rule_rollout.py resume
  candidate_step preflight -- "$py" preflight
  candidate_step backfill -- /app/scripts/backfill_public_catalog.py
  candidate_step preflight -- "$py" preflight
  candidate_step rebind -- /app/scripts/price_import_job.py --rebind-only
  candidate_step preflight -- "$py" preflight
  candidate_step backfill-strict -- /app/scripts/backfill_public_catalog.py ${IMPORT_BACKFILL_STRICT_ARGS[@]+"${IMPORT_BACKFILL_STRICT_ARGS[@]}"}
  candidate_step ready -- "$py" ready
}

# --- The candidate smoke -----------------------------------------------------------------------------------------------------
# Under the pair PRIZECHECK_DB/PRIZECHECK_PUBLIC_DIR names, with the API and the gateway up on it (never the web service): the API
# reads dataset $1's database and a store with a current.json, mounts that dataset's store directory, the gateway names the same
# database, the health route answers and a price reads back. Returns 1 with the reason logged; prints no value.
candidate_smoke() {
  local id="$1" db=prizecheck store=public out mount
  if [[ "$id" != base ]]; then db="prizecheck_$id"; store="public_$id"; fi
  out="$(compose exec -T api python -c "$SMOKE_DB_PY" </dev/null 2>/dev/null)" || { log "Candidate smoke: the API cannot read its database"; return 1; }
  [[ "$out" == "$db 1" ]] || { log "Candidate smoke: the API serves another dataset or a store without a current.json"; return 1; }
  mount="$(run_docker -- inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/prizecheck/public"}}{{.Source}}{{end}}{{end}}' \
    "$(compose ps -q api </dev/null)" 2>/dev/null </dev/null)" || { log "Candidate smoke: cannot inspect the API's store mount"; return 1; }
  [[ "$mount" == "$DATA_DIR/$store" ]] || { log "Candidate smoke: the API mounts another store directory"; return 1; }
  out="$(compose exec -T auth printenv DATABASE_URL </dev/null 2>/dev/null)" || { log "Candidate smoke: the gateway's database is unreadable"; return 1; }
  [[ "$out" == *"@db:5432/$db" ]] || { log "Candidate smoke: the gateway names another database"; return 1; }
  compose exec -T api python -c "$SMOKE_HEALTH_PY" </dev/null >/dev/null 2>&1 || { log "Candidate smoke: the API health route did not answer"; return 1; }
  compose exec -T api python /app/scripts/staging_clone.py smoke-price </dev/null >/dev/null 2>&1 || { log "Candidate smoke: no price reads back"; return 1; }
}

# --- The switch --------------------------------------------------------------------------------------------------------------
# A failure before the pointer commit (S5): the old pair serves again (recover_dataset starts it and clears the marker only when it
# passes), the candidate is dropped and the failure is recorded. Exits 1. If recovery fails it dies, and the marker and the stopped
# application stay.
switch_fail() {
  local step="$1"
  unset SWITCH_DEADLINE
  # S5 can fail after the rename (the directory sync): the pointer may already name the candidate. Read it again, and recover and
  # drop only while it still names the dataset this run started from; otherwise nothing is dropped and the marker stays, so the
  # next clone-recover serves whichever pair the pointer names.
  if ! read_dataset_problem; then
    die "The switch failed at step $step and the pointer cannot be read ($DATASET_PROBLEM); the closed marker and the candidate stay"
  fi
  if [[ "$DATASET_ID" != "$BUILD_ACTIVE" ]]; then
    die "The switch failed at step $step but the pointer names dataset $DATASET_ID; the closed marker and the candidate stay, run clone-recover"
  fi
  log "The switch failed at step $step; restoring dataset $BUILD_ACTIVE"
  use_dataset "$BUILD_ACTIVE"
  DATASET_ID="$BUILD_ACTIVE"
  stop_settled || die "Could not stop and confirm every container; the closed marker stays"
  recover_dataset
  drop_candidate "$CANDIDATE" || true
  replace_file "$CLONE_LAST_FILE" "failed $step $(date -u +%Y-%m-%dT%H:%M:%SZ)" || log "Could not record state/clone-last"
  exit 1
}

# Between steps: the 5-minute budget.
switch_deadline_check() {
  if (( $(date +%s) >= SWITCH_DEADLINE )); then
    KILLED_CLIENT=1
    log "ERROR: the switch passed its 5 minutes"
    return 1
  fi
}

# S3: the import role owns exactly the candidate database; it is handed to the app role with everything in it, and the options the
# load set on every table (autovacuum off) are reset.
switch_handover() {
  local db="prizecheck_$CANDIDATE" out
  out="$(db_sql 2>/dev/null <<<"SELECT count(*) FILTER (WHERE datname = '$db') || '|' || count(*) FROM pg_database WHERE datdba = (SELECT oid FROM pg_roles WHERE rolname = '$IMPORT_ROLE');")" || return 1
  [[ "$out" == "1|1" ]] || { log "The import role does not own exactly the candidate database"; return 1; }
  db_sql_in "$db" >/dev/null 2>&1 <<<"REASSIGN OWNED BY $IMPORT_ROLE TO prizecheck;" || return 1
  db_sql_in "$db" >/dev/null 2>&1 <<'SQL' || return 1
DO $$ DECLARE r record; BEGIN
  FOR r IN SELECT n.nspname AS schema_name, c.relname AS table_name
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE n.nspname = 'public' AND c.relkind IN ('r', 'p', 'm') AND c.reloptions @> ARRAY['autovacuum_enabled=false']
  LOOP
    EXECUTE format('ALTER TABLE %I.%I RESET (autovacuum_enabled, toast.autovacuum_enabled)', r.schema_name, r.table_name);
  END LOOP;
END $$;
SQL
}

# S4: the API and the gateway on the candidate pair, then the candidate smoke.
switch_candidate_smoke() {
  use_dataset "$CANDIDATE"
  compose up -d --no-deps --wait --wait-timeout 120 api auth || { log "The candidate's API and gateway did not become healthy"; return 1; }
  candidate_smoke "$CANDIDATE"
}

run_clone_switch() {
  local rc=0 snapshot="$BUILD_NEW_SNAPSHOT" paused late=0
  # S0: the locks, in order: deploy.lock (non-blocking), then dataset.lock (60 s). Then the 5-minute budget.
  exec 9>"$STATE_DIR/deploy.lock"
  flock -n 9 || rc=$?
  case "$rc" in
    0) ;;
    1) log "A deployment is running; the candidate is dropped at the next run"; exit 1 ;;
    *) die "Could not take $STATE_DIR/deploy.lock (flock exited $rc)" ;;
  esac
  dataset_lock_exclusive
  SWITCH_DEADLINE=$(( $(date +%s) + SWITCH_SECONDS ))
  DATASET_BOUND=""
  bind_dataset_problem || die "$DATASET_PROBLEM"
  [[ "$DATASET_ID" == "$BUILD_ACTIVE" ]] || die "state/dataset changed during the build"
  # S1: a pause or a release that arrived during the build stops the switch before the marker is written.
  paused="$(pause_state)" || die "state/clone-paused is malformed; run clone-resume"
  if [[ "$paused" == active* ]]; then
    log "Cloning was paused during the build"; exit 1
  fi
  if [[ "$(read_state current)" != "$BUILD_CURRENT" ]]; then
    log "A release was deployed during the build"; exit 1
  fi
  # S2: armed before the marker is written; only clear_marker disarms.
  MARKED_RUN=1
  : > "$CLOSED_MARKER"
  sync "$STATE_DIR"
  stop_and_confirm || die "Could not stop and confirm every container; the closed marker stays"
  switch_deadline_check || switch_fail S2
  # S3, S4
  switch_handover || switch_fail S3
  switch_deadline_check || switch_fail S3
  switch_candidate_smoke || switch_fail S4
  switch_deadline_check || switch_fail S4
  # S5: the commit point.
  replace_file "$DATASET_FILE" "$CANDIDATE $BUILD_ACTIVE $snapshot" || switch_fail S5
  DATASET_ID="$CANDIDATE"; DATASET_BOUND="$CANDIDATE"
  # S6: past the commit nothing goes back: a failure dies armed, the marker stays, and recovery starts the new pair.
  start_release "$BUILD_CURRENT" || die "The new dataset $CANDIDATE did not start; the closed marker stays (clone-recover retries; clone-rollback returns to the previous dataset)"
  # S7
  clear_marker
  unset SWITCH_DEADLINE
  # S8, S9
  replace_file "$CLONE_LAST_FILE" "ok $CANDIDATE $snapshot $(date -u +%Y-%m-%dT%H:%M:%SZ)" || { log "Could not record state/clone-last"; late=1; }
  exec 7>&- 9>&-
  DATASET_LOCK_HELD=""
  drop_unreferenced_datasets "$CANDIDATE" "$BUILD_ACTIVE" || { log "Could not drop every unreferenced dataset"; late=1; }
  log "Serving dataset $CANDIDATE (snapshot $snapshot)"
  return "$late"
}

# --- The commands ------------------------------------------------------------------------------------------------------------
# The shared start of clone-import and clone-now.
clone_build_and_switch() {
  CLONE_MODE="$1"
  local paused
  [[ "$-" != *x* && ":${SHELLOPTS:-}:" != *:xtrace:* ]] || refuse "clone-import refuses to run with shell tracing on"
  load_config
  if ! clone_lock; then
    log "Another clone command is running"
    if [[ "$CLONE_MODE" == manual ]]; then exit 1; fi
    exit 0
  fi
  clone_remove_leftovers
  prune_old_dumps || log "WARNING: the dump pruning failed"
  # Recover first: a switch that did not finish leaves the marker, and nothing else may run on a dataset until it is recovered.
  exec 9>"$STATE_DIR/deploy.lock"
  flock -w 120 9 || die "Another deployment holds $STATE_DIR/deploy.lock"
  dataset_lock_exclusive
  if marker_present; then
    bind_dataset_problem || die "$DATASET_PROBLEM"
    recover_dataset
  fi
  exec 7>&- 9>&-
  DATASET_LOCK_HELD=""; DATASET_BOUND=""
  paused="$(pause_state)" || die "state/clone-paused is malformed; run clone-resume"
  if [[ "$paused" == active* ]]; then
    log "Cloning is paused until ${paused#active }"
    exit 0
  fi
  run_clone_build
  run_clone_switch
}

cmd_clone_import() {
  [[ $# -eq 0 ]] || refuse "clone-import takes no arguments"
  clone_gate clone-import
  clone_build_and_switch scheduled
}

cmd_clone_now() {
  [[ $# -eq 0 ]] || refuse "clone-now takes no arguments"
  clone_gate clone-now
  clone_build_and_switch manual
}

# clone-rollback <id>: back to the previous dataset (the one clone-status prints). It never recovers first, so a recorded pair that
# will not start can still be replaced. A failed smoke keeps the marker and never restarts the other pair.
cmd_clone_rollback() {
  [[ $# -eq 1 && "$1" =~ ^${DATASET_ID_PATTERN}$ ]] || refuse "clone-rollback takes the previous dataset id clone-status prints"
  local id="$1" old_active old_snapshot current db store exists
  clone_gate clone-rollback
  load_config
  clone_lock || { log "Another clone command is running"; exit 1; }
  clone_remove_leftovers
  prune_old_dumps || log "WARNING: the dump pruning failed"
  read_dataset_problem || die "$DATASET_PROBLEM"
  if [[ "$id" != "$DATASET_PREVIOUS" || "$DATASET_PREVIOUS" == - ]]; then
    die "clone-rollback takes the previous dataset clone-status prints ($DATASET_PREVIOUS)"
  fi
  old_active="$DATASET_ID"; old_snapshot="$DATASET_SNAPSHOT"
  db=prizecheck; store=public
  if [[ "$id" != base ]]; then db="prizecheck_$id"; store="public_$id"; fi
  [[ -d "$DATA_DIR/$store" && ! -L "$DATA_DIR/$store" ]] || die "The store of dataset $id is missing"
  exists="$(db_sql 2>/dev/null <<<"SELECT count(*) FROM pg_database WHERE datname = '$db';")" || die "Could not look for the database of dataset $id"
  [[ "$exists" == 1 ]] || die "The database of dataset $id is missing"
  dataset_guard "$id"
  current="$(read_state current)"
  [[ -n "$current" ]] || die "Nothing deployed yet; there is nothing to roll back to"
  PRIZECHECK_IMAGE_TAG="$current"
  # The previous dataset's schema may be behind the running release: migrate it as the app role before it serves.
  use_dataset "$id"
  compose run --rm --no-deps -T tools /app/scripts/migrate.py </dev/null || die "Migrating dataset $id failed; nothing was changed"
  take_lock
  dataset_lock_exclusive
  [[ "$(read_state current)" == "$current" ]] || die "A release was deployed during the rollback; nothing was changed"
  read_dataset_problem || die "$DATASET_PROBLEM"
  [[ "$DATASET_ID" == "$old_active" && "$DATASET_PREVIOUS" == "$id" ]] || die "state/dataset changed during the rollback; nothing was changed"
  MARKED_RUN=1
  if ! marker_present; then
    : > "$CLOSED_MARKER"
    sync "$STATE_DIR"
  fi
  stop_and_confirm || die "Could not stop and confirm every container; the closed marker stays"
  db_sql_in "$db" >/dev/null 2>&1 <<<"DELETE FROM session; DELETE FROM verification;" || die "Could not clear the sessions of dataset $id; the closed marker stays"
  compose up -d --no-deps --wait --wait-timeout 120 api auth || die "The API and gateway of dataset $id did not become healthy; the closed marker stays"
  candidate_smoke "$id" || die "The smoke of dataset $id failed; the closed marker stays"
  write_dataset "$id" "$old_active" "$old_snapshot"
  DATASET_ID="$id"; DATASET_BOUND="$id"
  start_release "$current" || die "Dataset $id did not start; the closed marker stays"
  clear_marker
  replace_file "$CLONE_LAST_FILE" "rolled-back $id $(date -u +%Y-%m-%dT%H:%M:%SZ)" || { log "Could not record state/clone-last"; exit 1; }
  log "Rolled back to dataset $id"
}

# clone-pause <days>: no clone build switches for 1 to 14 days. No lock: a build holds clone.lock for hours and a pause must reach it.
cmd_clone_pause() {
  [[ $# -eq 1 && "$1" =~ ^([1-9]|1[0-4])$ ]] || refuse "clone-pause takes a number of days from 1 to 14"
  clone_gate clone-pause
  mkdir -p "$STATE_DIR"
  local until
  until="$(utc_time_after_days "$1")" || die "Could not compute the end of the pause"
  valid_utc_time "$until" || die "Could not compute the end of the pause"
  replace_file "$CLONE_PAUSED_FILE" "$until" || die "Could not record state/clone-paused"
  log "Cloning is paused until $until"
  log "A switch already past its pause check finishes; the pause applies from the next run"
}

cmd_clone_resume() {
  [[ $# -eq 0 ]] || refuse "clone-resume takes no arguments"
  clone_gate clone-resume
  mkdir -p "$STATE_DIR"
  if [[ -e "$CLONE_PAUSED_FILE" || -L "$CLONE_PAUSED_FILE" ]]; then
    rm -f -- "$CLONE_PAUSED_FILE"
    [[ ! -e "$CLONE_PAUSED_FILE" && ! -L "$CLONE_PAUSED_FILE" ]] || die "Could not remove state/clone-paused"
  fi
  log "Cloning is no longer paused"
}

cmd_clone_status() {
  [[ $# -eq 0 ]] || refuse "clone-status takes no arguments"
  clone_gate clone-status
  read_dataset_problem || die "$DATASET_PROBLEM"
  local snapshot="(none)" paused last=none line taken
  if [[ "$DATASET_SNAPSHOT" != - ]]; then
    taken="$(utc_epoch "$DATASET_SNAPSHOT")" || taken=""
    if [[ -n "$taken" ]]; then
      snapshot="$DATASET_SNAPSHOT ($(( ($(date -u +%s) - taken) / 3600 ))h old)"
    else
      snapshot="$DATASET_SNAPSHOT"
    fi
  fi
  if paused="$(pause_state)"; then
    case "$paused" in
      active*) paused="until ${paused#active }" ;;
      expired) paused=expired ;;
      *) paused=no ;;
    esac
  else
    paused="malformed (run clone-resume)"
  fi
  if [[ -f "$CLONE_LAST_FILE" && ! -L "$CLONE_LAST_FILE" ]]; then
    IFS= read -r line < "$CLONE_LAST_FILE" || true
    [[ -z "$line" ]] || last="$line"
  fi
  printf 'dataset:  %s\n' "$DATASET_ID"
  printf 'previous: %s     (clone-rollback takes this id)\n' "$DATASET_PREVIOUS"
  printf 'snapshot: %s\n' "$snapshot"
  printf 'paused:   %s\n' "$paused"
  printf 'last:     %s\n' "$last"
  if ! clone_stale_problem; then printf 'WARNING: %s\n' "$CLONE_STALE_NOTE"; fi
}

# psql on the active dataset: admitted like any command that touches it, so its shared dataset lock holds off a switch while the
# session is open. Nothing the caller types on the command line reaches psql.
cmd_psql() {
  [[ $# -eq 0 ]] || refuse "psql takes no arguments"
  clone_gate psql
  load_config
  admit
  local current; current="$(read_state current)"
  PRIZECHECK_IMAGE_TAG="${current:-none}"
  compose exec db psql -U prizecheck -d "$PRIZECHECK_DB"
}

cmd_clone_prune() {
  [[ $# -eq 0 ]] || refuse "clone-prune takes no arguments"
  clone_gate clone-prune
  load_config
  if ! clone_lock; then
    log "Another clone command is running; it prunes first"
    return 0
  fi
  clone_remove_leftovers
  prune_old_dumps
}

# --- Riftbound commands (dev only) ----------------------------------------------------------------------------------------
# Loads the config and refuses unless the switch is on, which validate_config allows on dev only.
load_riftbound_config() {
  load_config
  [[ "$RIFTBOUND" == on ]] || die "Set PRIZECHECK_RIFTBOUND=on in $ENV_FILE first"
}

# Prints the SQL that makes Riftbound's role and database and changes nothing; --apply runs it. Safe to repeat: it also sets a
# changed password and closes any Pokémon database the role could reach.
cmd_riftbound_provision() {
  [[ $# -eq 0 || ( $# -eq 1 && "$1" == --apply ) ]] || die "riftbound-provision takes only --apply"
  load_riftbound_config
  if [[ $# -eq 0 ]]; then
    riftbound_provision_sql '<verifier of RIFTBOUND_POSTGRES_PASSWORD>'
    log "Nothing was changed; run riftbound-provision --apply to run this SQL"
    return 0
  fi
  take_lock
  take_dataset_after_deploy_lock
  PRIZECHECK_IMAGE_TAG="$(read_state current)"; PRIZECHECK_IMAGE_TAG="${PRIZECHECK_IMAGE_TAG:-none}"
  local verifier
  verifier="$(env_value RIFTBOUND_POSTGRES_PASSWORD | scram_verifier)" || die "Could not prepare the password's verifier (python3 is required)"
  # A terse psql error names what failed without quoting the statement, which holds the verifier.
  { printf '\\set VERBOSITY terse\n'; riftbound_provision_sql "$verifier"; } | db_sql >/dev/null || die "Could not create or change Riftbound's role and database"
  riftbound_provisioned || die "Riftbound's role and database are not as they must be"
  log "Riftbound's role and database are ready. Deploy a release, or run riftbound-apply, to start it"
}

# Restarts the current release with the env file as it is now: after the switch or a Riftbound secret changed, or once whatever kept
# Riftbound from starting is fixed.
cmd_riftbound_apply() {
  [[ $# -eq 0 ]] || die "riftbound-apply takes no arguments"
  load_config
  riftbound_folder_check
  take_lock
  take_dataset_after_deploy_lock
  admit_after_bind
  local current; current="$(read_state current)"
  [[ -n "$current" ]] || die "Nothing deployed yet"
  start_release "$current" || die "Release $current did not pass its checks after the restart"
  riftbound_release "$current" migrate || die "Pokémon is serving on $current, but Riftbound is not; see the log above"
}

# `tool` for Riftbound. It uses no dataset, so it holds no dataset lock and a clone switch leaves it running; a deploy with a
# Riftbound migration stops it.
cmd_riftbound_tool() {
  [[ $# -ge 1 ]] || die "riftbound-tool takes a script and its arguments, e.g. riftbound-tool /app/scripts/riftbound_catalog_job.py"
  load_riftbound_config
  riftbound_folder_check
  ! deploy_lock_held || die "A deployment holds $STATE_DIR/deploy.lock; try again when it has finished"
  PRIZECHECK_IMAGE_TAG="$(read_state riftbound-current)"
  [[ -n "$PRIZECHECK_IMAGE_TAG" ]] || die "Riftbound has no good release yet; deploy one, or run riftbound-apply"
  compose run --rm --no-deps -T riftbound-tools "$@" </dev/null
}

# The daily card load, run by prizecheck-riftbound-refresh.timer or by hand. It runs the card job once, never with --force; the job
# downloads everything before it writes and commits in one transaction, so a failed run leaves the Catalog as it was. Exit 5 and 6
# are the exceptions: the cards are in place, but their prices (5) or the public card file (6) are not.
#
# state/riftbound-refresh is one line, "<last attempt> <last success or -> <result>", where the result starts with running, ok,
# failed or skipped. It is written before the job starts too, so a run that was killed shows. state/riftbound-refresh.out is the
# output of the last job that started. No mail is sent (ADR 0018): a failed run fails the unit, and riftbound_refresh_problem makes
# `status`, `readiness` and every deploy warn.
RIFTBOUND_REFRESH_LOCK="$STATE_DIR/riftbound-refresh.lock"
RIFTBOUND_REFRESH_STALE_HOURS=36
RIFTBOUND_REFRESH_NOTE=""

# The release that was first deployed last. A rollback, or deploying a release again, does not change it.
newest_deployed() {
  [[ -f "$STATE_DIR/history.log" ]] || return 0
  awk '$2 == "deploy" && !seen[$3]++ { newest = $3 } END { print newest }' "$STATE_DIR/history.log"
}

cmd_riftbound_refresh() {
  [[ $# -eq 0 ]] || die "riftbound-refresh takes no arguments"
  load_config
  # Between a change of the settings and the next setup the timer can still fire.
  if [[ "$RIFTBOUND" != on ]]; then log "Riftbound is off; no daily card load"; return 0; fi
  if [[ "$RIFTBOUND_REFRESH" != on ]]; then log "The daily card load is paused (RIFTBOUND_REFRESH=off)"; return 0; fi
  riftbound_folder_check
  exec 8>"$RIFTBOUND_REFRESH_LOCK"
  local rc=0
  flock -n 8 || rc=$?
  case "$rc" in
    0) ;;
    1) log "Another daily card load holds $RIFTBOUND_REFRESH_LOCK; nothing to do"; return 0 ;;
    *) die "Could not take $RIFTBOUND_REFRESH_LOCK (flock exited $rc)" ;;
  esac
  local started last_ok last_result good newest skip="" reason
  started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  read -r _ last_ok last_result <<<"$(read_state riftbound-refresh)" || true
  valid_utc_time "${last_ok:-}" || last_ok=-
  # deploy.lock is only probed: a load can outlast the time a deploy waits for it. A command that takes the lock after this point
  # and migrates or replaces Riftbound's database stops the running load first (stop_labelled_and_confirm). It does that only after
  # starting or checking other containers, so the container started below is there to be found.
  if deploy_lock_held; then
    skip="a deployment holds $STATE_DIR/deploy.lock"
  else
    good="$(read_state riftbound-current)"; newest="$(newest_deployed)"
    if [[ -z "$good" ]]; then
      skip="Riftbound has no good release yet"
    elif [[ -z "$newest" ]]; then
      write_state riftbound-refresh "$started $last_ok failed: $STATE_DIR/history.log names no deployed release"
      die "$STATE_DIR/history.log names no deployed release, so a rollback cannot be ruled out; no cards were loaded"
    elif [[ "$good" != "$newest" ]]; then
      # An older release would read the cards by older rules and hold most of them (docs/operations/riftbound-dev-enablement.md).
      skip="Riftbound runs $good, older than the newest deployed release $newest"
    fi
  fi
  if [[ -n "$skip" ]]; then
    # Only a load that succeeds clears an earlier failure (or a run that was killed), so a skip leaves that record as it is.
    case "$last_result" in
      failed*|running) ;;
      *) write_state riftbound-refresh "$started $last_ok skipped: $skip" ;;
    esac
    log "Skipping the daily card load: $skip"
    return 0
  fi
  write_state riftbound-refresh "$started $last_ok running"
  PRIZECHECK_IMAGE_TAG="$good"
  local output="$STATE_DIR/riftbound-refresh.out"
  compose run --rm --no-deps -T riftbound-tools /app/scripts/riftbound_catalog_job.py </dev/null 2>&1 | tee "$output" || rc="${PIPESTATUS[0]}"
  if [[ "$rc" != 0 ]]; then
    reason="$(sed -n 's/^riftbound-catalog: //p' "$output" | tail -n 1)"
    if (( rc == 143 )); then reason="it was stopped, as a deploy that migrates Riftbound does"; fi
    write_state riftbound-refresh "$started $last_ok failed: exit $rc${reason:+, $reason}"
    die "The daily card load failed (exit $rc)${reason:+: $reason}"
  fi
  write_state riftbound-refresh "$started $(date -u +%Y-%m-%dT%H:%M:%SZ) ok"
  log "Daily card load finished"
}

# True (0) unless the daily card load needs the owner; then 1 with RIFTBOUND_REFRESH_NOTE set.
riftbound_refresh_problem() {
  RIFTBOUND_REFRESH_NOTE=""
  [[ "$RIFTBOUND" == on && "$RIFTBOUND_REFRESH" == on && -f "$STATE_DIR/riftbound-refresh" ]] || return 0
  local at last_ok result ok_epoch at_epoch
  read -r at last_ok result <<<"$(read_state riftbound-refresh)" || true
  case "$result" in
    failed*) RIFTBOUND_REFRESH_NOTE="Riftbound's daily card load of $at $result"; return 1 ;;
    running)
      if ! lock_held "$RIFTBOUND_REFRESH_LOCK"; then
        RIFTBOUND_REFRESH_NOTE="Riftbound's daily card load of $at did not finish"; return 1
      fi
      # A run that hangs keeps every later one out, so it needs the owner too.
      if ! at_epoch="$(utc_epoch "$at")" || (( $(date -u +%s) - at_epoch > RIFTBOUND_REFRESH_STALE_HOURS * 3600 )); then
        RIFTBOUND_REFRESH_NOTE="Riftbound's daily card load of $at is still running"; return 1
      fi
      return 0 ;;
  esac
  if ! valid_utc_time "$last_ok" || ! ok_epoch="$(utc_epoch "$last_ok")"; then
    RIFTBOUND_REFRESH_NOTE="No daily Riftbound card load has succeeded yet (last result: ${result:-unknown})"; return 1
  fi
  if (( $(date -u +%s) - ok_epoch > RIFTBOUND_REFRESH_STALE_HOURS * 3600 )); then
    RIFTBOUND_REFRESH_NOTE="No daily Riftbound card load has succeeded for over $RIFTBOUND_REFRESH_STALE_HOURS h (last result: $result)"; return 1
  fi
}

# The daily card load's part of `status`: the last result, then what the last job said about the cards.
riftbound_refresh_status() {
  if [[ "$RIFTBOUND_REFRESH" != on ]]; then
    printf 'daily card load: paused (RIFTBOUND_REFRESH=off)\n'
    return 0
  fi
  local at last_ok result
  read -r at last_ok result <<<"$(read_state riftbound-refresh)" || true
  if [[ -z "$at" ]]; then
    printf 'daily card load: has not run yet\n'
    return 0
  fi
  printf 'daily card load: %s %s (last success: %s)\n' "$at" "$result" "$last_ok"
  if [[ -f "$STATE_DIR/riftbound-refresh.out" ]]; then
    # A skipped run leaves the output of the load before it.
    [[ "$result" != skipped* ]] || printf '  from the last load that ran:\n'
    sed -n 's/^riftbound-catalog: /  /p' "$STATE_DIR/riftbound-refresh.out"
  fi
  if ! riftbound_refresh_problem; then printf 'WARNING: %s\n' "$RIFTBOUND_REFRESH_NOTE"; fi
}

# Drops the half-restored copy, then stops the command with the message.
riftbound_restore_failed() {
  db_sql >/dev/null 2>&1 <<<"DROP DATABASE IF EXISTS $RIFTBOUND_SCRATCH_DB WITH (FORCE);" \
    || log "WARNING: could not drop $RIFTBOUND_SCRATCH_DB; the next riftbound-restore drops it"
  die "$1; the live database is unchanged"
}

# Before a restore replaces the live database: the take-downs (a revoke or a Make Unlisted) it has saved but not yet written to the
# public file reach that file, because the file is what a restore trusts. Returns 1 when that isn't certain.
riftbound_finish_take_downs() {
  local probe=0 waiting current="$DATA_DIR/riftbound-public/current.json"
  riftbound_has_public_store || probe=$?
  if [[ "$probe" == 0 ]]; then
    riftbound_public_store finish-take-downs && return 0
    log "The take-downs saved in the live database could not be finished"
  elif [[ "$probe" == 3 ]]; then
    # Without the file nothing is public.
    [[ -e "$current" || -L "$current" ]] || return 0
    waiting="$(db_sql_in "$RIFTBOUND_DB" 2>/dev/null <<<"SELECT count(*) FROM publication_command WHERE NOT projected;")" || waiting=unknown
    [[ "$waiting" != 0 ]] || return 0
    log "Release $PRIZECHECK_IMAGE_TAG can't finish the take-downs saved in the live database (waiting: $waiting); deploy a release that has scripts/riftbound_public_store.py, then restore again"
  fi
  return 1
}

# riftbound_swapped OLD: whether the live database now has the name OLD, in DB_INT (1 or 0). The lock waits for a swap whose client
# died before it could tell. Returns 1 when PostgreSQL doesn't answer.
riftbound_swapped() {
  db_int "BEGIN; SET LOCAL lock_timeout = '30s'; LOCK TABLE pg_database IN SHARE MODE; SELECT count(*) FROM pg_database WHERE datname = '$1'; COMMIT;"
}

# Restores a Riftbound dump into a database of its own and reads it back. --drill then drops that database. Without it the
# restored database takes the live one's name; the old one stays under a dated name until the operator drops it. The restore marker
# stands from before the swap until the restore's last steps have run, so a run that is killed anywhere can't bring a link back.
cmd_riftbound_restore() {
  local drill=0 dump dump_dir backup_dir current old counts waited="" text
  if [[ "${1:-}" == --drill ]]; then drill=1; shift; fi
  [[ $# -eq 1 ]] || die "riftbound-restore takes one argument: a dump file in $RIFTBOUND_BACKUP_DIR (after --drill, if given)"
  dump="$1"
  load_riftbound_config
  [[ "$drill" == 1 ]] || riftbound_folder_check
  take_lock
  take_dataset_after_deploy_lock
  admit_after_bind
  [[ "$dump" =~ ^/[A-Za-z0-9._/-]+\.dump$ && "$dump" != *..* && -f "$dump" && ! -L "$dump" && -r "$dump" ]] \
    && dump_dir="$(cd -- "$(dirname -- "$dump")" && pwd -P)" && backup_dir="$(cd -- "$RIFTBOUND_BACKUP_DIR" 2>/dev/null && pwd -P)" \
    && [[ "$dump_dir" == "$backup_dir" ]] \
    || die "riftbound-restore needs a readable regular file named *.dump directly inside $RIFTBOUND_BACKUP_DIR"
  current="$(read_state current)"
  [[ -n "$current" ]] || die "Nothing deployed yet"
  PRIZECHECK_IMAGE_TAG="$current"
  riftbound_provisioned || die "Nothing was changed"
  dump_is_riftbound "$dump" || die "$dump is not a dump of Riftbound; nothing was changed"
  log "Restoring $dump into $RIFTBOUND_SCRATCH_DB"
  db_sql >/dev/null 2>&1 <<EOF || die "Could not create $RIFTBOUND_SCRATCH_DB; the live database is unchanged"
DROP DATABASE IF EXISTS $RIFTBOUND_SCRATCH_DB WITH (FORCE);
CREATE DATABASE $RIFTBOUND_SCRATCH_DB OWNER $RIFTBOUND_ROLE TEMPLATE template0 ENCODING 'UTF8';
REVOKE ALL ON DATABASE $RIFTBOUND_SCRATCH_DB FROM PUBLIC;
EOF
  compose exec -T db pg_restore -U prizecheck -d "$RIFTBOUND_SCRATCH_DB" --no-owner --role="$RIFTBOUND_ROLE" --exit-on-error < "$dump" \
    || riftbound_restore_failed "pg_restore failed"
  counts="$(db_sql_in "$RIFTBOUND_SCRATCH_DB" 2>/dev/null <<'SQL'
SELECT 'ledger head ' || (SELECT max(name) FROM schema_migration WHERE name LIKE 'riftbound/%') || ', ' || count(*) || ' tables, '
       || sum((xpath('/row/n/text()', query_to_xml(format('SELECT count(*) AS n FROM %I.%I', schemaname, tablename), false, true, '')))[1]::text::bigint) || ' rows'
  FROM pg_tables WHERE schemaname NOT IN ('pg_catalog', 'information_schema');
SQL
)" && [[ -n "$counts" ]] || riftbound_restore_failed "Could not read the restored database back"
  log "Restored Riftbound: $counts"
  if [[ "$drill" == 1 ]]; then
    db_sql >/dev/null 2>&1 <<<"DROP DATABASE $RIFTBOUND_SCRATCH_DB WITH (FORCE);" || die "Could not drop $RIFTBOUND_SCRATCH_DB"
    log "Restore drill passed; the live database was not touched"
    return 0
  fi
  old="${RIFTBOUND_DB}_$(date -u +%Y%m%dt%H%M%S)"
  stop_labelled_and_confirm "$RIFTBOUND_LABEL" || die "Could not stop Riftbound; the live database is unchanged"
  text="${dump##*/}"
  if riftbound_restore_waiting; then
    # An earlier restore never ran its last steps. It finished the take-downs, and what the database has saved now is as old as
    # that backup. A public file it found lost stays lost, whatever the folder holds since.
    if [[ -f "$(riftbound_marker)" && ! -L "$(riftbound_marker)" ]]; then waited="$(cat -- "$(riftbound_marker)")"; fi
    waited="${waited:-an earlier backup}"   # never empty: that means no restore was waiting
    if grep -qx public-file-lost <<<"$waited"; then text+=$'\npublic-file-lost'; fi
  elif ! riftbound_finish_take_downs; then
    riftbound_release "$current" migrate || true
    riftbound_restore_failed "The dump was not restored"
  fi
  if ! riftbound_mark_restore "$text"; then
    riftbound_unmark_restore "$waited"
    riftbound_release "$current" migrate || true
    riftbound_restore_failed "Could not write the restore marker"
  fi
  if ! db_sql >/dev/null 2>&1 <<EOF
BEGIN;
ALTER DATABASE $RIFTBOUND_DB RENAME TO $old;
ALTER DATABASE $RIFTBOUND_SCRATCH_DB RENAME TO $RIFTBOUND_DB;
COMMIT;
EOF
  then
    riftbound_swapped "$old" \
      || die "Could not find out whether the databases were swapped (if $old exists, they were). Riftbound stays stopped; once PostgreSQL answers, run '$SCRIPT_PATH riftbound-apply', which is safe either way"
    if [[ "$DB_INT" == 0 ]]; then
      riftbound_unmark_restore "$waited"
      riftbound_release "$current" migrate || true
      riftbound_restore_failed "Could not swap the databases"
    fi
    log "The swap reported an error, but it went through"
  fi
  log "The restored database is live. The one it replaced stays as $old; drop it when you no longer need it"
  riftbound_release "$current" migrate \
    || die "The dump is restored, but Riftbound is not on $current; see the log above, then run '$SCRIPT_PATH riftbound-apply'"
}

usage() {
  cat <<EOF
Usage: $SCRIPT_PATH <command>
  deploy <commit> <bundle-digest>  Pull, back up, migrate, start and check a release (CI)
  rollback                         Return to the previous successful release (no reverse migrations)
  status                           Show current/previous releases, containers and the gateway's signup mode
  setup                            Prepare the host: data directories, systemd timers, then the readiness report (safe to repeat)
  readiness                        Report what is left before the first deploy and, once deployed, what the app still needs
  backup                           Dump PostgreSQL and archive the public store into $BACKUP_DIR (the nightly timer runs it)
  init-store <commit>              First install only: initialize the public store after a failed initialization
  sign-in-code [n]                 Show the newest n delivered sign-in codes (MAIL_MODE=file)
  signup-apply                     Re-check the signup readiness proof and restart the gateway on the result
  tool <script> [args]             Run a Python script in the current API image, e.g. tool /app/scripts/bind_owner.py <id>
  catalog-refresh                  Import the TCGCSV prices, check TCGdex for catalog changes (pulling if any), then run the scanner index job
  compose <args>                   Run docker compose for this stack, e.g. compose logs -f api (base dataset; on a clone only ps, logs, config, images, top, version)
  scanner-index-run                Run the scanner fingerprint index job once in the current release
  db-restore <dump>                Replace the active database with a dump from the backups directory (stops the application)
  stack-down                       Stop and remove the stack's containers and networks
  riftbound-provision [--apply]    Dev only (PRIZECHECK_RIFTBOUND=on): print the SQL that makes Riftbound's role and database; --apply runs it
  riftbound-apply                  Dev only: restart the current release, after the env file's Riftbound settings changed or to start a stopped Riftbound
  riftbound-tool <script> [args]   Dev only (PRIZECHECK_RIFTBOUND=on): run a Python script against Riftbound's database, on any dataset
  riftbound-refresh                Dev only: load Riftbound's cards once, as the daily timer does; skipped after a rollback, while paused or during a deploy
  riftbound-restore [--drill] <dump>  Dev only (PRIZECHECK_RIFTBOUND=on): put a Riftbound dump back; --drill only proves that it restores
  clone-recover                    Dev only: if a dataset switch left state/clone-closed, restart the recorded dataset
  clone-export                     Production only (STAGING_EXPORT=on): write a sanitized copy of the data for dev into the export directory
  clone-import                     Dev only (STAGING_CLONE=on): build the newest production copy and switch dev to it (the timer runs it)
  clone-now                        Dev only (STAGING_CLONE=on): the same by hand; also takes a snapshot older than the active one
  clone-rollback <id>              Dev only (STAGING_CLONE=on): return to the previous dataset clone-status prints
  clone-pause <days>               Dev only (STAGING_CLONE=on): no switch for 1 to 14 days
  clone-resume                     Dev only (STAGING_CLONE=on): end a pause
  clone-status                     Dev only: the active and previous dataset, snapshot age, pause and the last run
  psql                             Dev only: an interactive psql on the active dataset
  clone-prune                      Dev only (STAGING_CLONE=on): remove dumps and store archives older than 14 days, and the previous run's leftover artifact and output file
  check-config                     Validate the env file and host files (no containers are touched)
  bundle-digest                    Print the digest CI must send for the installed host files
EOF
}

ssh_gate() {
  # A dropped SSH session (cancelled job) must not kill a deploy between stopping the app and restarting it.
  trap '' HUP PIPE
  HUP_IGNORED=1
  # tee -p keeps writing the log file after the SSH side goes away, so the script's own output never breaks.
  mkdir -p "$STATE_DIR"
  if [[ -f "$STATE_DIR/deploy.log" && "$(stat -c %s "$STATE_DIR/deploy.log")" -gt 5000000 ]]; then
    mv -f "$STATE_DIR/deploy.log" "$STATE_DIR/deploy.log.1"
  fi
  exec > >(tee -p -a "$STATE_DIR/deploy.log") 2>&1
  LOG_TO_FILE=0
  local words=()
  read -r -a words <<<"${SSH_ORIGINAL_COMMAND:-}"
  case "${words[0]:-}" in
    deploy)
      [[ "${#words[@]}" -eq 3 ]] || die "Refused"
      cmd_deploy "${words[1]}" "${words[2]}" ;;
    rollback)
      [[ "${#words[@]}" -eq 1 ]] || die "Refused"
      cmd_rollback < /dev/null ;;
    status)
      [[ "${#words[@]}" -eq 1 ]] || die "Refused"
      cmd_status < /dev/null ;;
    *) die "Refused" ;;
  esac
}

main() {
  local command="${1:-help}"
  shift || true
  # Until setup commits to host changes, a refusal must not write even the deploy log.
  [[ "$command" != setup ]] || LOG_TO_FILE=0
  snapshot_env_file
  case "$command" in
    --ssh-gate) ssh_gate ;;
    deploy) cmd_deploy "$@" ;;
    rollback) cmd_rollback ;;
    status) cmd_status ;;
    setup) cmd_setup ;;
    backup) cmd_backup ;;
    sign-in-code) cmd_sign_in_code "$@" ;;
    init-store) cmd_init_store "$@" ;;
    signup-apply) cmd_signup_apply ;;
    tool) cmd_tool "$@" ;;
    catalog-refresh) cmd_catalog_refresh ;;
    compose) cmd_compose "$@" ;;
    scanner-index-run) cmd_scanner_index_run "$@" ;;
    db-restore) cmd_db_restore "$@" ;;
    stack-down) cmd_stack_down "$@" ;;
    riftbound-provision) cmd_riftbound_provision "$@" ;;
    riftbound-apply) cmd_riftbound_apply "$@" ;;
    riftbound-tool) cmd_riftbound_tool "$@" ;;
    riftbound-refresh) cmd_riftbound_refresh "$@" ;;
    riftbound-restore) cmd_riftbound_restore "$@" ;;
    clone-recover) cmd_clone_recover ;;
    clone-export) cmd_clone_export "$@" ;;
    clone-import) cmd_clone_import "$@" ;;
    clone-now) cmd_clone_now "$@" ;;
    clone-rollback) cmd_clone_rollback "$@" ;;
    clone-pause) cmd_clone_pause "$@" ;;
    clone-resume) cmd_clone_resume "$@" ;;
    clone-status) cmd_clone_status "$@" ;;
    psql) cmd_psql "$@" ;;
    clone-prune) cmd_clone_prune "$@" ;;
    check-config) cmd_check_config ;;
    readiness) cmd_readiness ;;
    bundle-digest) bundle_digest ;;
    help|-h|--help) usage ;;
    *) usage; exit 2 ;;
  esac
}

main "$@"
