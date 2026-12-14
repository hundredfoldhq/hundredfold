import { defineConfig } from "oxlint"

import baseline from "./lint-baseline.json" with { type: "json" }

const PACKAGE_TREES = [
  "packages/hundredfold/bin/**/*.ts",
  "packages/hundredfold/src/**/*.ts",
  "packages/web/**/*.{ts,tsx}",
  "packages/gateway-events/src/**/*.ts",
  "packages/shell/*.ts",
]
const ROOT_TREES = ["e2e/**/*.{ts,mjs}", "scripts/**/*.mjs", "tools/**/*.mjs", "packages/*/scripts/**/*.mjs"]
export const LINTED = [...PACKAGE_TREES, ...ROOT_TREES]

const WEB_SOURCES = ["packages/web/**/*.{ts,tsx}"]
const HEROUI_BARREL = { name: "@heroui/react", message: "barrel" }
const LUCIDE_PATH = { name: "lucide-react", message: "lucide" }
const LUCIDE_PATTERN = { group: ["lucide-react/*"], message: "lucide/*" }
const ARIA_PATH = { name: "react-aria-components", message: "aria" }
const ARIA_PATTERN = { group: ["react-aria-components/*"], message: "aria/*" }

const TESTS = [
  "packages/*/**/__tests__/**/*.{ts,tsx}",
  "packages/*/**/*.test.{ts,tsx}",
  "e2e/**/*.{test,spec}.{ts,mjs}",
  "scripts/**/*.test.mjs",
  "tools/**/*.test.mjs",
  "packages/*/scripts/**/*.test.mjs",
]

const CAPS = {
  complexity: ["error", { max: 10 }],
  "max-depth": ["error", { max: 3 }],
  "max-lines-per-function": ["error", { max: 50 }],
  "max-params": ["error", { max: 5 }],
  "typescript/no-floating-promises": "error",
  "no-unused-vars": ["error", { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrorsIgnorePattern: "^_" }],
} as const

export const CAPPED_RULES = Object.keys(CAPS)

export const enforcement = [
  { files: LINTED, rules: CAPS },
  {
    files: WEB_SOURCES,
    rules: {
      "no-restricted-imports": [
        "error",
        {
          paths: [HEROUI_BARREL, LUCIDE_PATH, ARIA_PATH],
          patterns: [{ group: ["@heroui/react/*"], message: "ui only" }, LUCIDE_PATTERN, ARIA_PATTERN],
        },
      ],
    },
  },
  {
    files: ["packages/web/src/components/ui/**/*.{ts,tsx}"],
    rules: { "no-restricted-imports": ["error", { paths: [HEROUI_BARREL, LUCIDE_PATH], patterns: [LUCIDE_PATTERN] }] },
  },
  {
    files: TESTS,
    rules: {
      complexity: "off",
      "max-lines-per-function": "off",
      "typescript/no-floating-promises": [
        "error",
        {
          allowForKnownSafeCalls: [
            { from: "package", package: "node:test", name: ["after", "afterEach", "before", "beforeEach", "describe", "it", "test"] },
          ],
        },
      ],
    },
  },
]

const grandfathered = Object.entries((baseline as { files: Record<string, string[]> }).files).map(([file, rules]) => ({
  files: [file],
  rules: Object.fromEntries(rules.map((rule) => [rule, "off"])),
}))

export default defineConfig({
  categories: { correctness: "off" },
  plugins: ["typescript"],
  options: { typeAware: true, respectEslintDisableDirectives: false },
  ignorePatterns: [
    "**/dist/**",
    "**/out/**",
    "**/coverage/**",
    "**/test-results/**",
    "**/.turbo/**",
    "packages/hundredfold/template/**",
    "**/*.{js,cjs}",
  ],
  overrides: [...enforcement, ...(process.env.LINT_BASELINE_MEASURE ? [] : grandfathered)],
})
