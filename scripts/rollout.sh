#!/usr/bin/env bash
# Roll the Claude PR audits out to your repos.
#
# For each repo: saves CLAUDE_CODE_OAUTH_TOKEN as an Actions secret, then (unless
# --secret-only) opens a PR that adds .github/workflows/claude-audits.yml from
# templates/claude-audits.yml. Nothing is merged.
#
# Usage:
#   scripts/rollout.sh [--secret-only] owner/repo [owner/repo ...]
#   scripts/rollout.sh --list                 # show your non-archived, non-fork repos
#
# The token comes from $CLAUDE_CODE_OAUTH_TOKEN, or you're asked for it (input hidden).
# Get one with: claude setup-token
#
# Needs: gh (signed in with access to the repos), base64, jq.

set -euo pipefail

here=$(cd "$(dirname "$0")/.." && pwd)
template="$here/templates/claude-audits.yml"
workflow_path=".github/workflows/claude-audits.yml"
branch="add-claude-audits"
secret_only=false

if [[ "${1:-}" == "--list" ]]; then
  owner=$(gh api user --jq .login)
  gh repo list "$owner" --limit 200 --no-archived --source --json nameWithOwner --jq '.[].nameWithOwner'
  exit 0
fi

if [[ "${1:-}" == "--secret-only" ]]; then
  secret_only=true
  shift
fi

if [[ $# -eq 0 ]]; then
  sed -n '2,15p' "$0" | sed 's/^# \{0,1\}//'
  exit 1
fi

token="${CLAUDE_CODE_OAUTH_TOKEN:-}"
if [[ -z "$token" ]]; then
  read -rsp "Paste the token from 'claude setup-token': " token
  echo
fi
[[ -n "$token" ]] || { echo "No token given." >&2; exit 1; }

content=$(base64 < "$template" | tr -d '\n')

for repo in "$@"; do
  echo "== $repo"

  printf '%s' "$token" | gh secret set CLAUDE_CODE_OAUTH_TOKEN --repo "$repo"
  echo "   secret saved"

  $secret_only && continue

  if gh api "repos/$repo/contents/$workflow_path" --silent 2>/dev/null; then
    echo "   $workflow_path already exists, no PR opened"
    continue
  fi

  base=$(gh api "repos/$repo" --jq .default_branch)
  sha=$(gh api "repos/$repo/git/ref/heads/$base" --jq .object.sha)

  if ! gh api "repos/$repo/git/ref/heads/$branch" --silent 2>/dev/null; then
    gh api "repos/$repo/git/refs" -f ref="refs/heads/$branch" -f sha="$sha" --silent
  fi

  gh api -X PUT "repos/$repo/contents/$workflow_path" \
    -f message="Add Claude PR audits" \
    -f content="$content" \
    -f branch="$branch" --silent

  url=$(gh pr create --repo "$repo" --base "$base" --head "$branch" \
    --title "Add Claude PR audits" \
    --body "Adds security, design-system, accessibility and code-quality audits on every PR, run on the Claude subscription through JaidenDeChon/PR-audits-and-workflows. Each audit posts inline comments on changed lines and keeps one summary comment up to date. Drafts, bot PRs and PRs labelled \`skip-claude-audits\` are skipped.")
  echo "   PR: $url"
done
