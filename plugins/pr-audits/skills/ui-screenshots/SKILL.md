---
name: ui-screenshots
description: Makes sure a pull request that changes what users can see carries before and after screenshots of every visible change in its description, and a passing pipeline, before it is handed to the author to merge. Sets up the repo's UI screenshots check when it's missing, adds the PR's changed screens to its settings, reads the result, and says when the PR is ready for merge. Use whenever you open or update a PR with UI changes, when an audit's fixes change the UI, or when asked to add, fix or check a PR's screenshots.
---

# UI screenshots on every UI PR

Every PR that changes what users can see shows a before and after pair for **every** visible change, in its description, and has every check passing before it goes to the author. This skill is how that happens, every time.

**The pairs show as images, every time.** The author reads them in the PR description or a PR comment, as pictures. A link to a screenshots folder, a list of file names or a note that the pairs are somewhere else does not count, and neither does a thread in Claude. A PR whose pairs aren't shown as images is not ready.

## Why it's a GitHub check and not something you do by hand

Two things stop a Claude session from doing it directly, and neither is worth fighting:

- **Images you write into GitHub don't show.** A PR description, comment or review written from a Claude session has its HTML escaped and its image embeds turned into plain links. Don't try other markup to get around it.
- **The Claude cloud workspace has no headless browser.** Playwright's browser download is blocked there, so `playwright install` fails. Don't retry it or look for another browser to install.

The **UI screenshots** check (`ui-screenshots/` in this repo) runs on GitHub's own runner instead. It takes the shots, saves them to the repo's `ui-screenshots` branch, writes them into the description between `<!-- ui-screenshots:start -->` and `<!-- ui-screenshots:end -->`, and adds the `ready-for-merge` label plus a comment once every other check has passed. A comment from the check notifies the PR's author on GitHub.

The pictures always show as images, never as links to them or to a folder: every pair that looks different goes into the description, and when the description runs out of room the rest go into PR comments from the check, also as images. Never hand the author a link to screenshots in place of the pictures.

**They come in accordions.** The check puts the pairs in accordions so a long set is readable in chunks. The accordion that's open when the page loads holds at most 20 pictures (10 pairs), every accordion holds at most 20, and the rest stay closed until the reader opens them. GitHub strips `loading="lazy"` from PR text and browsers fetch hidden pictures anyway, so a closed accordion keeps the page short but doesn't stop its pictures loading. The limits are `MAX_IMAGES_OPEN` and `MAX_IMAGES_PER_ACCORDION` in `ui-screenshots/src/publish.mjs`. Each pair is one joined picture (before left, after right), which halves what the page loads. When a PR changes so many screens that even that is too much, list the screens to picture under `picture` in `.github/ui-screenshots.json`: one of each kind of change, plus any screen the author named. The others are still compared and are named in the section without pictures.

## Steps

### 1. Make sure the repo has the check

Look for `.github/workflows/ui-screenshots.yml` and `.github/ui-screenshots.json` on the default branch.

If they're missing, set them up in **their own PR** (not mixed into the UI PR), from `templates/ui-screenshots.yml` and `templates/ui-screenshots.json` in this repo:

- **Has deploy previews** (Netlify, Vercel, a GitHub Pages PR preview): `before_url` is production, `after_url` is the preview address with `{pr}` in it, and `wait_for` is the name of the check or commit status that says the preview deployed (`deploy/netlify` for Netlify, the job name for a GitHub Actions preview). Read a recent PR's checks to get the exact name.
- **No deploy previews:** `mode: build` in the workflow, with the repo's own install, build and start commands. Give the job the same environment and secrets its E2E job uses, so the app has data.
- **Themes:** how the app picks its theme decides the setting: `color_scheme` for apps that follow the system, `local_storage` for a key such as `nuxt-color-mode`, `cookies` for a theme cookie.
- **Random or live content** (generated boards, shuffled lists, clocks, live counts): the check seeds `Math.random` the same on both sides and turns on reduced motion, so most of it draws the same with no setting. Only when that isn't enough, mask the smallest element that changes, scoped to the one screen that has it: a route's own `mask`, with a selector that matches nothing else on the page (`#life .life-grid`, not `.life-grid` when the same component also draws the hero). Never mask a whole demo, board, globe, map or section, since that hides the very thing the pair is for, and never mask by element type (`canvas`, `video`, `img`): the check refuses both, a mask that would cover more than a quarter of a shot (`max_mask_share`) and a bare element-type selector. Turned-off animations and seeded randomness keep canvases steady without a mask.
- **Dates and "5 minutes ago":** set `fixed_time` to an ISO date so both sides print the same clock. It's off by default, because a clock in the past can expire a sign-in.
- **Loading states:** the check waits for `[aria-busy="true"]` and `[data-loading="true"]` to clear and refuses a shot that still shows one. Add the app's own spinner or skeleton selectors to `loading_selectors`.
- **Signed-in or fake data:** both sides sign in as the same test login and read the same data. Stand-in data for screenshots goes in once and is used for before and after alike; never build the two sides from different sessions or seeds.

Tell the author the setup PR has to merge first, and give its link.

### 2. Cover every visible change

Before pushing, list every change in your diff that alters pixels on some screen, theme, width or state (see section 8 of the audit protocol). For each one, check that `.github/ui-screenshots.json` has a route that shows it:

- a new or changed page: a route with its `path` (pages that don't exist on production show as "new page");
- a state: `actions` that open the menu, dialog or tab first (`click`, `hover`, `focus`, `fill`, `press`, `wait_for`, `scroll_to`, `wait`);
- one component: `selector`, to crop to it;
- only some widths or themes: `viewports` or `themes` on the route;
- behind a sign-in: `"auth": true` for the default test login, or `"auth": "<name>"` for another kind of user (an admin, a customer portal), with that name's secrets under `logins`.
- a sign-in that needs more than one click to reach (a phone menu drawer, then the sign-in button): set `auth.open_selector` to a list. Each step is clicked in order, and a step that isn't visible at that width is skipped.

Add the missing routes to the settings file **in the same PR**, so the check takes them on this run. Keep routes that other screens need; the list only grows.

### 3. Push and wait for the check

Push, then wait for the **UI screenshots** check with PR activity events. Don't poll in a loop.

To take them again without a push (a PR opened before the check was added, a flaky page, new secrets), add the `needs-screenshots` label to the PR. The check takes it off when it's done. Never push an empty commit or close and reopen the PR for this.

### 4. Read what it posted

Read the description's screenshots section and hold it against your list from step 2:

- **Every visible change has a pair** (or a "new page" shot): good.
- **A change is missing:** its route is missing or shows the wrong state. Fix the settings and push again.
- **"Couldn't be taken":** fix the route (a selector, a path, a slow page: raise `wait_ms`) and push again.
- **"Needs a test sign-in":** only the author can fix it. See step 6.
- **Nothing to see in a still image** (motion, timing, a token no screen uses yet): say so in one line in the description's own text, outside the markers. That text is yours; the section between the markers belongs to the check and is replaced on every run.

**Never write the section between the markers.** When you edit a PR description, read it, change only the text outside `<!-- ui-screenshots:start -->` and `<!-- ui-screenshots:end -->`, and write it back. An edit from a Claude session can turn the check's images into plain text, or leave the section empty. So after any edit to the description, add the `needs-screenshots` label so the check writes the section again, wait for it, and run the inspect script, which also checks that the PR page shows every picture as an image (NOT RENDERED otherwise).

**Look at every picture before you call anything ready.** The pixel counts say only that two pictures differ, not that either one shows the page: a mask that covered the whole hero passed every check and posted solid pink pairs. Download them with `python3 scripts/inspect-ui-shots.py <owner/repo> <pr>` from this repo (it needs the `gh` CLI and Pillow) and open each file it lists with your file-reading tool. The script flags pictures that are mostly mask colour (MASK), one flat colour (FLAT) or collapsed (TINY), but a clean run is not a reason to skip looking. For each pair, check that:

- both sides show the screen the route names, loaded, in the right theme and width;
- nothing covers the content: no block of mask colour over anything a reviewer needs to see, no sticky header or banner painted over the middle of a section (the check hides bars that overlap a section shot; a bar that still shows means the route needs its own fix);
- the difference you expect from your list is visible, and nothing else differs except what you can explain.

A picture that fails any of these is a broken pair, the same as a missing one: fix the route or the settings and push again. Say in your report that you looked at every pair, and how many there were.

**Pictures are only for screens that changed, and they must load.** The check shows a before and after pair, as images, for every screen whose UI changed, and nothing for screens that look the same: a PR with no visible change has no screenshots. After writing, the check reads GitHub's own rendering of the description and its screenshot comments back and opens every picture it wrote; one that's missing from the page or doesn't load fails the check. Check it yourself the way a reader sees it: `gh api repos/<owner>/<repo>/pulls/<n> -H "Accept: application/vnd.github.html+json" --jq .body_html` must show an `<img>` for each picture.

### 5. Say when it's ready

The PR is ready for the author's last step when:

- it has the `ready-for-merge` label and the check's ready comment, which means the screenshots are complete and every other check passed on the head commit;
- you have opened and looked at every picture in the description, as step 4 says, and every pair shows its screen;
- you have opened the PR page and the pairs show there as images, not as links or file names; and
- nothing in the description asks the author to do, set or decide anything else first.

Then report it to the author with its link: "PR N is ready for your merge: before and after screenshots are in the description and every check passed." Mark the task as ready for their review.

If the label is there but the description still asks them for something (a migration, a secret, a decision), it is not ready for merge. Mark the task as needing their input and name each thing.

A new push takes the label off until the check passes again.

**Stacked PRs.** When a PR targets another PR's branch (say B is built on A), GitHub only moves B to `main` when A's branch is deleted on merge. If A's branch stays, merging B lands it on A's branch and not on `main`. So as soon as A merges, retarget B to the default branch yourself (`gh api -X PATCH repos/<owner>/<repo>/pulls/<B> -f base=main`), let the checks run again, and only then call B ready. Say in B's description that it has to wait for A, and check B's base before you report it ready.

### 6. When only the author can unblock it

Stop on that piece and name it exactly:

- **Test sign-in:** "Add the repository secrets `UI_SHOTS_EMAIL` and `UI_SHOTS_PASSWORD` for a test account" (Settings → Secrets and variables → Actions). In build mode the workflow can point at existing E2E secrets instead.
- **Setup PR or this repo's change not merged yet:** name the PR.
- **The preview doesn't deploy:** name the check that failed.
- **Private repo:** the check uses Actions minutes.

### 7. If the check can't run

When a repo can't take the workflow, the pairs still go into the description as images, written by a GitHub Actions run, never by you:

1. Take the pairs in a one-off GitHub Actions job (it has a browser; the Claude workspace doesn't). Build or serve before and after there, with stand-in data where a screen needs an account, and commit the images to the PR branch or a side branch.
2. In the same job, or a second one, use `GITHUB_TOKEN` with `pull-requests: write` to write the pairs into the PR description between `<!-- ui-screenshots:start -->` and `<!-- ui-screenshots:end -->`, one Before and After table per change, each image an `<img>` whose `src` is `https://github.com/<owner>/<repo>/blob/<commit>/<path>?raw=true`, the same format `ui-screenshots/src/publish.mjs` writes. Pin the commit so the images don't change under the author. Leave the markers in the description first, so the job only fills them in.
3. Open the PR page in your browser and check that the images show. If a picture is a broken image or a plain link, the pair is missing.

Never paste image markup into GitHub from your side, and never hand the author a folder link or file names in place of the pictures. If no Actions run can write them, the PR is not ready: say so and name what's stopping it.

Hand-taken pairs follow the same rules the check enforces, because nothing enforces them for you:

- the same window size, theme, scroll position and state on both sides, and the same crop (the same element, or the same region), so the only differences are the change;
- the whole element in frame, nothing cut off at the edge of the window;
- no loading state: wait until spinners and skeletons are gone on both sides;
- the same data on both sides: the same login, the same stand-in records, the same seed;
- no host overlays: hide deploy-preview bars (Netlify's drawer, Vercel's toolbar) and cookie banners first;
- no sticky header painted over the middle of a section;
- then open every picture and look, as in step 4.
