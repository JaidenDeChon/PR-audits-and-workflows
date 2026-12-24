---
name: code-quality-audit
description: Code quality audit of a pull request's changes. Reads the repo's own code standard and lint config if it has them, checks the diff for magic numbers, duplicated logic, silenced warnings, loose types, unused code, unclear naming, oversized functions, missing tests for changed logic and correctness slips, posts inline comments on the changed lines and returns a summary. Use when a workflow runs /pr-audits:code-quality-audit on a PR, or when asked for a code quality review of the current branch or PR.
allowed-tools: Read, Grep, Glob, mcp__github_inline_comment__create_inline_comment
---

# Code quality audit (PR)

**Argument:** the context directory, `.claude-audit` by default.

First read `../../protocol/pr-audit-protocol.md` (relative to this skill's directory) and follow it for input, trust, scope, severity, comment format and output. This file adds the code standard and checklist.

The goal is code that is precise, readable and maintainable. Prefer the plain, obvious version over the clever one. This is a static review of the diff: don't run the code, the tests or the linter.

## 1. Find the standard

In order, use the first that exists, and read all files it names:

1. Paths in `standard.txt`.
2. `docs/code-standards*.md`, `docs/development/code-standards*.md`, `docs/development/conventions*.md`, `CODE_STANDARDS.md`, `CONVENTIONS.md`.
3. Code rules in `CONTRIBUTING.md`, `CLAUDE.md` or `AGENTS.md`.

Then read the tooling config the repo already enforces: `eslint.config.*` or `.eslintrc*`, `biome.json`, `.prettierrc*`, `tsconfig*.json` (is `strict` on?), `.editorconfig`, and the test setup (`vitest.config.*`, `jest.config.*`, `playwright.config.*`, a `test` script in `package.json`). A rule the linter or formatter already enforces in CI isn't worth an inline comment; formatting never is.

With no standard, use the checklist below. The default stack is Vue 3 or Nuxt with TypeScript unless the repo shows otherwise; follow the conventions already used in the files around the change.

## 2. Map the change

From `changed-files.txt`, sort the changes into: application logic (composables, stores, utils, server handlers); components and pages; types and schemas; tests; config and build; generated or vendored files (skip these). Read each changed logic file in full, and look for existing helpers, constants and components the change could have reused (`Grep` for similar names and literals).

## 3. Checklist

Check each item that the change touches.

**No magic numbers or strings**
- A literal number or string with meaning (a limit, timeout, size, threshold, status, role, route, storage key, event name) written inline instead of a named constant, enum, config value or design token. `0`, `1`, `-1`, `100` for percent and obvious array indices are fine. Name where the constant should live: an existing constants file or config if there is one.
- The same literal repeated in two or more places.

**Don't repeat yourself**
- New logic that duplicates an existing helper, composable, util, type or component. Name the existing one and its path.
- Copy-pasted blocks within the PR that differ only in a value or two; suggest one function or a loop over data.
- Types redeclared by hand that could be derived (`typeof`, `ReturnType`, a schema's inferred type, a generated database type).

**Root causes, not silenced warnings**
- New `eslint-disable`, `@ts-ignore`, `@ts-expect-error` without a reason, `// biome-ignore`, `as any`, `as unknown as`, non-null `!` on values that can be null, `v-if` guards or `?.` chains that hide a value that should never be missing. Each is Should fix with the root-cause fix named; it's a Blocker when it hides a real type error that will fail at runtime.
- Empty `catch` blocks, or `catch` that only logs and carries on where the caller needs to know it failed.
- Console noise left in: `console.log`, `debugger`, commented-out code.

**Types**
- `any` (explicit or implicit) in new code, especially at module boundaries: function parameters, return types, API responses, store state.
- Loose types where a union, literal type or schema would catch mistakes (a `string` that is really one of four statuses).
- Data from outside (API, database, storage, URL) used without the schema the repo uses to validate it.

**Unused and dead code**
- Exports, functions, components, variables, imports, props, emits, CSS classes or files the change adds or leaves behind that nothing uses. Removing them is the fix.
- Feature flags, branches or fallbacks that can no longer be reached after this change.

**Readable and maintainable**
- Names that don't say what a thing is or does (`data`, `temp`, `handle`, `flag`, single letters outside short loops), or a name that now lies after the change.
- Functions or components doing several jobs: very long bodies, deep nesting (more than about three levels), many boolean parameters. Suggest the split.
- Clever one-liners, nested ternaries, or chained reduces where a plain loop or early return reads better.
- Comments that restate the code, or a non-obvious decision with no comment saying why.
- Vue specifics: logic that belongs in a composable living in a component; `watch` used where `computed` would do; props mutated; reactive state duplicated instead of derived; `v-for` without a stable `key`.

**Correctness slips you can see from reading**
- Promises not awaited or not handled; `async` callbacks in `forEach`; races between overlapping requests.
- Off-by-one, inverted conditions, `==` where `===` matters, mutation of shared or input data, floating-point money maths.
- Error and loading states missing for new async work.

**Tests**
- New or changed logic (utils, composables, stores, server handlers, bug fixes) with no test added or updated, in a repo that has a test setup. Name the test file and the case to add. Don't ask for tests in a repo with no test setup; mention it once under "Worth a look".
- Tests that assert nothing meaningful, are skipped (`.skip`, `.only` left in), or were loosened to make the PR pass.

## 4. Severity guide

- **Blocker:** a bug you can confirm from the code that will break behaviour for users (an unhandled rejection that crashes a page, an inverted condition on a guard, data mutated in place that other code relies on), or a suppression that hides a type error that will fail at runtime. Keep this rare.
- **Should fix:** magic numbers, duplicated logic, silenced warnings, `any` at a boundary, unused code left behind, missing tests for changed logic, a function that needs splitting.
- **Consider:** naming and readability polish.

Use the audit name **Code quality** in comment titles.

## 5. Staying in your lane

Security holes belong to the security audit, token and component choices to the design-system audit, and semantics and contrast to the accessibility audit. When a hard-coded colour, size or spacing value is the problem, leave it to the design-system audit; flag other magic values here. When your fix and another audit's would touch the same line, say so in one line of the summary.
