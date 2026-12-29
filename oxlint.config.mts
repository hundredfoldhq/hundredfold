// The lint floor, for the whole repository. `pnpm lint` runs it once from the
// root; `.mts` so that Node loads it as ESM without the root package.json having
// to say `"type": "module"`.
//
// Type-aware lint reads `@hundredfold/gateway-events`'s emitted declarations:
// without them `act(() => emit(...))` in the web tests widens to a thenable and
// phantom no-floating-promises errors appear. `pnpm lint` builds that one
// package first.
import { defineConfig, type OxlintOverride } from "oxlint"

import baseline from "./lint-baseline.json" with { type: "json" }

// The type-aware rule takes each file's types from the `tsconfig.json` found by
// walking up from it, and these trees are the ones their package tsconfigs
// already cover.
const PACKAGE_TREES = [
  "packages/hundredfold/bin/**/*.ts",
  "packages/hundredfold/src/**/*.ts",
  "packages/web/**/*.{ts,tsx}",
  "packages/gateway-events/src/**/*.ts",
  // The shell package's TypeScript stays at its package root;
  // `shell/src-tauri/` is a Rust crate and carries none.
  "packages/shell/*.ts",
]

// The trees `tsconfig.e2e.json` and `tsconfig.scripts.json` cover. Those names
// are not found by walking up, so each tree holds a `tsconfig.json` that extends
// one of them; a new tree needs its own, or its `node:` promises go unreported.
const ROOT_TREES = [
  "e2e/**/*.{ts,mjs}",
  "scripts/**/*.mjs",
  "tools/**/*.mjs",
  // `.mjs` only: a `.ts` here would have to join `tsconfig.scripts.json`, and
  // that config compiles with `checkJs` and `strict` off. Pulling a file that
  // imports `src/` into it would typecheck half the package a second time under
  // options the package never chose.
  "packages/*/scripts/**/*.mjs",
]

export const LINTED = [...PACKAGE_TREES, ...ROOT_TREES]

// The web app draws its icons from `@/components/ui/icon`, whose modules are
// generated from Phosphor's duotone sources. Lucide has left the dependency
// tree, and `scripts/check-footguns.mjs` rejects it (and Radix and cmdk) in CI.
const WEB_SOURCES = ["packages/web/**/*.{ts,tsx}"]
const HEROUI_BARREL = {
  name: "@heroui/react",
  message: "Import the component by deep path, for example `@heroui/react/switch`: the barrel pulls in every component.",
}
const LUCIDE_PATH = {
  name: "lucide-react",
  message: "Import icons from \"@/components/ui/icon\"; its modules are generated from Phosphor's duotone sources (pnpm --filter @hundredfold/web icons).",
}
const LUCIDE_PATTERN = { group: ["lucide-react/*"], message: "Import icons from \"@/components/ui/icon\"." }
const ALERT_MESSAGE = "Raise it with `raiseNotice` from \"@/lib/notices\": a native alert stops the page and looks like nothing else in the app."
const ARIA_MESSAGE =
  "Only `src/components/ui` imports React Aria's components: dialogs, popovers, menus and tabs each have one primitive there. Use it, or extend it there."
const ARIA_PATH = { name: "react-aria-components", message: ARIA_MESSAGE }
const ARIA_PATTERN = { group: ["react-aria-components/*"], message: ARIA_MESSAGE }

// Every tree in `LINTED` names its tests, because a test left out of this list
// is a test judged by the size caps the ones beside it are excused from. Each
// entry stays inside a `LINTED` tree on purpose: a file that matches here but
// not there would be linted by this block's rules alone.
const TESTS = [
  "packages/*/**/__tests__/**/*.{ts,tsx}",
  "packages/*/**/*.test.{ts,tsx}",
  // The root trees name a suite by suffix alone — a `.test.mjs` beside the
  // module it covers, or a playwright `.spec.ts`.
  "e2e/**/*.{test,spec}.{ts,mjs}",
  "scripts/**/*.test.mjs",
  "tools/**/*.test.mjs",
  "packages/*/scripts/**/*.test.mjs",
]

/**
 * The floor. Every one of these is an error, never a warning, because a warning
 * is a number that grows.
 *
 * When one fires, the fix is to change the code, not the config. Split the
 * function at its seams into named helpers; give the branchy part its own
 * function with an early return per case; hoist a nested loop or condition into
 * a helper so the body reads flat; group related parameters into one options
 * object; await the promise, or hand it to `void` if the result is genuinely
 * not wanted. `lint-baseline.json` grandfathers code that predates this config
 * and is the only place a violation may be recorded: directive comments are
 * rejected by `scripts/lint-baseline.mjs --check`, so no file can excuse itself.
 */
const CAPS: NonNullable<OxlintOverride["rules"]> = {
  complexity: ["error", { max: 10 }],
  "max-depth": ["error", { max: 3 }],
  "max-lines-per-function": ["error", { max: 50 }],
  "max-params": ["error", { max: 5 }],
  "typescript/no-floating-promises": "error",
  // The `_name` prefix is this codebase's existing marker for a binding a
  // signature forces to exist and the body has no use for. Honouring it keeps
  // the rule pointed at real dead code.
  "no-unused-vars": [
    "error",
    {
      argsIgnorePattern: "^_",
      varsIgnorePattern: "^_",
      caughtErrorsIgnorePattern: "^_",
      // typescript-eslint reports a value only ever used as a type
      // (`const x = 1; type T = typeof x`); oxlint does only with this on.
      reportVarsOnlyUsedAsTypes: true,
    },
  ],
}

export const CAPPED_RULES = Object.keys(CAPS)

// `describe` and `it` bodies are functions, so the two size/shape caps would
// make every long test file a violator for no signal — nobody splits a test
// because its `describe` block is long. The other four stay on: an un-awaited
// assertion is a real bug and a classic source of flakes.
const CAPS_OFF_IN_TESTS = ["complexity", "max-lines-per-function"]

/**
 * The rules themselves, without the grandfather overrides.
 * `oxlint.measure.config.mts` applies exactly this, so that
 * `scripts/lint-baseline.mjs` measures the tree as it would be judged with an
 * empty baseline.
 */
export const enforcement: OxlintOverride[] = [
  { files: LINTED, rules: CAPS },
  {
    // HeroUI reaches the app through `src/components/ui` only, so a control can
    // be swapped without touching its call sites, and always by deep path
    // (`@heroui/react/switch`): the barrel entry would put every component
    // into whichever chunk imports it. React Aria's components are held to the
    // same layer, so each overlay and tab role keeps one primitive.
    files: WEB_SOURCES,
    rules: {
      // Not `no-alert`: it also refuses `confirm`, which asks a question rather than tells something.
      "no-restricted-globals": ["error", { name: "alert", message: ALERT_MESSAGE }],
      "no-restricted-properties": [
        "error",
        { object: "window", property: "alert", message: ALERT_MESSAGE },
        { object: "globalThis", property: "alert", message: ALERT_MESSAGE },
      ],
      "no-restricted-imports": [
        "error",
        {
          paths: [HEROUI_BARREL, LUCIDE_PATH, ARIA_PATH],
          patterns: [
            {
              group: ["@heroui/react/*"],
              message: "Only `src/components/ui` imports HeroUI. Wrap the control there and import that wrapper.",
            },
            LUCIDE_PATTERN,
            ARIA_PATTERN,
          ],
        },
      ],
    },
  },
  {
    // `no-restricted-imports` replaces rather than merges, so the ui layer, which
    // may import HeroUI by deep path and React Aria's components, restates the
    // barrel and icon-library bans and leaves those two out.
    files: ["packages/web/src/components/ui/**/*.{ts,tsx}"],
    rules: {
      "no-restricted-imports": ["error", { paths: [HEROUI_BARREL, LUCIDE_PATH], patterns: [LUCIDE_PATTERN] }],
    },
  },
  {
    files: TESTS,
    rules: {
      ...Object.fromEntries(CAPS_OFF_IN_TESTS.map((rule) => [rule, "off" as const])),
      // A bare `test()` from `node:test` returns a promise the runner itself
      // owns and awaits; nobody writes `await test(...)`. Reporting it is an
      // idiom mismatch, not the un-awaited assertion the rule exists to catch,
      // so the exemption is scoped to calls that resolve to `node:test` — a
      // vitest `it()` is a different declaration and stays covered.
      "typescript/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            {
              from: "package",
              package: "node:test",
              name: ["after", "afterEach", "before", "beforeEach", "describe", "it", "test"],
            },
          ],
        },
      ],
    },
  },
]

// One override per grandfathered file+rule, so a file excused for `complexity`
// still fails on `max-params`.
const grandfathered = Object.entries((baseline as { files: Record<string, string[]> }).files).map(([file, rules]) => ({
  files: [file],
  rules: Object.fromEntries(rules.map((rule) => [rule, "off" as const])),
}))

export default defineConfig({
  // Only the rules named here are on: no category, and no plugin but the one the
  // type-aware rule comes from.
  categories: { correctness: "off" },
  plugins: ["typescript"],
  options: {
    typeAware: true,
    // Makes `eslint-disable` comments inert. `oxlint-disable` comments are
    // always honoured, and no rule can police them (a bare directive silences
    // the police rule too), so the floor check rejects both spellings.
    respectEslintDisableDirectives: false,
  },
  // `.mjs` is absent: it is the extension the root trees are written in, and an
  // ignore outranks every `files` entry, so listing it here would mask `LINTED`
  // rather than complement it. A stray `.mjs` outside those trees matches no
  // `files` glob and gets no rules.
  ignorePatterns: [
    // `pnpm lint` runs with `--no-ignore=vcs,cli`, so ignore files cannot drop a
    // file from the lint; this list and nothing else decides what is skipped.
    "**/node_modules/**",
    "**/dist/**",
    "**/out/**",
    "**/coverage/**",
    "**/test-results/**",
    "**/.turbo/**",
    "packages/hundredfold/template/**",
    "**/*.{js,cjs}",
  ],
  overrides: [...enforcement, ...grandfathered],
})
