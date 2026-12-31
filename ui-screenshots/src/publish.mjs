// Writes the before and after screenshots into the PR description, between
// <!-- ui-screenshots:start --> and <!-- ui-screenshots:end -->, replacing the
// section from earlier runs. Every pair that looks different shows as two
// images, never as a link. The pairs come in accordions: the first one is open
// and the rest are closed. Accordions that don't fit in the description go into one or
// more PR comments, also as images. Images are served from the screenshots
// branch.
//
// Env: GH_TOKEN, PR_NUMBER, HEAD_SHA, OUT_DIR, SHOTS_BRANCH, SHOTS_COMMIT,
//      SHOTS_DIR (folder on that branch), FAIL_ON_MISSING,
//      LOGIN_ENV_NAMES (for the message when a sign-in is missing)
import fs from 'node:fs';
import path from 'node:path';
import { env, gh, ghAll, repo, readJson, setOutput, summary, sleep } from './lib.mjs';

const pr = env('PR_NUMBER');
const sha = env('HEAD_SHA');
const outDir = env('OUT_DIR');
const shotsCommit = env('SHOTS_COMMIT');
const shotsDir = env('SHOTS_DIR');
const failOnMissing = env('FAIL_ON_MISSING', 'true') === 'true';
const loginNames = env('LOGIN_ENV_NAMES', 'UI_SHOTS_EMAIL and UI_SHOTS_PASSWORD');
const width = env('IMAGE_WIDTH', '420');

const { sites, items } = readJson(path.join(outDir, 'manifest.json'));
const local = /^http:\/\/127\.0\.0\.1/.test(sites.after);
// A public repo's images load straight from raw.githubusercontent.com, which
// GitHub's web pages, mobile apps and notification mails all show. A private
// repo's raw files need a sign-in, so there the blob link (which GitHub's own
// pages resolve for anyone with access) is used.
const repoInfo = await gh('GET', `/repos/${repo}`);
const url = repoInfo?.private
  ? (file) => `https://github.com/${repo}/blob/${shotsCommit}/${shotsDir}/${file}?raw=true`
  : (file) => `https://raw.githubusercontent.com/${repo}/${shotsCommit}/${shotsDir}/${file}`;
// The pairs come in accordions: the accordion that's open when the page loads holds at most
// MAX_IMAGES_OPEN pictures, every accordion holds at most
// MAX_IMAGES_PER_ACCORDION, and the rest stay closed until the reader opens
// them. GitHub strips loading="lazy" from PR text, and a browser fetches an
// ordinary image even inside a closed accordion, so this sorts the page but
// doesn't cut how many pictures it asks for.
const MAX_IMAGES_OPEN = 20;
const MAX_IMAGES_PER_ACCORDION = 20;
const img = (file, alt, shownWidth = width) => `<img src="${url(file)}" width="${shownWidth}" alt="${alt}">`;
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
  [...changed, ...fresh].some((i) => i.pictured === false) &&
    `${[...changed, ...fresh].filter((i) => i.pictured !== false).length} of the changes pictured`,
  fresh.length && `${fresh.length} new`,
  `${same.length} look the same`,
  needsLogin.length && `${needsLogin.length} need a test sign-in`,
  failed.length && `${failed.length} couldn't be taken`,
].filter(Boolean);
lines.push(`**${items.length} screens checked:** ${tally.join(', ')}.`);
lines.push('');

// One block per pair: one joined picture, before on the left and after on the
// right, or two pictures side by side from a run that didn't join them.
const pairWidth = String(Number(width) * 2);
const pairBlock = (i) => {
  const out = [`### ${label(i)}${i.result === 'new' ? ' (new page)' : ''}`, ''];
  if (i.result === 'new') out.push('| After |', '|---|', `| ${img(i.after, `${label(i)} after`)} |`);
  else if (i.pair) {
    out.push('| Before (left) and after (right) |', '|---|', `| ${img(i.pair, `${label(i)} before and after`, pairWidth)} |`);
    out.push('', `<sub>${i.changed_pixels.toLocaleString('en-US')} pixels differ</sub>`);
  } else {
    out.push('| Before | After |', '|---|---|', `| ${img(i.before, `${label(i)} before`)} | ${img(i.after, `${label(i)} after`)} |`);
    out.push('', `<sub>${i.changed_pixels.toLocaleString('en-US')} pixels differ</sub>`);
  }
  out.push('');
  return out.join('\n');
};
// Group the pairs into accordions. A new page or a joined pair is one picture,
// an unjoined pair two.
const imageCount = (i) => (i.result === 'new' || i.pair ? 1 : 2);
// The repo's picture setting can narrow which changed screens get pictures.
const shown = [...changed, ...fresh].filter((i) => i.pictured !== false);
const unpictured = [...changed, ...fresh].filter((i) => i.pictured === false);
const groups = [];
for (const i of shown) {
  const last = groups[groups.length - 1];
  const limit = last?.open ? Math.min(MAX_IMAGES_OPEN, MAX_IMAGES_PER_ACCORDION) : MAX_IMAGES_PER_ACCORDION;
  if (last && last.images + imageCount(i) <= limit) {
    last.items.push(i);
    last.images += imageCount(i);
  } else {
    groups.push({ open: groups.length === 0, items: [i], images: imageCount(i) });
  }
}
let first = 0;
const pairs = groups.map((g) => {
  const from = first + 1;
  first += g.items.length;
  const range = from === first ? `Screen ${from}` : `Screens ${from} to ${first}`;
  return [
    `<details${g.open ? ' open' : ''}><summary><b>${range} of ${shown.length}</b>: ${g.items.map((i) => i.route).filter((r, n, all) => all.indexOf(r) === n).join(', ')}</summary>`,
    '',
    ...g.items.map(pairBlock),
    '</details>',
    '',
  ].join('\n');
});
lines.push('__PAIRS__');
if (unpictured.length) {
  lines.push(
    `<details><summary>${unpictured.length} other ${unpictured.length === 1 ? 'screen looks' : 'screens look'} different, not pictured this time</summary>`,
    '',
    unpictured.map(label).join('; '),
    '',
    '</details>',
    '',
  );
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
if (same.length) {
  lines.push('<details><summary>Screens that look the same</summary>', '');
  lines.push(same.map(label).join('; '), '', '</details>', '');
}
const pull = await gh('GET', `/repos/${repo}/pulls/${pr}`);
const re = /<!-- ui-screenshots:start -->[\s\S]*?<!-- ui-screenshots:end -->/;
const original = pull.body ?? '';

// GitHub caps a description or comment at 65,536 characters. Fill the
// description first, then put the remaining pairs in comments.
const LIMIT = 60000;
const overhead = original.replace(re, '').length + lines.join('\n').length + 400;
const inBody = [];
const rest = [...pairs];
let used = overhead;
while (rest.length && used + rest[0].length + 1 <= LIMIT) {
  used += rest[0].length + 1;
  inBody.push(rest.shift());
}
const commentChunks = [];
for (const block of rest) {
  const last = commentChunks[commentChunks.length - 1];
  if (last && last.join('\n').length + block.length + 1 <= LIMIT) last.push(block);
  else commentChunks.push([block]);
}

const tailLines = [];
if (commentChunks.length) {
  const later = rest.reduce((n, block) => n + (block.match(/^### /gm)?.length ?? 0), 0);
  tailLines.push(`The other ${later} pairs are in the ${commentChunks.length === 1 ? 'comment' : `${commentChunks.length} comments`} below, as images, in closed sections.`, '');
}
const sectionLines = [lines[0], ...lines.slice(1, lines.indexOf('__PAIRS__')), ...inBody, ...tailLines, ...lines.slice(lines.indexOf('__PAIRS__') + 1), '<!-- ui-screenshots:end -->'];
const section = sectionLines.join('\n');

let body = original;
if (re.test(body)) body = body.replace(re, section);
else {
  const footer = body.search(/\n---\n_Generated by \[Claude Code\]/);
  body = footer >= 0 ? `${body.slice(0, footer)}\n\n${section}\n${body.slice(footer)}` : `${body}\n\n${section}\n`;
}
await gh('PATCH', `/repos/${repo}/pulls/${pr}`, { body });

// Overflow comments: edit this check's earlier ones in place, add more if
// needed, and empty the ones no longer used so stale pictures don't linger.
const MORE = '<!-- ui-screenshots:more -->';
const comments = (await ghAll(`/repos/${repo}/issues/${pr}/comments`)).filter((c) => c.body?.startsWith(MORE));
for (let n = 0; n < Math.max(commentChunks.length, comments.length); n += 1) {
  const chunk = commentChunks[n];
  const text = chunk
    ? [MORE, `## Before and after screenshots, part ${n + 2}`, '', `Taken on ${sha.slice(0, 7)}.`, '', ...chunk].join('\n')
    : [MORE, `_Screenshots from an earlier commit; the latest are in the description._`].join('\n');
  if (comments[n]) await gh('PATCH', `/repos/${repo}/issues/comments/${comments[n].id}`, { body: text });
  else if (chunk) await gh('POST', `/repos/${repo}/issues/${pr}/comments`, { body: text });
}
summary(section.replace(/<!--[^>]*-->/g, ''));

// Check the pictures the way a reader gets them: GitHub's own rendering of the
// description and this check's comments must show every image the check wrote,
// and every image address must answer with a picture. Anything else fails the
// check. A PR where no screen changed has no pictures and passes.
const expected = [...new Set([section, ...commentChunks.map((c) => c.join('\n'))].join('\n').match(/<img src="[^"]+"/g)?.map((t) => t.slice(10, -1)) ?? [])];
const html = 'application/vnd.github.html+json';
const renderedParts = [(await gh('GET', `/repos/${repo}/pulls/${pr}`, undefined, html)).body_html ?? ''];
for (const c of await ghAll(`/repos/${repo}/issues/${pr}/comments`)) {
  if (c.body?.startsWith(MORE)) renderedParts.push((await gh('GET', `/repos/${repo}/issues/comments/${c.id}`, undefined, html)).body_html ?? '');
}
const shownTags = renderedParts.join('\n').match(/<img\b[^>]*>/g) ?? [];
const broken = [];
for (const src of expected) {
  const file = src.split('?')[0].split('/').pop();
  if (!shownTags.some((tag) => tag.includes(file))) { broken.push(`${file}: GitHub doesn't show it in the PR`); continue; }
  let ok = false;
  let why = '';
  // The screenshots branch was pushed seconds ago, so give it a few tries.
  for (let attempt = 1; attempt <= 6 && !ok; attempt += 1) {
    try {
      const res = repoInfo?.private
        // A private repo's pictures open only for signed-in readers: fetch the file with the job's token.
        ? await fetch(`${env('GITHUB_API_URL', 'https://api.github.com')}/repos/${repo}/contents/${shotsDir}/${file}?ref=${shotsCommit}`,
          { headers: { authorization: `Bearer ${env('GH_TOKEN')}`, accept: 'application/vnd.github.raw' } })
        : await fetch(src, { redirect: 'follow' });
      const bytes = res.ok ? new Uint8Array(await res.arrayBuffer()) : new Uint8Array();
      const png = bytes.length > 8 && bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47;
      ok = res.ok && png;
      why = `HTTP ${res.status}, ${bytes.length} bytes${res.ok && !png ? ', not a PNG' : ''}`;
    } catch (err) {
      why = String(err.message ?? err);
    }
    if (!ok) await sleep(attempt * 5000);
  }
  if (!ok) broken.push(`${file}: ${why}`);
}
if (broken.length) {
  console.log(`::error::${broken.length} screenshot(s) don't show in the PR:\n${broken.join('\n')}`);
  summary(`**${broken.length} screenshot(s) don't show in the PR:**\n\n${broken.map((b) => `- ${b}`).join('\n')}`);
} else {
  console.log(`All ${expected.length} pictures show in the PR and load.`);
}

const complete = broken.length === 0 && failed.length === 0 && (!failOnMissing || needsLogin.length === 0);
setOutput('complete', complete ? 'true' : 'false');
setOutput('changed', String(changed.length + fresh.length));
console.log(`Description updated: ${changed.length} changed, ${fresh.length} new, ${same.length} same, ${needsLogin.length} need sign-in, ${failed.length} failed`);
if (!complete) process.exitCode = 1;
