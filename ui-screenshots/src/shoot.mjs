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
    const mask = [...(config.mask ?? []), ...(route.mask ?? [])].map((s) => page.locator(s));
    const file = path.join(outDir, `${item.key}__${side}.png`);
    if (route.selector) {
      await page.locator(route.selector).first().screenshot({ path: file, mask, animations: 'disabled' });
    } else {
      const full = route.full_page ?? config.full_page ?? true;
      const height = full
        ? Math.min(maxHeight, await page.evaluate(() => document.documentElement.scrollHeight))
        : vp.height;
      await page.screenshot({
        path: file, mask, animations: 'disabled', fullPage: full,
        clip: full ? { x: 0, y: 0, width: vp.width, height: Math.max(height, vp.height) } : undefined,
      });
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
  }
  items.push(item);
}

fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify({ sites, items }, null, 2));
const counts = items.reduce((m, i) => ({ ...m, [i.result]: (m[i.result] ?? 0) + 1 }), {});
console.log(JSON.stringify(counts));
