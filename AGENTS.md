## Branch policy

Use `dev` as the integration branch. Update `main` from `dev` when the user authorizes a release.

## UI copy

Show collectors only what helps them decide or act. Leave data-source and provenance names (TCGdex, TCGplayer, marketplace IDs), fetch and check times, cache or refresh state, internal reasons and record IDs out of the UI, even when the API returns them. Owner and admin review screens are exempt, and so are legally required credits such as the Published Deck page's not-endorsed notice. If you aren't sure something belongs, leave it out and ask.

## Agent workflow

Nontrivial work, meaning anything beyond a typo, a one-line change or a small doc tweak, starts with `/pstack:poteto-mode` and follows the playbook it picks. The project pins pstack; setup, the skill mapping and what is left out are in [docs/agents/pstack.md](docs/agents/pstack.md). Prizecheck's rules override pstack's:

- The owner types `/pstack:poteto-mode`; pstack's skills cannot be loaded with the Skill tool. An agent without it (a T3 Code delegate, a headless run, a subagent) reads `~/.claude/plugins/cache/prizecheck-pstack/pstack/<version>/skills/poteto-mode/SKILL.md` and `docs/harness/claude-code.md` in that plugin folder once per session and follows them with these overrides. If they are not installed, see Setup in [docs/agents/pstack.md](docs/agents/pstack.md). Codex and other agents without pstack follow CLAUDE.md and these overrides.
- Agents commit, push feature branches (`feature/*`, `fix/*`, `docs/*`, with `--force-with-lease` after a rebase) and open or edit pull requests to `dev` without asking (owner decision, 2026-12-01). Agents also use GitHub otherwise without asking: issues (create, edit, comment, close and reopen), pull request comments, reviews, ready, close and reopen, and workflow runs, reruns and cancels (owner decision, 2026-12-01; CLAUDE.md step 5 still says when the full test workflow is worth running). The owner approves every merge, every push to `dev` or `main` and every pull request to `main`, releases, deploys and production data writes. No pstack principle or autonomy rule overrides that.
- Do not use the Shipping, Babysit, Autopilot-full, Autopilot-stack or Autonomous run playbooks, or worktree cleanup's forced removal.
- Opening a PR ends at a pull request to `dev`, with commits and body per CLAUDE.md steps 4 and 5. The owner merges it.
- In a poteto-mode run, poteto-mode chooses its subagents, models and review panels, and that choice overrides the owner's personal implementer, reviewer and advisor routing (owner decision, 2026-11-30). Outside poteto-mode runs that routing is unchanged. Agents do not run `setup-pstack`; it writes per-user config and is the owner's call. A kickoff that includes pstack's `worker.md` overrides it in so many words: the agent may commit, push its feature branch and open its pull request to `dev`, commits and PR body follow CLAUDE.md steps 4 and 5, and the owner-approval list above stands over worker.md's no-questions and stop rules, so for those actions the agent reports back instead of acting (wording in Kickoffs, [docs/agents/pstack.md](docs/agents/pstack.md)).
- Prove behaviour with `/verify-prizecheck`; acceptance follows [docs/agents/verification.md](docs/agents/verification.md).
- Use `CONTEXT.md` terms and name ADR conflicts per [docs/agents/domain.md](docs/agents/domain.md). Tickets follow [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md) and [docs/agents/triage-labels.md](docs/agents/triage-labels.md).

### Issue tracker

Tickets are GitHub Issues on `ry-cen/prizecheck`; specs and Wayfinder artifacts are Markdown under `docs/planning/`. See `docs/agents/issue-tracker.md`.

### Triage labels

Use the five default engineering-skill triage labels. See `docs/agents/triage-labels.md`.

### Domain docs

This is a single-context repository using root `CONTEXT.md` and system-wide ADRs under `docs/adr/`. See `docs/agents/domain.md`.

### Verification

For checks, browser failures, or harness changes, read `docs/agents/verification.md`. `/verify-prizecheck` (`.claude/skills/verify-prizecheck/`) is the short path for driving a web or API flow through it.
