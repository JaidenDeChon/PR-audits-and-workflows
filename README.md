# PR-audits-and-workflows

Security, design-system and accessibility audits on every pull request, run by Claude Code on a Claude subscription (not separately billed API usage).

Each audit:

- runs as its own GitHub Actions job, in parallel with the others;
- reads the repo's own standard for that area when it has one (see [Standards](#standards));
- posts inline review comments on the lines the PR changed, without repeating earlier ones;
- keeps one summary comment per audit up to date on the PR, and writes it to the run's summary page;
- fails its check when it finds a Blocker (turn this off with `fail_on_blockers: false`).

## What's in here

| Path | What it is |
|---|---|
| `.claude-plugin/marketplace.json` | Makes this repo a Claude Code plugin marketplace named `claude-audits` |
| `plugins/pr-audits/` | The plugin: three skills plus the protocol they share |
| `plugins/pr-audits/protocol/pr-audit-protocol.md` | Input, trust, scope, severity, comment format and output, shared by all three audits |
| `plugins/pr-audits/skills/*/SKILL.md` | `security-audit`, `design-system-audit`, `accessibility-audit` |
| `.github/workflows/pr-audit.yml` | The reusable workflow every repo calls |
| `templates/claude-audits.yml` | The small workflow each repo adds |
| `scripts/rollout.sh` | Saves the token secret in each repo and opens the PR that adds the workflow |

Change the rules here once and every repo picks them up on its next PR, because callers use `@main`.

## Setup

1. **Make this repo public** (Settings → General → Danger Zone → Change visibility). Other repos install the skills and call the workflow from here, and GitHub only lets them do that without extra setup when it's public. Nothing in it is secret. To keep it private instead, see [Keeping this repo private](#keeping-this-repo-private).
2. **Install the Claude GitHub App** on the repos you want audited, or on all of them: <https://github.com/apps/claude>. The audits post inline comments through it.
3. **Make a subscription token** on your own machine:
   ```sh
   claude setup-token
   ```
   It prints a long-lived token tied to your Claude plan. Treat it like a password.
4. **Roll out** from a clone of this repo:
   ```sh
   scripts/rollout.sh --list                                   # see your repos
   scripts/rollout.sh JaidenDeChon/some-repo JaidenDeChon/other-repo
   ```
   For each repo it saves `CLAUDE_CODE_OAUTH_TOKEN` as an Actions secret and opens a PR adding `.github/workflows/claude-audits.yml`. For a repo that already has the workflow PR, add `--secret-only`.
5. **Merge each PR.** The audits run on that PR itself first, so you'll see them work before merging.

To renew the token later, run `claude setup-token` again and `scripts/rollout.sh --secret-only` over the same repos.

## Keeping usage down

Runs count against your Claude plan's usage limits, the same pool as your other Claude use. The defaults are set to keep that low:

- Drafts, bot PRs, PRs from forks and PRs labelled `skip-claude-audits` are skipped.
- Design-system and accessibility audits run only when UI files change (`.vue`, `.svelte`, `.tsx`, CSS, theme config). Security skips PRs that only touch docs and images.
- A new push cancels the same audit still running on the previous push.
- Each audit stops after 30 turns or 20 minutes, and posts at most 10 inline comments.
- If a run can't finish (for example, you hit a usage limit), the PR's check stays green and the summary says it didn't finish.

Runs also use GitHub Actions minutes on private repos.

## Settings

Pass any of these under `with:` in a repo's `claude-audits.yml`:

| Input | Default | What it does |
|---|---|---|
| `audits` | `security,design-system,accessibility` | Which audits run |
| `model` | Claude Code's default | Model for the audits, e.g. `claude-sonnet-5` to use less of your plan |
| `max_turns` | `30` | Most turns per audit |
| `timeout_minutes` | `20` | Most minutes per audit job |
| `max_inline_comments` | `10` | Most inline comments per audit per run |
| `fail_on_blockers` | `true` | Fail the audit's check on a Blocker |
| `security_standard`, `design_standard`, `accessibility_standard` | auto | Comma-separated paths to the repo's standard docs |
| `ui_paths`, `non_code_paths` | see the workflow | Regexes that decide which audits a PR needs |

## Standards

Each audit judges a PR against the repo's own standard first, then its built-in checklist. With no path passed, it looks for:

- **Security:** `docs/security/security-standard.md`, other `docs/security/*.md`, `SECURITY.md`, then `CLAUDE.md`/`AGENTS.md`.
- **Design system:** `docs/design/*.md`, `docs/design-system*.md`, `DESIGN.md`, `docs/development/ui-conventions.md`, then `CLAUDE.md`/`AGENTS.md`. With none, it reads the system from the theme config (`app.config.ts`, main CSS, `components.json`).
- **Accessibility:** `docs/development/accessibility.md`, `docs/accessibility*.md`, `ACCESSIBILITY.md`, then `CLAUDE.md`/`AGENTS.md`. Target is WCAG 2.2 AA.

Committing a repo's design standard as `docs/design/design-system.md` gives the design audit much more to go on than the theme config alone.

## Running an audit locally

```sh
claude plugin marketplace add JaidenDeChon/PR-audits-and-workflows
claude plugin install pr-audits@claude-audits
```

Then, on a branch, run `/pr-audits:security-audit` (or `design-system-audit`, `accessibility-audit`) in Claude Code. Locally it prints findings instead of posting comments.

## Keeping this repo private

It works, with two extra steps:

1. In this repo: Settings → Actions → General → Access → "Accessible from repositories owned by the user", so other repos can call the workflow.
2. Make a fine-grained personal access token with read-only **Contents** access to this one repo, and save it as `AUDITS_REPO_TOKEN` in each audited repo, so the runner can install the skills.

The token is visible to the audit job on the runner, which is why public is the recommended setup.
