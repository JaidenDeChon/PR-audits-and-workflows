// Waits until the PR's preview is up: every check or status named in WAIT_FOR
// has passed on the head commit, then AFTER_URL (and BEFORE_URL) answer.
//
// Env: GH_TOKEN, HEAD_SHA, WAIT_FOR (comma-separated names), WAIT_MINUTES,
//      SETTLE_SECONDS, BEFORE_URL, AFTER_URL
import { env, gh, ghAll, repo, sleep } from './lib.mjs';

const sha = env('HEAD_SHA');
const names = env('WAIT_FOR').split(',').map((s) => s.trim()).filter(Boolean);
const deadline = Date.now() + Number(env('WAIT_MINUTES', '20')) * 60_000;
const ok = new Set(['success', 'neutral', 'skipped']);

while (names.length) {
  const runs = await ghAll(`/repos/${repo}/commits/${sha}/check-runs`, 'check_runs');
  const statuses = (await gh('GET', `/repos/${repo}/commits/${sha}/status`))?.statuses ?? [];
  const state = names.map((n) => {
    const run = runs.find((c) => c.name === n);
    if (run) return run.status !== 'completed' ? 'pending' : ok.has(run.conclusion) ? 'ok' : `failed (${run.conclusion})`;
    const st = statuses.find((s) => s.context === n);
    if (st) return st.state === 'success' ? 'ok' : st.state === 'pending' ? 'pending' : `failed (${st.state})`;
    return 'missing';
  });
  const failed = names.filter((n, i) => state[i].startsWith('failed'));
  if (failed.length) throw new Error(`The preview didn't deploy: ${failed.map((n) => `${n} ${state[names.indexOf(n)]}`).join(', ')}`);
  if (state.every((s) => s === 'ok')) break;
  if (Date.now() > deadline) throw new Error(`Gave up waiting for ${names.filter((n, i) => state[i] !== 'ok').join(', ')}`);
  console.log(names.map((n, i) => `${n}: ${state[i]}`).join(' · '));
  await sleep(20_000);
}
await sleep(Number(env('SETTLE_SECONDS', '20')) * 1000);

for (const name of ['BEFORE_URL', 'AFTER_URL']) {
  const url = env(name);
  for (;;) {
    const res = await fetch(url, { redirect: 'follow' }).catch((e) => ({ status: 0, statusText: e.message }));
    if (res.status > 0 && res.status < 400) break;
    if (Date.now() > deadline) throw new Error(`${url} answered ${res.status} ${res.statusText ?? ''}`);
    console.log(`${url}: ${res.status}, waiting`);
    await sleep(15_000);
  }
}
console.log('Preview is up.');
