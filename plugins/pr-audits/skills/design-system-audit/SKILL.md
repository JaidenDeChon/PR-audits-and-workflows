---
name: design-system-audit
description: Design-system audit of a pull request's UI changes. Finds the repo's design standard (or reads the system straight from its theme config), checks the changed lines for hard-coded colours, raw palette classes, off-scale values, dark-mode gaps, duplicated components and variant misuse, checks that visible changes come with before and after screenshots, posts inline comments and returns a summary. Knows Nuxt UI (v2 to v4), shadcn-vue, shadcn-svelte, shadcn/ui and Tailwind 3/4. Use when a workflow runs /pr-audits:design-system-audit on a PR, or when asked for a design-system review of the current branch or PR.
allowed-tools: Read, Grep, Glob, mcp__github_inline_comment__create_inline_comment
---

# Design-system audit (PR)

**Argument:** the context directory, `.claude-audit` by default.

First read `../../protocol/pr-audit-protocol.md` (relative to this skill's directory) and follow it for input, trust, scope, severity, comment format and output. This file adds the design standard and checklist.

The goal is consistency with the system the app already has. Don't invent brand values, and don't judge taste. Accessibility belongs to the accessibility audit; mention contrast only when a token choice is plainly unreadable.

## 1. Find the standard

In order, use the first that exists:

1. Paths in `standard.txt`.
2. `docs/design/*.md`, `docs/design-system*.md`, `DESIGN.md`, `docs/development/ui-conventions.md`.
3. Design or UI rules in `CLAUDE.md` or `AGENTS.md`.
4. None: read the system from code (step 2) and judge against that, plus the best-practice rules below. Say "none found, used the theme config" in the summary.

## 2. Identify the UI system and its tokens

From `package.json`, the lockfile and config. Read only what you need to judge this diff.

| System | Signals | Where tokens live |
|---|---|---|
| **Nuxt UI v3/v4** (Tailwind 4) | `@nuxt/ui`, `U`-prefixed components, `@import "@nuxt/ui"` | `app.config.ts` `ui.colors` (semantic → palette) and `ui.<component>` overrides; main CSS `@theme` and `:root`/`.dark` `--ui-*`; `nuxt.config.ts` `ui.theme` |
| **Nuxt UI v2** (Tailwind 3) | `ui.primary`/`ui.gray` in `app.config.ts` | `app.config.ts`, `tailwind.config` |
| **shadcn-vue / shadcn-svelte / shadcn/ui** | `components.json`; reka-ui, bits-ui or Radix; `cva`/`tv`; `components/ui/*` | main CSS `:root`/`.dark` variables (`--primary`, `--muted-foreground`, `--border`, `--radius`, …), `@theme inline` mapping; variants in each `components/ui` file |
| **Other** (Vuetify, PrimeVue, DaisyUI, Skeleton, plain Tailwind) | its theme config | the theme object or CSS variables the library reads |

Use the system's own vocabulary in comments: for Nuxt UI, semantic colours (`primary`, `neutral`, `error`…), `text-muted`/`text-dimmed`/`text-highlighted`, `bg-elevated`/`bg-muted`, `border-default`, and the `color`/`variant`/`size` props; for shadcn, `bg-primary text-primary-foreground`, `text-muted-foreground`, `border-border`, variants in the component's `cva`/`tv` map, and `cn()`.

## 3. Checklist

Check each item the change touches. IDs match the full design-system audit so findings line up across tools.

| ID | Check | Fix to suggest |
|---|---|---|
| A1 | Hard-coded colours in components or pages: hex, `rgb()`, `oklch()`, `bg-[#…]` | The semantic token or utility that matches |
| A2 | Raw palette classes where a semantic token exists: `text-gray-500`, `bg-green-600`, `border-zinc-200` | `text-muted`, `bg-primary`, `border-default` (or the shadcn equivalent) |
| A3 | Dark-mode gaps: `bg-white`/`text-black` without a dark value, `dark:` patches a semantic token would remove | The semantic token |
| A4 | Off-scale spacing: arbitrary values like `p-[13px]`, steps the app doesn't otherwise use | The nearest step on the app's scale |
| A5 | Off-scale type: `text-[15px]`, a size or weight outside the standard's roles | The role's classes |
| A6 | Radius and shadow drift: a different radius or raw `box-shadow` for a component type that has a standard one | The standard radius/shadow |
| A7 | Z-index magic numbers: `z-[999]`, unrelated layers sharing `z-50` | The named layer |
| A9 | Raw elements bypassing the system: `<button>`, `<input>`, `<select>`, hand-built dialogs and menus in feature code | The system's component |
| A10 | Duplicated components: new markup that copies an existing component or composite | Reuse or extend the existing one (name it and its path) |
| A11 | Override sprawl: the same `:ui`/`class` override repeated on many instances; class piles at shadcn call sites | `app.config.ts` defaults, or a new variant in the component's map |
| A12 | Variant misuse: more than one solid primary action in a view, solid destructive outside a confirm, mixed variants or sizes in one button group, save actions styled differently from the rest of the app | The standard's variant for that role |
| A13 | Edits to `components/ui` primitives away from upstream without a stated reason | Move the change to a variant or a composite |
| A14 | Icons: a second icon library, mixed sizes for the same role, inline SVG where the icon set has the glyph | The app's icon set and size |
| A15 | Motion: ad-hoc durations or easings | The standard's motion tokens |
| A17 | Inline static styles: `style=` / `:style=` for fixed values | Classes or tokens |
| A18 | Fonts loaded differently from the rest of the app, or no fallback stack | The app's font setup |

Also check the standard's own rules (for example, dialog footer alignment or cursor rules in `ui-conventions.md`).

When a new colour, size or spacing value has no match in the system and looks deliberate, don't call it wrong: put it under "Worth a look" as a possible new token.

## 3b. Before and after screenshots

A PR that changes what users can see (templates, components, styles or theme config in the diff, not docs or tests alone) shows before and after screenshots of each visible change in its description, or commits them in the PR and names them there.

- Check `pr.json`'s body. If a visible change has no before and after pair, report one summary-only finding, **Should fix: before and after screenshots missing**, naming the changes that lack them. There is no line to post it on, so never post it inline.
- A change with nothing to see in a still image (timing, motion, a token no screen uses yet) only needs a one-line note in the description saying what changed.
- Don't judge the screenshots' content; the rest of this checklist covers the code.

### When you open the PR yourself

When this skill's workflow is run to produce a PR (a design-system review that ships a standard or fixes), the PR follows the rule above:

1. **Before:** production, or `main` running locally, showing the problem. **After:** the PR's deploy preview (Netlify, Vercel and similar post its address on the PR) or the PR branch running locally.
2. Take each pair in the same state: same page, viewport width, theme, and open menus or dialogs, at the width and theme where the problem shows. Close preview toolbars first.
3. Crop to what changed and zoom small elements two to three times. Keep files small (PNG, 256 colours is usually enough).
4. Commit them under `docs/design/audits/screenshots/<date>/` as `<what>-before.png` and `<what>-after.png`.
5. In the description, add a **Screenshots** section: where each side came from and the date, then a Before / After table per fix. Embed the images by commit SHA, `![alt](https://github.com/<owner>/<repo>/blob/<sha>/<path>?raw=true)`, so they still load after merge. If the tool that writes the description strips images, list the committed files' paths in the table instead and say so in your report, so the author can paste the images in.
6. Name any fix with no screenshot and why (no preview build, behind a sign-in).

## 4. Severity guide

- **Blocker:** visibly broken: text unreadable in light or dark mode, a hard-coded colour that defeats the theme on a primary surface, a core screen where the same role looks different from the rest of the app.
- **Should fix:** A1–A3, A9–A12 drift on secondary surfaces; anything that will multiply if copied.
- **Consider:** isolated off-scale values, icon or motion nits.

Use the audit name **Design system** in comment titles.
