// Writes the before and after screenshots into the PR description, between
// <!-- ui-screenshots:start --> and <!-- ui-screenshots:end -->, replacing the
// section from earlier runs. Images are served from the screenshots branch.
//
// Env: GH_TOKEN, PR_NUMBER, HEAD_SHA, OUT_DIR, SHOTS_BRANCH, SHOTS_COMMIT,
//      SHOTS_DIR (folder on that branch), MAX_PAIRS, FAIL_ON_MISSING,
//      LOGIN_ENV_NAMES (for the message when a sign-in is missing)
import fs from 'node:fs';
import path from 'node:path';
import { env, gh, repo, readJson, setOutput, summary } from './lib.mjs';

const pr = env('PR_NUMBER');
const sha = env('HEAD_SHA');
const outDir = env('OUT_DIR');
const shotsCommit = env('SHOTS_COMMIT');
const shotsDir = env('SHOTS_DIR');
const maxPairs = Number(env('MAX_PAIRS', '30'));
const failOnMissing = env('FAIL_ON_MISSING', 'true') === 'true';
const loginNames = env('LOGIN_ENV_NAMES', 'UI_SHOTS_EMAIL and UI_SHOTS_PASSWORD');
const width = env('IMAGE_WIDTH', '420');

const { sites, items } = readJson(path.join(outDir, 'manifest.json'));
const local = /^http:\/\/127\.0\.0\.1/.test(sites.after);
const url = (file) => `https://github.com/${repo}/blob/${shotsCommit}/${shotsDir}/${file}?raw=true`;
const img = (file, alt) => `<a href="${url(file)}"><img src="${url(file)}" width="${width}" alt="${alt}"></a>`;
const label = (i) => `${i.route} · ${i.viewport} · ${i.theme}`;
const by = (r) => items.filter((i) => i.result === r);

const changed = by('changed');
const fresh = by('new');
const same = by('same');
const needsLogin = by('needs-login');
const failed = [...by('failed'), ...by('before-failed')];

const lines = [];
lines.push('<!-- ui-screenshots:start -->');
lines.push('## Before and after screenshots');
lines.push('');
lines.push(
  `Taken by the **UI screenshots** check on ${sha.slice(0, 7)}, ${new Date().toISOString().slice(0, 10)}. ` +
    (local
      ? `Before: the base commit ${env('BASE_SHA').slice(0, 7)}, After: this PR's commit, both built and served on the runner.`
      : `Before: ${sites.before} · After: ${sites.after}.`) + ' Each pair is the same page, width and theme.',
);
lines.push('');
const tally = [
  `${changed.length} look different`,
  fresh.length && `${fresh.length} new`,
  `${same.length} look the same`,
  needsLogin.length && `${needsLogin.length} need a test sign-in`,
  failed.length && `${failed.length} couldn't be taken`,
].filter(Boolean);
lines.push(`**${items.length} screens checked:** ${tally.join(', ')}.`);
lines.push('');

let shown = 0;
for (const i of [...changed, ...fresh]) {
  if (shown >= maxPairs) break;
  shown += 1;
  lines.push(`### ${label(i)}${i.result === 'new' ? ' (new page)' : ''}`);
  lines.push('');
  if (i.result === 'new') {
    lines.push('| After |', '|---|', `| ${img(i.after, `${label(i)} after`)} |`);
  } else {
    lines.push('| Before | After |', '|---|---|', `| ${img(i.before, `${label(i)} before`)} | ${img(i.after, `${label(i)} after`)} |`);
    lines.push('', `<sub>${i.changed_pixels.toLocaleString('en-US')} pixels differ · [highlighted differences](${url(i.diff)})</sub>`);
  }
  lines.push('');
}
const hidden = changed.length + fresh.length - shown;
if (hidden > 0) {
  lines.push(`${hidden} more pairs are in [the screenshots folder](https://github.com/${repo}/tree/${shotsCommit}/${shotsDir}).`, '');
}
if (needsLogin.length) {
  lines.push(
    `**Not taken, needs a test sign-in:** ${needsLogin.map(label).join('; ')}. ` +
      `Add the repository secrets ${[...new Set(needsLogin.map((i) => i.login_env ?? loginNames))].join('; ')} for the test accounts and re-run the check.`,
    '',
  );
}
if (failed.length) {
  lines.push('**Couldn\'t be taken:**');
  for (const i of failed) lines.push(`- ${label(i)}: ${i.error ?? `${i.result}, HTTP ${i.before_http ?? i.http}`}`);
  lines.push('');
}
// Screens that look the same still get their picture, so the description shows
// every screen that was taken, never just a list of names. With nothing changed,
// they are the whole point of the section and start open.
if (same.length) {
  const open = changed.length + fresh.length === 0 ? ' open' : '';
  lines.push(`<details${open}><summary>${same.length} screens that look the same (one picture each, before and after match)</summary>`, '');
  const maxSame = Number(env('MAX_SAME', '120'));
  for (const i of same.slice(0, maxSame)) {
    if (!i.after) continue;
    lines.push(`**${label(i)}**`, '', img(i.after, `${label(i)}`), '');
  }
  if (same.length > maxSame) {
    lines.push(`${same.length - maxSame} more are in [the screenshots folder](https://github.com/${repo}/tree/${shotsCommit}/${shotsDir}).`, '');
  }
  lines.push('</details>', '');
}
lines.push('<!-- ui-screenshots:end -->');
const section = lines.join('\n');

const pull = await gh('GET', `/repos/${repo}/pulls/${pr}`);
let body = pull.body ?? '';
const re = /<!-- ui-screenshots:start -->[\s\S]*?<!-- ui-screenshots:end -->/;
if (re.test(body)) body = body.replace(re, section);
else {
  const footer = body.search(/\n---\n_Generated by \[Claude Code\]/);
  body = footer >= 0 ? `${body.slice(0, footer)}\n\n${section}\n${body.slice(footer)}` : `${body}\n\n${section}\n`;
}
await gh('PATCH', `/repos/${repo}/pulls/${pr}`, { body });
summary(section.replace(/<!--[^>]*-->/g, ''));

// Check the pictures the way a reader gets them: read the description back, and
// open every image it now shows. A picture that GitHub dropped from the text, or
// whose link doesn't answer with an image, fails the check.
const expected = [...section.matchAll(/<img src="([^"]+)"/g)].map((m) => m[1]);
// GitHub's own rendering of the description: an <img> it keeps names the file
// in its src or in data-canonical-src (when src points at GitHub's image proxy).
const rendered = (await gh('GET', `/repos/${repo}/pulls/${pr}`, undefined, 'application/vnd.github.html+json')).body_html ?? '';
const shownTags = [...rendered.matchAll(/<img\b[^>]*>/g)].map((m) => m[0].replace(/&amp;/g, '&'));
const broken = [];
for (const src of new Set(expected)) {
  const file = src.split('?')[0].split('/').pop();
  if (!shownTags.some((tag) => tag.includes(file))) { broken.push(`${src} (GitHub doesn't show it in the description)`); continue; }
  let ok = false, why = '';
  // The screenshots branch was pushed seconds ago; give the raw host a moment.
  for (let attempt = 1; attempt <= 6 && !ok; attempt++) {
    try {
      const res = await fetch(src, { redirect: 'follow' });
      const type = res.headers.get('content-type') ?? '';
      const bytes = res.ok ? (await res.arrayBuffer()).byteLength : 0;
      ok = res.ok && type.startsWith('image/') && bytes > 0;
      why = `HTTP ${res.status}, ${type || 'no type'}, ${bytes} bytes`;
      // A private repo's images open only for signed-in readers: there, check the
      // file through the API with the job's token instead.
      if (!ok && res.status === 404 && pull.base?.repo?.private) {
        const raw = await fetch(`${env('GITHUB_API_URL', 'https://api.github.com')}/repos/${repo}/contents/${shotsDir}/${file}?ref=${shotsCommit}`, {
          headers: { authorization: `Bearer ${env('GH_TOKEN')}`, accept: 'application/vnd.github.raw' },
        });
        const n = raw.ok ? (await raw.arrayBuffer()).byteLength : 0;
        ok = raw.ok && n > 0;
        why = `private repo, API HTTP ${raw.status}, ${n} bytes`;
      }
    } catch (err) { why = String(err.message ?? err); }
    if (!ok) await new Promise((r) => setTimeout(r, attempt * 5000));
  }
  if (!ok) broken.push(`${src} (${why})`);
}
if (expected.length === 0 && items.some((i) => i.after)) broken.push('the section shows no pictures at all');
if (broken.length) {
  console.log(`::error::${broken.length} picture(s) in the description don't load:\n${broken.join('\n')}`);
  summary(`**${broken.length} picture(s) don't load:**\n\n${broken.map((b) => `- ${b}`).join('\n')}`);
  process.exitCode = 1;
} else {
  console.log(`All ${new Set(expected).size} pictures in the description load.`);
}

const complete = broken.length === 0 && failed.length === 0 && (!failOnMissing || needsLogin.length === 0);
setOutput('complete', complete ? 'true' : 'false');
setOutput('changed', String(changed.length + fresh.length));
console.log(`Description updated: ${changed.length} changed, ${fresh.length} new, ${same.length} same, ${needsLogin.length} need sign-in, ${failed.length} failed`);
if (!complete) process.exitCode = 1;
