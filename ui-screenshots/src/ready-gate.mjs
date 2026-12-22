// Once every other check on the PR's head commit has finished, labels the PR
// `ready-for-merge` and keeps one comment saying so, which notifies the author.
// Takes the label off when any check fails, the branch conflicts, or the
// screenshots are incomplete.
//
// Env: GH_TOKEN, PR_NUMBER, HEAD_SHA, SHOTS_COMPLETE, READY_LABEL,
//      READY_TIMEOUT_MINUTES, GITHUB_RUN_ID
import { env, gh, ghAll, repo, sleep, summary } from './lib.mjs';

const pr = env('PR_NUMBER');
const sha = env('HEAD_SHA');
const labelName = env('READY_LABEL', 'ready-for-merge');
const timeoutMin = Number(env('READY_TIMEOUT_MINUTES', '45'));
const runId = env('GITHUB_RUN_ID');
const marker = '<!-- ui-screenshots:ready -->';
const bad = new Set(['failure', 'cancelled', 'timed_out', 'action_required', 'startup_failure', 'stale']);

async function setReady(ready, text) {
  const comments = await ghAll(`/repos/${repo}/issues/${pr}/comments`);
  const mine = comments.find((c) => c.body?.includes(marker));
  if (ready) {
    await gh('POST', `/repos/${repo}/labels`, { name: labelName, color: '2da44e', description: 'Screenshots in the description and every check passed' }).catch(() => {});
    await gh('POST', `/repos/${repo}/issues/${pr}/labels`, { labels: [labelName] });
    const body = `${marker}\n${text}`;
    if (mine) await gh('DELETE', `/repos/${repo}/issues/comments/${mine.id}`);
    await gh('POST', `/repos/${repo}/issues/${pr}/comments`, { body });
  } else {
    await gh('DELETE', `/repos/${repo}/issues/${pr}/labels/${encodeURIComponent(labelName)}`);
    if (mine) await gh('DELETE', `/repos/${repo}/issues/comments/${mine.id}`);
  }
  summary(`**Ready for merge:** ${ready ? 'yes' : 'no'}. ${text}`);
  console.log(text);
}

if (env('SHOTS_COMPLETE') !== 'true') {
  await setReady(false, 'Not ready: the before and after screenshots are incomplete (see the description).');
  process.exit(0);
}

const deadline = Date.now() + timeoutMin * 60_000;
let summaryText = '';
for (;;) {
  const head = (await gh('GET', `/repos/${repo}/pulls/${pr}`));
  if (head.head.sha !== sha) {
    console.log('A newer commit was pushed; its own run decides.');
    process.exit(0);
  }
  // A check that ran more than once on this commit (a re-run, a new label) counts by its latest run only.
  const latest = new Map();
  for (const c of await ghAll(`/repos/${repo}/commits/${sha}/check-runs`, 'check_runs')) {
    if (String(c.details_url ?? '').includes(`/actions/runs/${runId}/`)) continue;
    const key = `${c.app?.id ?? ''}:${c.name}`;
    const seen = latest.get(key);
    if (!seen || new Date(c.started_at) > new Date(seen.started_at)) latest.set(key, c);
  }
  // Earlier runs of this same check (the job is named "UI screenshots") are superseded by this one.
  const selfName = env('SELF_CHECK_NAME', 'UI screenshots');
  const runs = [...latest.values()].filter((c) => c.name !== selfName);
  const statuses = (await gh('GET', `/repos/${repo}/commits/${sha}/status`))?.statuses ?? [];
  const pending = runs.filter((c) => c.status !== 'completed').map((c) => c.name)
    .concat(statuses.filter((s) => s.state === 'pending').map((s) => s.context));
  const failed = runs.filter((c) => bad.has(c.conclusion)).map((c) => c.name)
    .concat(statuses.filter((s) => s.state === 'failure' || s.state === 'error').map((s) => s.context));
  if (failed.length) {
    await setReady(false, `Not ready: ${failed.join(', ')} failed on ${sha.slice(0, 7)}.`);
    process.exit(0);
  }
  if (!pending.length) {
    if (head.draft) {
      await setReady(false, 'Not ready: the PR is a draft.');
    } else if (head.mergeable_state === 'dirty') {
      await setReady(false, 'Not ready: the branch has merge conflicts with its base.');
    } else {
      const n = runs.length + statuses.length;
      summaryText = `Ready for your merge: the before and after screenshots are in the description and all ${n} other checks passed on ${sha.slice(0, 7)}.`;
      await setReady(true, summaryText);
    }
    process.exit(0);
  }
  if (Date.now() > deadline) {
    await setReady(false, `Not ready yet: still waiting on ${pending.join(', ')} after ${timeoutMin} minutes. Re-run this check once they finish.`);
    process.exit(0);
  }
  await sleep(30_000);
}
