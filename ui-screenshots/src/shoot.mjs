// Takes a screenshot of every configured page on the "before" and "after" sites,
// compares each pair pixel by pixel, and writes the images and a manifest.
//
// Usage: node shoot.mjs <config.json> <out-dir>
// Env: BEFORE_URL, AFTER_URL (site roots), plus whatever env names the config's
// auth block points at for the sign-in email and password.
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright';
import { PNG } from 'pngjs';
import pixelmatch from 'pixelmatch';
import { env, readJson, slug } from './lib.mjs';

const [configPath, outDir] = process.argv.slice(2);
const config = readJson(configPath);
fs.mkdirSync(outDir, { recursive: true });

const sites = {
  before: env('BEFORE_URL').replace(/\/$/, ''),
  after: env('AFTER_URL').replace(/\/$/, ''),
};
for (const [side, url] of Object.entries(sites)) {
  if (!/^https?:\/\//.test(url)) throw new Error(`No ${side} URL (got "${url}")`);
}

const viewports = config.viewports ?? [{ name: 'desktop', width: 1280, height: 800 }];
const themes = config.themes ?? [{ name: 'light', color_scheme: 'light' }];
const routes = config.routes ?? [{ name: 'Home', path: '/' }];
const waitMs = config.wait_ms ?? 800;
const maxHeight = config.max_height ?? 4000;
const minChanged = config.min_changed_pixels ?? 30;
const navTimeout = (config.timeout_seconds ?? 45) * 1000;
// A mask is for a small live area (a clock, a random board). One that covers most of
// a screen hides the page itself and leaves a solid block of mask colour, so any shot
// past this share is refused instead of posted. A route can raise it with its own
// max_mask_share when hiding most of that one screen really is the intent.
const maxMaskShare = config.max_mask_share ?? 0.25;
const maskColor = config.mask_color ?? '#FF00FF';
// A bare element type ("canvas", "video", "img") masks every one on every screen,
// which has hidden whole globes, maps and boards. Masks must name the element.
for (const sel of [...(config.mask ?? []), ...(config.routes ?? []).flatMap((r) => r.mask ?? [])]) {
  if (/^[a-z][a-z0-9-]*$/i.test(sel.trim())) {
    throw new Error(`Mask "${sel}" names an element type, so it hides every ${sel} on every screen. Name the one element instead (an id or class, scoped to its section).`);
  }
}
// Still loading: a shot is retried until none of these is visible in it, and
// refused if one still is, so a spinner or skeleton is never compared.
const loadingSelectors = [
  '[aria-busy="true"]', '[data-loading="true"]',
  ...(config.loading_selectors ?? []),
];
const loadingWaitMs = (config.loading_seconds ?? 15) * 1000;
const idleTimeout = (config.idle_seconds ?? 8) * 1000;

const freezeCss = `*,*::before,*::after{animation-duration:0s!important;animation-delay:0s!important;
transition-duration:0s!important;transition-delay:0s!important;caret-color:transparent!important;
scroll-behavior:auto!important}`;
// Deploy-preview toolbars are never part of the app.
const defaultHide = ['netlify-drawer', '#netlify-drawer', 'iframe[title*="Netlify" i]', 'vercel-live-feedback', '#vercel-live-feedback'];
const hideCss = [...defaultHide, ...(config.hide ?? [])].map((s) => `${s}{visibility:hidden!important}`).join('\n');
const blockUrls = ['**/netlify-cdp-loader.netlify.app/**', '**/vercel.live/**', ...(config.block_urls ?? [])];

const auth = config.auth;
// Test logins by name. "default" comes from auth.email_env / auth.password_env;
// config.logins adds more, e.g. { "pet_parent": { "email_env": "...", "password_env": "..." } }.
// A route picks one with "auth": "pet_parent"; "auth": true means "default".
const logins = {
  default: { email_env: auth?.email_env ?? 'UI_SHOTS_EMAIL', password_env: auth?.password_env ?? 'UI_SHOTS_PASSWORD' },
  ...(config.logins ?? {}),
};
const loginFor = (route) => (route.auth === true ? 'default' : route.auth || null);
function credentials(name) {
  const l = logins[name];
  if (!l) throw new Error(`No login named "${name}" in the settings' logins`);
  return { email: env(l.email_env), password: env(l.password_env), names: `${l.email_env} and ${l.password_env}` };
}

async function signIn(page, base, { email: authEmail, password: authPassword }) {
  await page.goto(base + auth.login_path, { waitUntil: 'load', timeout: navTimeout });
  await page.waitForLoadState('networkidle', { timeout: idleTimeout }).catch(() => {});
  // open_selector: one selector, or a list clicked in order. In a list, a step
  // that isn't visible at this width is skipped, so one setting can open a
  // phone's menu drawer first and still work on desktop.
  const openSteps = [auth.open_selector ?? []].flat();
  for (const sel of openSteps) {
    if (openSteps.length > 1 && !(await page.locator(sel).first().isVisible().catch(() => false))) continue;
    await page.click(sel);
  }
  await page.waitForSelector(auth.email_selector ?? 'input[type=email]', { timeout: navTimeout });
  await page.fill(auth.email_selector ?? 'input[type=email]', authEmail);
  if (auth.continue_selector) await page.click(auth.continue_selector);
  await page.fill(auth.password_selector ?? 'input[type=password]', authPassword);
  await Promise.all([
    page.waitForLoadState('networkidle', { timeout: idleTimeout }).catch(() => {}),
    page.click(auth.submit_selector ?? 'button[type=submit]'),
  ]);
  if (auth.success_selector) await page.waitForSelector(auth.success_selector, { timeout: navTimeout });
  else await page.waitForTimeout(2000);
}

async function runActions(page, actions = []) {
  for (const a of actions) {
    if (a.click) await page.click(a.click);
    else if (a.hover) await page.hover(a.hover);
    else if (a.focus) await page.focus(a.focus);
    else if (a.fill) await page.fill(a.fill[0], a.fill[1]);
    else if (a.press) await page.keyboard.press(a.press);
    else if (a.wait_for) await page.waitForSelector(a.wait_for, { timeout: navTimeout });
    else if (a.scroll_to) await page.locator(a.scroll_to).first().scrollIntoViewIfNeeded();
    else if (a.wait) await page.waitForTimeout(a.wait);
    else throw new Error(`Unknown action ${JSON.stringify(a)}`);
  }
}

async function waitForLoaded(page, target, selectors) {
  const deadline = Date.now() + loadingWaitMs;
  for (;;) {
    const busy = await page.evaluate(({ target, selectors }) => {
      const root = target ? document.querySelector(target) : document.body;
      if (!root) return null;
      const r = root.getBoundingClientRect();
      for (const sel of selectors) {
        for (const el of document.querySelectorAll(sel)) {
          const b = el.getBoundingClientRect();
          const shown = b.width > 0 && b.height > 0 && getComputedStyle(el).visibility !== 'hidden';
          if (shown && (root.contains(el) || el.contains(root) || (b.bottom > r.top && b.top < r.bottom))) return sel;
        }
      }
      return null;
    }, { target: target ?? null, selectors });
    if (!busy) return;
    if (Date.now() > deadline) throw new Error(`Still loading after ${loadingWaitMs / 1000}s ("${busy}" is showing): the shot would compare a loading state`);
    await page.waitForTimeout(500);
  }
}

// A sticky or fixed bar outside a section (a site header, a cookie banner) gets
// painted over the section's content when the section is shot: in a tall section
// it lands in the middle. Hide every such bar that overlaps the section; give the
// bar a route of its own to see it.
async function hideStuckBars(page, target) {
  await page.evaluate((target) => {
    const el = document.querySelector(target);
    if (!el) return;
    const r = el.getBoundingClientRect();
    for (const node of document.querySelectorAll('body *')) {
      if (node === el || el.contains(node) || node.contains(el)) continue;
      const pos = getComputedStyle(node).position;
      if (pos !== 'fixed' && pos !== 'sticky') continue;
      const b = node.getBoundingClientRect();
      // Fixed bars repeat on every captured piece, so any horizontal overlap counts.
      const overlaps = b.right > r.left && b.left < r.right && (pos === 'fixed' || (b.bottom > r.top && b.top < r.bottom))
        || (pos === 'sticky' && r.height > window.innerHeight);
      if (overlaps) node.style.setProperty('visibility', 'hidden', 'important');
    }
  }, target);
}

// Refuses the shot when one mask selector would cover more than `limit` of it. A
// selector that also matches something outside the area it was meant for (say, a
// component used twice on the page) is the usual cause, so the message names it.
async function checkMaskShare(page, route, selectors, limit) {
  if (!selectors.length) return;
  const full = route.selector ? false : (route.full_page ?? config.full_page ?? true);
  const shares = await page.evaluate(({ target, selectors, full }) => {
    const sx = window.scrollX, sy = window.scrollY;
    const box = (r) => ({ x: r.left + sx, y: r.top + sy, w: r.width, h: r.height });
    let area;
    if (target) {
      const el = document.querySelector(target);
      if (!el) return null;
      area = box(el.getBoundingClientRect());
    } else if (full) {
      area = { x: 0, y: 0, w: document.documentElement.clientWidth, h: document.documentElement.scrollHeight };
    } else {
      area = { x: sx, y: sy, w: window.innerWidth, h: window.innerHeight };
    }
    const total = area.w * area.h;
    if (!total) return null;
    return selectors.map((sel) => {
      let covered = 0;
      for (const el of document.querySelectorAll(sel)) {
        const b = box(el.getBoundingClientRect());
        const w = Math.min(area.x + area.w, b.x + b.w) - Math.max(area.x, b.x);
        const h = Math.min(area.y + area.h, b.y + b.h) - Math.max(area.y, b.y);
        if (w > 0 && h > 0) covered += w * h;
      }
      return { sel, share: Math.min(1, covered / total) };
    });
  }, { target: route.selector ?? null, selectors, full });
  for (const { sel, share } of shares ?? []) {
    if (share > limit) {
      throw new Error(`Mask "${sel}" would cover ${Math.round(share * 100)}% of this screen, over the ${Math.round(limit * 100)}% limit: narrow it to the element it is for (for example "#section ${sel}", or a route's own "mask")`);
    }
  }
}

function colourShare(file, hex) {
  const png = PNG.sync.read(fs.readFileSync(file));
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
  let hits = 0;
  for (let i = 0; i < png.data.length; i += 4) {
    if (png.data[i] === r && png.data[i + 1] === g && png.data[i + 2] === b) hits += 1;
  }
  return hits / (png.width * png.height);
}

function pick(list, names) {
  return names ? list.filter((x) => names.includes(x.name)) : list;
}

async function openContext(side, theme, vp, browser) {
  const context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: vp.scale ?? 1,
    isMobile: Boolean(vp.mobile),
    hasTouch: Boolean(vp.mobile),
    colorScheme: theme.color_scheme ?? 'light',
    reducedMotion: 'reduce',
    locale: config.locale ?? 'en-US',
    timezoneId: config.timezone ?? 'America/Phoenix',
  });
  for (const pattern of blockUrls) await context.route(pattern, (r) => r.abort());
  if (theme.cookies) {
    await context.addCookies(Object.entries(theme.cookies).map(([name, value]) => ({ name, value, url: sites[side] })));
  }
  // Random content (generated boards, shuffled lists, random ids) gets the same
  // seed on both sides, so it draws the same and needs no mask. Off with
  // "seed_random": false; pick the seed with "random_seed".
  if (config.seed_random !== false) {
    await context.addInitScript((seed) => {
      let a = seed >>> 0;
      Math.random = () => {
        a = (a + 0x6d2b79f5) >>> 0;
        let t = a;
        t = Math.imul(t ^ (t >>> 15), t | 1);
        t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
      };
    }, config.random_seed ?? 1);
  }
  // A fixed clock ("fixed_time": an ISO date) for screens that print dates or
  // "5 minutes ago". Opt-in, since a clock in the past can expire a sign-in.
  if (config.fixed_time) await context.clock.setFixedTime(new Date(config.fixed_time));
  if (theme.local_storage) {
    await context.addInitScript((items) => {
      for (const [k, v] of Object.entries(items)) localStorage.setItem(k, v);
    }, theme.local_storage);
  }
  return { context, page: await context.newPage(), signedIn: false };
}

async function shootOne(side, tabs, route, vp, item, theme, browser) {
  const out = { ...item };
  const login = route.auth ? loginFor(route) : 'anon';
  try {
    if (route.auth) {
      const creds = credentials(login);
      if (!creds.email || !creds.password) return { ...out, status: 'needs-login', login_env: creds.names };
    }
    // One browser context per login, so each screen is taken as the user it names.
    if (!tabs[login]) tabs[login] = await openContext(side, theme, vp, browser);
    const tab = tabs[login];
    if (route.auth && !tab.signedIn) {
      await signIn(tab.page, sites[side], credentials(login));
      tab.signedIn = true;
    }
    const { page } = tab;
    // Pages with live connections never go network-idle, so cap that wait.
    const res = await page.goto(sites[side] + route.path, { waitUntil: 'load', timeout: navTimeout });
    await page.waitForLoadState('networkidle', { timeout: idleTimeout }).catch(() => {});
    out.http = res?.status() ?? 0;
    await page.addStyleTag({ content: freezeCss + hideCss });
    await page.evaluate(() => document.fonts?.ready);
    await runActions(page, route.actions);
    out.final_path = new URL(page.url()).pathname;
    // A signed-in screen that ends on the sign-in page means the login didn't take.
    if (route.auth && auth?.login_path && auth.login_path !== '/' && out.final_path.startsWith(auth.login_path)
        && !route.path.startsWith(auth.login_path)) {
      throw new Error(`Ended on the sign-in page (${out.final_path}) instead of ${route.path}: check the "${loginFor(route)}" login`);
    }
    await page.waitForTimeout(route.wait_ms ?? waitMs);
    await waitForLoaded(page, route.selector, [...loadingSelectors, ...(route.loading_selectors ?? [])]);
    const maskSelectors = [...(config.mask ?? []), ...(route.mask ?? [])];
    const mask = maskSelectors.map((s) => page.locator(s));
    const limit = route.max_mask_share ?? maxMaskShare;
    const file = path.join(outDir, `${item.key}__${side}.png`);
    if (route.selector) {
      await page.locator(route.selector).first().scrollIntoViewIfNeeded();
      await hideStuckBars(page, route.selector);
    }
    await checkMaskShare(page, route, maskSelectors, limit);
    if (route.selector) {
      await page.locator(route.selector).first().screenshot({ path: file, mask, maskColor, animations: 'disabled' });
    } else {
      const full = route.full_page ?? config.full_page ?? true;
      const height = full
        ? Math.min(maxHeight, await page.evaluate(() => document.documentElement.scrollHeight))
        : vp.height;
      await page.screenshot({
        path: file, mask, maskColor, animations: 'disabled', fullPage: full,
        clip: full ? { x: 0, y: 0, width: vp.width, height: Math.max(height, vp.height) } : undefined,
      });
    }
    // Backstop for what the box check can't see (fixed layers, odd stacking): refuse a
    // picture that is mostly mask colour, whatever put it there.
    if (maskSelectors.length) {
      const share = colourShare(file, maskColor);
      if (share > limit) {
        throw new Error(`${Math.round(share * 100)}% of this screen is mask colour, over the ${Math.round(limit * 100)}% limit: narrow the mask (${maskSelectors.join(', ')})`);
      }
    }
    out.file = path.basename(file);
    out.status = out.http >= 400 ? 'http-error' : 'ok';
  } catch (err) {
    out.status = 'error';
    out.error = String(err.message ?? err).split('\n')[0].slice(0, 200);
  }
  return out;
}

// Before and after of each screen are taken back to back, so live data
// (counts, "5 minutes ago") has as little time as possible to drift.
async function shootAll(browser) {
  const results = { before: {}, after: {} };
  for (const theme of themes) {
    for (const vp of viewports) {
      const tabs = { before: {}, after: {} };
      for (const route of routes) {
        if (!pick(themes, route.themes).includes(theme)) continue;
        if (!pick(viewports, route.viewports).includes(vp)) continue;
        const key = `${slug(route.name ?? route.path)}__${vp.name}__${theme.name}`;
        const item = { key, route: route.name ?? route.path, path: route.path, viewport: vp.name, theme: theme.name };
        for (const side of ['before', 'after']) {
          results[side][key] = await shootOne(side, tabs[side], route, vp, item, theme, browser);
        }
      }
      for (const t of [...Object.values(tabs.before), ...Object.values(tabs.after)]) await t.context.close();
    }
  }
  return results;
}

// Before and after go side by side in one picture, so a PR page asks for one
// picture per pair instead of two. A grey bar marks where one ends.
const PAIR_GAP_PX = 16;
const PAIR_GAP_GREY = 160;
function joinPair(beforeFile, afterFile, pairFile) {
  const a = PNG.sync.read(fs.readFileSync(beforeFile));
  const b = PNG.sync.read(fs.readFileSync(afterFile));
  const out = new PNG({ width: a.width + PAIR_GAP_PX + b.width, height: Math.max(a.height, b.height) });
  out.data.fill(255);
  for (let y = 0; y < out.height; y += 1) {
    for (let x = a.width; x < a.width + PAIR_GAP_PX; x += 1) {
      const at = (y * out.width + x) * 4;
      out.data[at] = PAIR_GAP_GREY;
      out.data[at + 1] = PAIR_GAP_GREY;
      out.data[at + 2] = PAIR_GAP_GREY;
    }
  }
  PNG.bitblt(a, out, 0, 0, a.width, a.height, 0, 0);
  PNG.bitblt(b, out, 0, 0, b.width, b.height, a.width + PAIR_GAP_PX, 0);
  fs.writeFileSync(pairFile, PNG.sync.write(out));
}

// picture: optional list of screens to show as pictures, each a route name or
// "route · viewport · theme". Every screen is still taken and compared; the
// others that changed are named in the PR without pictures.
const picture = config.picture ?? null;
const pictured = (item) => !picture || picture.some((p) => p === item.route || p === `${item.route} · ${item.viewport} · ${item.theme}`);

function compare(beforeFile, afterFile, diffFile) {
  const a = PNG.sync.read(fs.readFileSync(beforeFile));
  const b = PNG.sync.read(fs.readFileSync(afterFile));
  const width = Math.max(a.width, b.width);
  const height = Math.max(a.height, b.height);
  const pad = (img) => {
    if (img.width === width && img.height === height) return img;
    const out = new PNG({ width, height });
    out.data.fill(255);
    PNG.bitblt(img, out, 0, 0, img.width, img.height, 0, 0);
    return out;
  };
  const pa = pad(a);
  const pb = pad(b);
  const diff = new PNG({ width, height });
  const changed = pixelmatch(pa.data, pb.data, diff.data, width, height, { threshold: config.threshold ?? 0.1 });
  fs.writeFileSync(diffFile, PNG.sync.write(diff));
  return { changed, sizeChanged: a.width !== b.width || a.height !== b.height };
}

const browser = await chromium.launch();
const { before, after } = await shootAll(browser);
await browser.close();

const items = [];
for (const key of Object.keys(after)) {
  const b = before[key] ?? {};
  const a = after[key];
  const item = { ...a, before: b.file, after: a.file, before_status: b.status, before_http: b.http };
  delete item.file;
  if (a.status === 'needs-login') item.result = 'needs-login';
  else if (a.status !== 'ok') item.result = 'failed';
  else if (b.status === 'http-error' && b.http === 404) item.result = 'new';
  else if (b.status !== 'ok') item.result = 'before-failed';
  else {
    const diffFile = `${key}__diff.png`;
    const { changed, sizeChanged } = compare(path.join(outDir, b.file), path.join(outDir, a.file), path.join(outDir, diffFile));
    item.changed_pixels = changed;
    item.diff = diffFile;
    item.result = changed >= minChanged || sizeChanged ? 'changed' : 'same';
    if (item.result === 'changed') {
      item.pair = `${key}__pair.png`;
      joinPair(path.join(outDir, b.file), path.join(outDir, a.file), path.join(outDir, item.pair));
    }
  }
  if (item.result === 'changed' || item.result === 'new') item.pictured = pictured(item);
  items.push(item);
}

fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify({ sites, items }, null, 2));
const counts = items.reduce((m, i) => ({ ...m, [i.result]: (m[i.result] ?? 0) + 1 }), {});
console.log(JSON.stringify(counts));
