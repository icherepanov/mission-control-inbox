import js from "@eslint/js";
import tseslint from "typescript-eslint";
import reactHooks from "eslint-plugin-react-hooks";
import next from "@next/eslint-plugin-next";
import globals from "globals";

/* ============================================================
 * Lint, chosen for signal rather than coverage.
 *
 * `tsc --noEmit` cannot see two classes of bug: a promise nobody awaited (a
 * write that silently never happens) and a React effect reading a stale value.
 * Every rule below is one of those, or a real footgun. Style is not linted: the
 * code is consistent and a formatter argument costs more than it saves.
 * ============================================================ */

export default tseslint.config(
  {
    ignores: [
      "**/node_modules/**",
      "**/.next/**",
      "**/dist/**",
      "**/playwright-report/**",
      "**/test-results/**",
      "**/e2e-artifacts/**",
      "packages/db/migrations/**",
      "**/next-env.d.ts",
    ],
  },
  js.configs.recommended,
  ...tseslint.configs.recommendedTypeChecked,
  {
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
      globals: { ...globals.node, ...globals.browser },
    },
    rules: {
      /* ---- the two that pay for the whole setup ---- */
      // an unawaited write is a write that may never happen
      "@typescript-eslint/no-floating-promises": "error",
      "@typescript-eslint/no-misused-promises": [
        "error",
        { checksVoidReturn: { attributes: false } },
      ],

      /* ---- real footguns ---- */
      "@typescript-eslint/await-thenable": "error",
      "@typescript-eslint/no-unnecessary-condition": "off", // too noisy on external payloads
      "@typescript-eslint/no-unused-vars": [
        "error",
        { argsIgnorePattern: "^_", varsIgnorePattern: "^_", caughtErrors: "none" },
      ],
      "no-constant-binary-expression": "error",
      "no-self-compare": "error",
      "require-atomic-updates": "off", // false positives on every `x = await f()`

      /* ---- deliberately relaxed ----
       * This code talks to five external APIs and an LLM: `any` and unsafe
       * member access on a payload that was just parsed defensively is the
       * honest shape, and the boundaries are zod-validated where it matters. */
      "@typescript-eslint/no-explicit-any": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
      "@typescript-eslint/no-unsafe-member-access": "off",
      "@typescript-eslint/no-unsafe-argument": "off",
      "@typescript-eslint/no-unsafe-call": "off",
      "@typescript-eslint/no-unsafe-return": "off",
      "@typescript-eslint/restrict-template-expressions": "off",
      "@typescript-eslint/no-redundant-type-constituents": "off",
      /* An async method implementing an async interface does not need an await
       * (every test fake and every adapter port method is one), and `as unknown
       * as X` on a fixture is how a recorded payload gets typed. */
      "@typescript-eslint/require-await": "off",
      "@typescript-eslint/no-unnecessary-type-assertion": "off",
      "@typescript-eslint/no-base-to-string": "off",
      // requireSession/requireOwner THROW a Response on purpose — the wrapper
      // catches it and returns it, which is the whole pattern
      "@typescript-eslint/only-throw-error": "off",
      "@typescript-eslint/unbound-method": "off",
    },
  },
  {
    // the web app: hooks and Next's own correctness rules
    files: ["apps/web/**/*.{ts,tsx}"],
    plugins: { "react-hooks": reactHooks, "@next/next": next },
    rules: {
      ...reactHooks.configs.recommended.rules,
      /* Keep the two classic correctness rules; drop the React-Compiler family
       * (purity / set-state-in-effect / refs / immutability). Those describe a
       * compiler this app does not use, and they flag patterns it relies on
       * deliberately: syncing state from a prop, reading Date.now() to render a
       * countdown, tracking the live value of a map in a ref so two taps in
       * flight cannot overwrite each other. */
      "react-hooks/purity": "off",
      "react-hooks/set-state-in-effect": "off",
      "react-hooks/refs": "off",
      "react-hooks/immutability": "off",
      "react-hooks/static-components": "off",
      "react-hooks/preserve-manual-memoization": "off",
      "react-hooks/incompatible-library": "off",
      "react-hooks/rules-of-hooks": "error",
      "react-hooks/exhaustive-deps": "warn",
      ...next.configs.recommended.rules,
      // the codebase uses <img> for proxied source images on purpose (next/image
      // cannot carry the auth header these need)
      "@next/next/no-img-element": "off",
      // app router only: this rule looks for a pages/ directory that will never exist
      "@next/next/no-html-link-for-pages": "off",
    },
  },
  {
    // tests: a floating promise in a test fails the test, and fixtures are loose
    files: ["**/test/**/*.ts", "**/e2e/**/*.ts", "**/*.test.ts"],
    rules: {
      "@typescript-eslint/no-non-null-assertion": "off",
      "@typescript-eslint/no-unsafe-assignment": "off",
    },
  },
  {
    // the config files and the root scripts are outside every
    // tsconfig include, so the type-aware rules cannot see them
    files: ["**/*.config.{ts,mts,mjs,js}", "eslint.config.mjs", "scripts/*.mjs"],
    ...tseslint.configs.disableTypeChecked,
  },
);
