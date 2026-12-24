# PR-audits-and-workflows

Security, design-system, accessibility and code-quality audits on every pull request, run by Claude Code on a Claude subscription (not separately billed API usage).

Each audit:

- runs as its own GitHub Actions job, in parallel with the others;
- reads the repo's own standard for that area when it has one (see [Standards](#standards));
- posts inline review comments on the lines the PR changed, without repeating earlier ones;
- keeps one summary comment per audit up to date on the PR, and writes it to the run's summary page;
- hands its findings to the reconcile step, whose check fails when a Blocker is left (turn this off with `fail_on_blockers: false`).

## What's in here

| Path | What it is |
|---|---|
| `.claude-plugin/marketplace.json` | Makes this repo a Claude Code plugin marketplace named `claude-audits` |
| `plugins/pr-audits/` | The plugin: four audit skills, the reconcile skill, and the protocol they share |
| `plugins/pr-audits/protocol/pr-audit-protocol.md` | Input, trust, scope, severity, comment format and output, shared by every audit and the reconcile step |
| `plugins/pr-audits/skills/*/SKILL.md` | `security-audit`, `design-system-audit`, `accessibility-audit`, `code-quality-audit`, and `audit-reconcile`, which settles clashes between them |
| `.github/workflows/pr-audit.yml` | The reusable workflow every repo calls |
| `templates/claude-audits.yml` | The small workflow each repo adds |
| `ui-screenshots/` | A GitHub Action that takes before and after screenshots of a PR's pages, writes the pairs into the description, and labels the PR `ready-for-merge` once every check passes |
| `templates/ui-screenshots.yml`, `templates/ui-screenshots.json` | The workflow and the settings file each repo adds for screenshots |
| `plugins/pr-audits/skills/ui-screenshots/` | The skill Claude follows on every UI PR: set up the check, cover every visible change, report when it's ready |
| `scripts/rollout.sh` | Saves the token secret in each repo and opens the PR that adds the workflow |

Change the rules here once and every repo picks them up on its next PR, because callers use `@main`.

## How a PR gets audited

1. **Plan** picks the audits the PR needs from its changed files.
2. **Security**, **Design system**, **Accessibility** and **Code quality** run side by side. Each posts inline comments on the changed lines and keeps its own summary comment.
3. **Reconcile audits** runs after them. It reads every audit's findings and:
   - settles clashes between them by a fixed order: security, then accessibility (WCAG 2.2 AA), then the repo's design standard, then the repo's code standard, unless the repo's standards say otherwise. For example, when accessibility darkens the primary colour for contrast, the reconciled fix changes the colour token at its source and the design side keeps using the token;
   - merges findings two audits both made, and puts fixes that depend on each other in order;
   - checks the repo's open GitHub issues and links findings that an issue already tracks, notes issues the PR fixes, and flags an issue that a settled fix goes against. The audits don't file issues themselves; they comment on the PR;
   - keeps one **Reconciled audit result** comment, which is the one to read first, and posts an inline comment only where the settled fix differs from an audit's own comment.

The Reconcile audits check is the pass or fail result: it fails when a Blocker is left after reconciling. Make it the required check if you use branch protection.

The same order is written into every audit's rules too, so they mostly agree before the reconcile step has to settle anything.

## Before and after screenshots

Every PR that changes what users can see gets a **UI screenshots** check:

1. It waits for the PR's deploy preview (or, in build mode, builds the base and head commits on the runner).
2. It screenshots every page listed in `.github/ui-screenshots.json`, at each width and theme, on before (production or base) and after (preview or head), in the same state.
3. It compares each pair pixel by pixel and writes the ones that look different into the PR description, between `<!-- ui-screenshots:start -->` and `<!-- ui-screenshots:end -->`. Images are saved on a `ui-screenshots` branch, so PR branches stay clean and the images still load after merge. Each pair is one picture, before on the left and after on the right, so the page asks for one picture per pair. The pairs come in accordions: the one that's open when the page loads holds at most 20 pictures (10 pairs), every accordion holds at most 20 and the rest are closed. GitHub strips `loading="lazy"`, so closed ones still load their pictures; they keep the page short. Screens that look the same are listed by name. After writing, the check reads GitHub's rendering of the description and its comments back, opens every picture it wrote, and fails if one is missing or doesn't load. A PR where no screen changed gets no pictures and passes.
4. Once every other check on the commit has passed, it adds the `ready-for-merge` label and a comment, which notifies you. A new push takes the label off.

The check fails when a listed page couldn't be captured, including pages that need a sign-in when the repo has no `UI_SHOTS_EMAIL` and `UI_SHOTS_PASSWORD` secrets.

**Why on GitHub's runner:** pictures written into a PR from a Claude session are escaped and don't show, and Claude's cloud workspace can't download a headless browser. The runner can do both.

**Add it to a repo:** copy `templates/ui-screenshots.yml` to `.github/workflows/` and `templates/ui-screenshots.json` to `.github/`, then fill in production, the preview address and the check that says the preview deployed. Settings: `viewports`, `themes` (`color_scheme`, `local_storage`, `cookies`), `routes` (`path`, `selector`, `actions`, `auth`, `viewports`, `themes`, `mask`), `hide`, `mask`, `max_mask_share` (default 0.25: a shot a mask would cover more of is refused), `mask_color`, `seed_random` (default on: `Math.random` is seeded the same on both sides, with `random_seed`), `fixed_time` (an ISO date for a fixed clock, off by default), `loading_selectors` and `loading_seconds` (shots wait for these and for `[aria-busy="true"]` to clear, and are refused if they don't), `wait_ms`, `min_changed_pixels`, `auth`, `logins`, `picture` (a list of route names, or `route · viewport · theme` labels, to show as pictures; every screen is still taken and compared, and the other changed ones are named without pictures, for a PR whose full set would be too many). Sticky and fixed bars that overlap a `selector` shot are hidden, so a header can't land in the middle of a section; give the header a route of its own. After every run, look at every picture: `python3 scripts/inspect-ui-shots.py <owner/repo> <pr>` downloads them and flags any that are mostly mask colour or blank. A mask that names a bare element type (`canvas`) is refused. A route with `"auth": true` signs in with the default test login (`UI_SHOTS_EMAIL` / `UI_SHOTS_PASSWORD`); `"auth": "admin"` signs in with the login named `admin` under `logins`, so each screen can be taken as the right kind of user. To take them again on an open PR without pushing, add the `needs-screenshots` label (or run the workflow by hand with the PR number); that covers PRs opened before the check was added.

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
5. **Merge each PR.** The audits don't run on that PR itself: Claude Code's action skips a PR that adds or changes the workflow file calling it, because the file has to match the default branch. Its checks pass without a result. The audits start on the next PR opened or pushed after the merge.

To renew the token later, run `claude setup-token` again and `scripts/rollout.sh --secret-only` over the same repos.

## Keeping usage down

Runs count against your Claude plan's usage limits, the same pool as your other Claude use. The defaults are set to keep that low:

- Drafts, bot PRs, PRs from forks and PRs labelled `skip-claude-audits` are skipped.
- Design-system and accessibility audits run only when UI files change (`.vue`, `.svelte`, `.tsx`, CSS, theme config). Security and code quality skip PRs that only touch docs and images.
- A new push cancels the same audit still running on the previous push.
- Each audit stops after 30 turns or 20 minutes, and posts at most 10 inline comments.
- The reconcile step only uses your plan when there's something to reconcile: findings from two or more audits, or findings plus open issues to link. It stops after 20 turns and posts at most 5 inline comments.
- If a run can't finish (for example, you hit a usage limit), the PR's check stays green and the summary says it didn't finish.

Runs also use GitHub Actions minutes on private repos.

## Settings

Pass any of these under `with:` in a repo's `claude-audits.yml`:

| Input | Default | What it does |
|---|---|---|
| `audits` | `security,design-system,accessibility,code-quality` | Which audits run |
| `model` | Claude Code's default | Model for the audits, e.g. `claude-sonnet-5` to use less of your plan |
| `max_turns` | `30` | Most turns per audit |
| `timeout_minutes` | `20` | Most minutes per audit job |
| `max_inline_comments` | `10` | Most inline comments per audit per run |
| `fail_on_blockers` | `true` | Fail the Reconcile audits check when a Blocker is left after reconciling |
| `reconcile` | `true` | Run the reconcile step |
| `max_reconcile_turns` | `20` | Most turns for the reconcile step |
| `security_standard`, `design_standard`, `accessibility_standard`, `code_quality_standard` | auto | Comma-separated paths to the repo's standard docs |
| `ui_paths`, `non_code_paths` | see the workflow | Regexes that decide which audits a PR needs |

## Standards

Each audit judges a PR against the repo's own standard first, then its built-in checklist. With no path passed, it looks for:

- **Security:** `docs/security/security-standard.md`, other `docs/security/*.md`, `SECURITY.md`, then `CLAUDE.md`/`AGENTS.md`.
- **Design system:** `docs/design/*.md`, `docs/design-system*.md`, `DESIGN.md`, `docs/development/ui-conventions.md`, then `CLAUDE.md`/`AGENTS.md`. With none, it reads the system from the theme config (`app.config.ts`, main CSS, `components.json`).
- **Accessibility:** `docs/development/accessibility.md`, `docs/accessibility*.md`, `ACCESSIBILITY.md`, then `CLAUDE.md`/`AGENTS.md`. Target is WCAG 2.2 AA.
- **Code quality:** `docs/code-standards*.md`, `docs/development/code-standards*.md` or `conventions*.md`, `CODE_STANDARDS.md`, `CONVENTIONS.md`, then `CONTRIBUTING.md`/`CLAUDE.md`/`AGENTS.md`, plus the repo's lint and TypeScript config. With none, it checks for magic numbers, duplicated logic, silenced warnings, loose types, unused code, readability, correctness slips and missing tests, with Vue and TypeScript as the default stack.

Committing a repo's design standard as `docs/design/design-system.md` gives the design audit much more to go on than the theme config alone.

## Running an audit locally

```sh
claude plugin marketplace add JaidenDeChon/PR-audits-and-workflows
claude plugin install pr-audits@claude-audits
```

Then, on a branch, run `/pr-audits:security-audit` (or `design-system-audit`, `accessibility-audit`, `code-quality-audit`) in Claude Code. Locally it prints findings instead of posting comments.

## Keeping this repo private

It works, with two extra steps:

1. In this repo: Settings → Actions → General → Access → "Accessible from repositories owned by the user", so other repos can call the workflow.
2. Make a fine-grained personal access token with read-only **Contents** access to this one repo, and save it as `AUDITS_REPO_TOKEN` in each audited repo, so the runner can install the skills.

The token is visible to the audit job on the runner, which is why public is the recommended setup.
