# pstack

pstack is Lauren Tan's set of agent workflow skills: `poteto-mode` and its playbooks, the principle skills, and routed skills such as `architect`, `interrogate`, `tdd`, `technical-writing` and `create-verification-skill`. It is Prizecheck's default workflow for nontrivial agent work, replacing the Matt Pocock skills. [AGENTS.md](../../AGENTS.md) says when to use it; this page covers the pin, the setup, what Prizecheck leaves out and how its own rules map onto pstack.

pstack is absent in this repository until you run the project install in [Setup](#setup-for-each-collaborator). The files here only pin and enable it.

## The pin

The project installs pstack 0.15.50 from the `harness/pstack/claude-code` directory of [cursor/plugins](https://github.com/cursor/plugins) at commit `eb55343ae3a4756eb49fee9367d1e870992414b4`. The repository carries its own marketplace, `.claude/pstack-marketplace/.claude-plugin/marketplace.json`, which names that commit, and `.claude/settings.json` declares the marketplace and enables `pstack@prizecheck-pstack` for this project. Every collaborator therefore gets the same reviewed bytes, whatever their own plugins say.

`.claude/settings.json` also disables `pstack@cursor-plugins` in this project. A collaborator who has pstack installed for their user from the upstream marketplace would otherwise get every `pstack:*` skill twice. Outside this repository their user install is untouched.

subhan-io/pstack, a T3 Code adaptation, was evaluated and not adopted: its documented Claude Code install points at a marketplace that does not exist, it forks an older base (0.15.25) without the formal-verification skills, its text assumes a particular Linux host, its default model seats are Grok and Cursor models, and it refers to companion plugins that are not installed.

## Setup for each collaborator

Tested with Claude Code 2.1.333 on macOS.

- **Trust and install.** Start Claude Code at the repository root and accept the trust prompt. That registers the project's marketplace. Then install the plugin once: `claude plugin install pstack@prizecheck-pstack --scope local`. It writes only the gitignored `.claude/settings.local.json`; `claude plugin list` run from the root shows it `enabled` at version 0.15.50. Do not use `--scope project`: it rewrites the tracked `.claude/settings.json` (it reorders keys and reformats lists). If that happened, `git restore .claude/settings.json`. Start sessions from the root; from a subdirectory the CLI does not read the project's settings.
- **The marketplace path.** The marketplace registers at the absolute path of the checkout where it was first trusted. If that worktree is removed, `claude plugin marketplace update prizecheck-pstack` fails until a session started in another checkout registers it again.
- **Node** 22 or later.
- **Python** 3.14 for `.venv`, from uv: `uv venv --python 3.14 .venv`. macOS's system `python3` (3.9) is too old for `.venv`, though it runs `scripts/local_test_db.py`.
- **PostgreSQL** for the DB-backed and browser tiers: Docker with `postgres:16-alpine`, or a native PostgreSQL 16 ([local-testing.md](local-testing.md)).
- **Chromium** for Playwright: `npx playwright install chromium`.
- **gh**, signed in, to read tickets.

`python3 scripts/local_test_db.py doctor` checks all of these except Claude Code and `gh`.

## Running poteto-mode

Every pstack skill except `setup-pstack` sets `disable-model-invocation: true`, so an agent cannot load one with its Skill tool. The owner types `/pstack:poteto-mode`. An agent that was not given it (a T3 Code delegate, a headless run, a subagent) reads the installed copy by path once per session: `~/.claude/plugins/cache/prizecheck-pstack/pstack/<version>/skills/poteto-mode/SKILL.md` and `docs/harness/claude-code.md` in the same plugin folder. It follows the playbook it picks with the overrides below. Routed skills load the same way, from `skills/<name>/SKILL.md`. If the folder is missing, pstack is not installed; see Setup. Codex and other agents without pstack follow [CLAUDE.md](../../CLAUDE.md) and the overrides.

poteto-mode spawns its own subagents, mapped to Claude Code by `docs/harness/claude-code.md`: `pstack:poteto-agent` and `pstack:comment-sicko` by those names, with `model` and `effort` passed on every `pstack:poteto-agent` call, and `Explore` or `general-purpose` where a step asks for a read-only or plain agent. Each `pstack:poteto-agent` kickoff carries the absolute path of poteto-mode's `SKILL.md`. The harness file gives no fallback for a session that cannot spawn `pstack:poteto-agent`; Prizecheck's is to spawn `general-purpose` with the same `model` and `effort`. Its kickoff still opens with `Read <path>/worker.md before anything else.`, then carries the Prizecheck override in Kickoffs below, then tells it to read `<plugin>/agents/poteto-agent.md` and `<plugin>/skills/poteto-mode/SKILL.md` in full before any work, `<plugin>` being the installed plugin folder above.

## Updating the pin

1. Read the upstream change: in a clone of cursor/plugins, `git diff <old-sha>..<new-sha> -- harness/pstack/claude-code`. Look for new automation that pushes, opens or merges pull requests, deploys, or writes global settings, and for new network installs.
2. Change `sha` (and the version in the plugin `description`) in `.claude/pstack-marketplace/.claude-plugin/marketplace.json`.
3. `claude plugin validate .claude/pstack-marketplace`.
4. `claude plugin marketplace update prizecheck-pstack`, then `claude plugin install pstack@prizecheck-pstack --scope local`, and check the version in `claude plugin list`.
5. Rerun the proof in `.claude/skills/verify-prizecheck/SKILL.md`: doctor, one browser feature, one API selection, cleanup.
6. Update this page where the skills or their names changed.

## What Prizecheck does not use

- **`setup-pstack`, run by an agent.** It writes per-user configuration (`~/.claude/rules/pstack-models.md`), so running it is the owner's call. The owner may run it to tune poteto-mode's seats; see Model seats.
- **The bun scripts** under `poteto-mode/scripts` and `statechart`. They install packages from the network on first run; use them only with the owner's approval.
- **The landing playbooks:** Shipping, Babysit, Autopilot-full, Autopilot-stack, Autonomous run. They merge pull requests, rerun checks, answer reviews or run unattended.
- **Worktree cleanup's forced removal** (`git worktree remove --force` and `rm -rf`). Use step 8 of [CLAUDE.md](../../CLAUDE.md) instead.
- **Opening a PR** follows CLAUDE.md instead of pstack's PR format: rebase onto `dev`, commit per step 4, push the feature branch and open the pull request to `dev` with step 5's title and body. The agent does not mark it ready, merge it, rerun its checks or comment on it; the owner does.
- **Pause safely** writes the resume note only. Its `wip:` checkpoint commit is out: a commit needs a subject in CLAUDE.md step 4's format, and `scripts/check_commit_msg.py` rejects `wip:`.
- **`/deslop`, `control-ui` and `control-cli`** come from `cursor-team-kit`, which is not installed. Skip those steps and say so in the reply; `/verify-prizecheck` stands in for `control-ui`.

## Overrides

- **Owner approval.** Agents commit, push feature branches (`feature/*`, `fix/*`, `docs/*`, with `--force-with-lease` after a rebase) and open or edit pull requests to `dev` without asking; the owner decided this on 2026-12-01. Agents also use GitHub otherwise without asking: issues (create, edit, comment, close and reopen), pull request comments, reviews, ready, close and reopen, and workflow runs, reruns and cancels (owner decision, 2026-12-01). The owner approves every merge, every push to `dev` or `main` and every pull request to `main`, releases, deploys and production data writes. `principle-never-block-on-the-human` and poteto-mode's Autonomy section do not override this: do the reversible work, then stop and ask.
- **Tripwire.** `.claude/settings.json` lists the commands and T3 Code tools that push to `dev` or `main` (directly, as `HEAD:<branch>`, as a `+` force refspec or a `--delete`), force-push with `--force` or `-f`, open a pull request to `main` (`gh pr create --base main` or `-B main`), merge pull requests or publish releases under `permissions.ask`, so Claude Code prompts before each. Everything else on GitHub runs without a prompt: a feature-branch push (`--force-with-lease` included), creating, editing, reviewing, commenting on, readying, closing and reopening pull requests, issue work, and workflow runs, reruns and cancels. The rules hold under `--permission-mode bypassPermissions`: a headless `claude -p` probe with an ask rule on `Bash(echo tripwire-probe:*)` was refused (`permission_denials` named the call), while the same echo ran without the rule. A headless delegate therefore stops or is refused there by design, and the owner approves at the prompt. It is a tripwire, not a sandbox. A pattern misses the same action written another way, such as a bare `git push` while `dev` or `main` is checked out, `git push -u origin dev`, `gh pr create --base main`, `gh api -X POST …`, `git -C <dir> push`, a git alias for push, `curl` to the GitHub API, or another tool or MCP server that reaches GitHub. The owner-approval rule still binds there.
- **Model seats.** In a poteto-mode run, poteto-mode chooses its subagents, models and review panels: `pstack:poteto-agent` for code and helper tasks, its default slugs (such as `claude-opus-5-5-xhigh-fast` for code, prose and judgment) mapped by `docs/harness/claude-code.md`, and the panels in `interrogate`, `arena`, `architect` and `swarm`. That choice overrides the owner's personal implementer, reviewer and advisor routing; the owner decided this on 2026-11-30. A personal global instruction file that mandates other routing lives outside this repository; for poteto-mode runs in Prizecheck, this decision governs. Outside a poteto-mode run, that routing is unchanged. Seats are tuned per user by `~/.claude/rules/pstack-models.md`, which `setup-pstack` writes if the owner runs it; without that file, or without a line for a role, poteto-mode uses its default slugs.
- **Kickoffs.** poteto-mode starts every agent's kickoff with `Read <path>/worker.md before anything else.` That file's rules (never ask a question, stop only for a deploy, deleted data, a force-push or an outside message, open every PR ready for review, a Why/What-changed PR body, add no check or review above the kickoff's bar) hold unless the kickoff overrides them in so many words. A kickoff that includes it must say: you may commit, push your feature branch and open or edit its pull request to `dev`; commits and the PR body follow CLAUDE.md steps 4 and 5, not worker.md's PR body; the owner approves every merge, every push to `dev` or `main`, every pull request to `main`, releases, deploys and production data writes. It must also say that this overrides worker.md's "never ask a question" and "stop only for …" rules and the ticket updates poteto-mode's Autonomy section lets proceed without asking: for any of those owner-approved actions the agent leaves the work unchanged and reports back to its parent instead of acting. A kickoff may still withhold the push or the pull request, as when the parent opens it. Review follows poteto-mode's own review steps.
- **Verification.** Prove behaviour with `/verify-prizecheck` (`.claude/skills/verify-prizecheck/`); a change is accepted under the rule in [verification.md](verification.md).
- **Domain.** Use `CONTEXT.md` terms and name ADR conflicts, per [domain.md](domain.md).
- **Tickets.** GitHub Issues per [issue-tracker.md](issue-tracker.md), with the labels in [triage-labels.md](triage-labels.md).

## Skill mapping

| Matt Pocock skill               | pstack equivalent                                                          | Prizecheck's rule                                                                                                              |
| ------------------------------- | -------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------ |
| `setup-matt-pocock-skills`      | the pinned plugin (this page); `setup-pstack` only if the owner runs it    | [AGENTS.md](../../AGENTS.md), this page                                                                                        |
| `grill-me`, `grill-with-docs`   | `interrogate` (designs and changes), `sharpen` (the prompt)                | [domain.md](domain.md) for terms and ADRs                                                                                      |
| `to-prd`, `write-a-prd`         | `technical-writing`, with the Feature playbook's design step (`architect`) | specs at `docs/planning/<slug>/spec.md`, [issue-tracker.md](issue-tracker.md)                                                  |
| `to-issues`, `prd-to-issues`    | Multi-phase plan playbook; `figure-it-out` for large work                  | GitHub Issues labelled `implementation`, [issue-tracker.md](issue-tracker.md)                                                  |
| `tdd`                           | `tdd`                                                                      | test tiers in [verification.md](verification.md)                                                                               |
| `triage-issue`, triage labels   | none; Investigation playbook for the reading                               | [triage-labels.md](triage-labels.md)                                                                                           |
| `improve-codebase-architecture` | Refactoring playbook, `architect`, `how`, `why`                            | ADRs under `docs/adr/`, boundary checks in [verification.md](verification.md)                                                  |
| `ubiquitous-language`           | `principle-model-the-domain`                                               | `CONTEXT.md`, [domain.md](domain.md)                                                                                           |
| Wayfinder maps and resolutions  | Investigation and Prototype playbooks, `figure-it-out` decision log        | existing maps under `docs/planning/*/wayfinder/` stay as history; Wayfinder operations in [issue-tracker.md](issue-tracker.md) |
| (none)                          | `create-verification-skill`, `maintain-verification-skill`                 | `.claude/skills/verify-prizecheck/`                                                                                            |
| (none)                          | `unslop`, `technical-writing` for prose                                    | UI copy rule in [AGENTS.md](../../AGENTS.md); commit format in CLAUDE.md                                                       |

## Codex

The pinned upstream ships no Codex plugin manifest, so this setup does not support Codex; Codex sessions follow AGENTS.md without pstack. A collaborator may install subhan-io/pstack for their own Codex pinned to the reviewed commit: `codex plugin marketplace add subhan-io/pstack@8d9acb24e6772952b0ccd79ec3dacc4a4335d003`, at their own risk and with the caveats above. Prizecheck does not endorse it, and AGENTS.md's overrides still apply.

## Formal verification

Deferred. The repository has no model checker, theorem prover or property-testing library (no TLA+, Quint, Alloy, SMT solver, Hypothesis or fast-check), and adding one is a new dev dependency that needs the owner's approval. Invariants worth modelling once one is approved:

- the Trade "promise" invariant ([ADR 0015](../adr/0015-trades-share-the-promise-invariant-and-friend-reads.md));
- the verify reaper's drop rule: a run's databases are dropped together, only when its owner on this host has exited, the record is a minute old and no session is connected (`scripts/verify_reaper.py`);
- local admission: at most two API slots or one exclusive task, at most four workers, and no waiting exclusive request overtaken (`scripts/local_admission.py`).

`/pstack:create-formal-verification-skill` is the starting point when that happens.
