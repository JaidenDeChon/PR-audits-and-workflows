---
name: accessibility-audit
description: Accessibility audit of a pull request's UI changes against WCAG 2.2 AA and the repo's own accessibility standard. Checks semantics, names, keyboard and focus, forms, contrast, motion and target size on the changed lines, posts inline comments and returns a summary. Use when a workflow runs /pr-audits:accessibility-audit on a PR, or when asked for an accessibility review of the current branch or PR.
allowed-tools: Read, Grep, Glob, mcp__github_inline_comment__create_inline_comment
---

# Accessibility audit (PR)

**Argument:** the context directory, `.claude-audit` by default.

First read `../../protocol/pr-audit-protocol.md` (relative to this skill's directory) and follow it for input, trust, scope, severity, comment format and output. This file adds the accessibility standard and checklist.

Target: **WCAG 2.2 Level AA**. Visual design is the design-system audit's job; only constrain visuals where AA requires it (contrast, focus visibility, target size, motion).

## 1. Find the standard

In order, use the first that exists:

1. Paths in `standard.txt`.
2. `docs/development/accessibility.md`, `docs/accessibility.md`, `docs/accessibility/*.md`, `ACCESSIBILITY.md`.
3. Accessibility rules in `CLAUDE.md`, `AGENTS.md` or `docs/development/ui-conventions.md`.

If the standard marks rules as enforced by a test, don't repeat what that test already fails on unless the PR changes or disables the test.

## 2. Identify the UI system

From `package.json`: Nuxt UI / Reka UI, shadcn-vue (reka-ui), shadcn-svelte (bits-ui), shadcn/ui (Radix), or plain markup. Their primitives (dialogs, menus, selects, tabs, tooltips, toasts) already handle roles, focus trapping, Escape and arrow keys. Flag only what the app adds or overrides: a missing label, a custom widget built instead of the primitive, a primitive used without its required title or description.

## 3. Checklist

Check each item the change touches, with the WCAG 2.2 success criterion in the comment's Rule line.

**Structure and semantics**
- Clickable non-controls: `@click`/`on:click`/`onClick` on `div`/`span`/`li` without being a button or link (2.1.1, 4.1.2). Use the native element or the UI system's button.
- Links that act as buttons and buttons that navigate.
- Headings: one `h1` per page per the standard; no skipped levels going down (1.3.1). Visual size by class, level by structure.
- Lists and label/value pairs use list and `dl` markup; data tables have header cells and a caption or label.
- Landmarks: one `main`, labelled `nav` when there's more than one.
- Page title set for new routes (2.4.2); `lang` not removed.

**Names and descriptions**
- Icon-only buttons and links have an accessible name (`aria-label` or visually hidden text) (4.1.2).
- Images: meaningful `alt`, or `alt=""` for decoration; SVG icons hidden when decorative (1.1.1).
- Dialogs and sheets have a title (and description where the UI system asks for one).
- `aria-*` used correctly: no `aria-label` on elements that can't take it, no `aria-hidden` on focusable content, ids referenced by `aria-labelledby`/`aria-describedby` exist.

**Forms**
- Every input has a programmatic label (1.3.1, 3.3.2); placeholder isn't the label.
- Errors are tied to the field (`aria-describedby` or the UI system's form-field error) and announced (3.3.1).
- `autocomplete` on personal-data fields such as name, email, phone, address (1.3.5).
- Required fields marked in text, not only colour.
- No re-asking for information already given in the same flow (3.3.7); sign-in doesn't require a cognitive test or block paste and password managers (3.3.8).

**Keyboard and focus**
- Everything operable by keyboard; no positive `tabindex` (2.1.1, 2.4.3).
- Focus visible; no `outline: none`/`outline-none` without a replacement focus style (2.4.7).
- Custom overlays trap focus and return it on close; focus not hidden behind sticky headers or footers (2.4.11).
- Drag-only interactions have a single-pointer alternative (2.5.7).

**Visual**
- Text contrast 4.5:1 (3:1 for large text), and 3:1 for UI component boundaries, focus indicators and meaningful icons (1.4.3, 1.4.11). Compute it when both colours are known from tokens or classes; if a colour comes from data at runtime, list it under "Not checked".
- Colour isn't the only way to convey meaning (1.4.1).
- Target size at least 24 by 24 CSS pixels or enough spacing (2.5.8).
- Content reflows at 320 px wide without two-dimensional scrolling for new layouts (1.4.10) where it can be judged from the code.

**Dynamic content and motion**
- Async results, toasts and inline status messages announced via a live region or the UI system's toast (4.1.3).
- Auto-playing motion longer than 5 seconds has a pause control (2.2.2). New animation respects `prefers-reduced-motion` when the standard asks for it (Should fix; the criterion itself, 2.3.3, is AAA).
- Timeouts warn and allow extension (2.2.1).

**Sensitive data**
- Where the standard forbids it, personal or health data in `aria-label`, `title`, `data-*` or page titles.

## 4. Severity guide

- **Blocker:** a flow some users can't complete: an unlabeled form field or icon button on a core flow, keyboard trap, unreachable control, text below 3:1, removed focus styles with no replacement.
- **Should fix:** contrast between 3:1 and 4.5:1 on body text, missing `autocomplete`, heading order, status not announced, target size.
- **Consider:** semantics that work but could be clearer.

Use the audit name **Accessibility** in comment titles.
