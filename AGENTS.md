## Branch policy

Use `dev` as the integration branch. Update `main` from `dev` when the user authorizes a release.

## UI copy

Show collectors only what helps them decide or act. Leave data-source and provenance names (TCGdex, TCGplayer, marketplace IDs), fetch and check times, cache or refresh state, internal reasons and record IDs out of the UI, even when the API returns them. Owner and admin review screens are exempt, and so are legally required credits such as the Published Deck page's not-endorsed notice. If you aren't sure something belongs, leave it out and ask.

## Approvals

- **No need to ask:** commits, pushes to feature branches (`--force-with-lease` after a rebase), pull requests to `dev`, issues, pull request comments and reviews, and workflow runs.
- **The owner approves:** every merge, push to `dev` or `main`, pull request to `main`, release, deploy and production data write. No pstack rule overrides this.

## Agent workflow

Anything beyond a typo, a one-line change or a small doc tweak runs under pstack's poteto-mode. The owner types `/pstack:poteto-mode`; an agent without it reads `~/.claude/plugins/cache/prizecheck-pstack/pstack/<version>/skills/poteto-mode/SKILL.md` and that plugin's `docs/harness/claude-code.md` once per session. Agents without pstack follow CLAUDE.md. Prizecheck's rules override pstack's ([docs/agents/pstack.md](docs/agents/pstack.md)):

- During a run, poteto-mode chooses its subagents, models and review panels over the owner's personal routing.
- Don't use the Shipping, Babysit, Autopilot-full, Autopilot-stack or Autonomous run playbooks, forced worktree removal, or `setup-pstack`.
- Work ends at a pull request to `dev`, with commits and body per CLAUDE.md steps 4 and 5.
- A kickoff that includes pstack's `worker.md` must carry the override under Kickoffs in [docs/agents/pstack.md](docs/agents/pstack.md).
- Prove behaviour with `/verify-prizecheck`.

## Reference

- Checks, browser failures and harness changes: [docs/agents/verification.md](docs/agents/verification.md)
- Domain terms and ADR conflicts: `CONTEXT.md`, `docs/adr/` and [docs/agents/domain.md](docs/agents/domain.md)
- Tickets and labels: [docs/agents/issue-tracker.md](docs/agents/issue-tracker.md) and [docs/agents/triage-labels.md](docs/agents/triage-labels.md). Specs live under `docs/planning/`.
