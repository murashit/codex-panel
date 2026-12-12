import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import signals from "@preact/eslint-plugin-signals";
import oracles from "@tanstack/eslint-plugin-oracles";
import query from "@tanstack/eslint-plugin-query";
import vitest from "@vitest/eslint-plugin";
import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
import tseslint from "typescript-eslint";

const sourceFiles = ["src/**/*.{ts,tsx}"];
const testFiles = ["tests/**/*.{ts,tsx}", "scripts/smoke/**/*.{ts,mts}"];

export default defineConfig([
  { ...oracles.configs.recommended, files: [...oracles.configs.recommended.files, "tests/**/*.model.ts"] },
  oracles.configs.production,
  {
    // The upstream pure-model rule follows functions in the registration file.
    // Panel's independent predictions live in sibling modules.
    files: ["tests/**/*.model.ts"],
    rules: {
      "no-restricted-properties": [
        "error",
        ...[
          ["Date", "now"],
          ["Math", "random"],
          ["performance", "now"],
          ["crypto", "getRandomValues"],
          ["crypto", "randomUUID"],
        ].map(([object, property]) => ({
          object,
          property,
          message: "Predict from the supplied history so a saved seed reproduces the result.",
        })),
      ],
      "no-restricted-globals": [
        "error",
        ...["setTimeout", "setInterval", "setImmediate", "queueMicrotask"].map((name) => ({
          name,
          message: "Model elapsed time as input so the prediction can be replayed.",
        })),
      ],
    },
  },
  {
    name: "panel/generated-and-dependencies",
    ignores: ["main.js", "node_modules/**", "src/generated/**"],
  },
  {
    name: "panel/lint-directives",
    files: [...sourceFiles, ...testFiles],
    extends: [comments.recommended],
    // Explain each local suppression where a reviewer can check its scope and rationale.
    rules: { "@eslint-community/eslint-comments/require-description": "error" },
  },
  {
    name: "panel/obsidian-plugin",
    files: [...sourceFiles, "manifest.json", "LICENSE"],
    extends: [obsidianmd.configs.recommended],
  },
  {
    name: "panel/source-typescript",
    files: sourceFiles,
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      sourceType: "module",
      parserOptions: {
        tsconfigRootDir: import.meta.dirname,
        projectService: true,
      },
    },
    rules: {
      // A generated RPC union can grow when the CLI changes. A narrowing cast silently skips the new variants.
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      // Biome import restrictions do not cover `import("...").T`; keep that type syntax out before source-boundary lint runs.
      "@typescript-eslint/consistent-type-imports": "error",
      // Obsidian and Panel callbacks can promise completion even when all their work is synchronous.
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    name: "panel/obsidian-source",
    files: sourceFiles,
    rules: {
      // Keep Obsidian's promise rule active after strictTypeChecked. Obsidian components have a chainable then().
      "@typescript-eslint/no-misused-promises": "off",
      // Enforce sentence case in UI copy while preserving the spelling of product names and MCP.
      "obsidianmd/ui/sentence-case": [
        "error",
        {
          enforceCamelCaseLower: true,
          acronyms: ["MCP"],
          brands: ["Codex", "Codex Panel", "Obsidian"],
        },
      ],
    },
  },
  {
    name: "panel/query-and-signals",
    files: sourceFiles,
    extends: [query.configs["flat/recommended"]],
    plugins: { signals },
    // Signals exports rules individually. Include new checks automatically when the plugin is updated.
    rules: Object.fromEntries(Object.keys(signals.rules).map((name) => [`signals/${name}`, "error"])),
  },
  {
    name: "panel/rpc-adapters",
    files: ["src/app-server/connection/json-rpc-client.ts", "src/features/chat/app-server/inbound/notification-routing.ts"],
    // TypeScript loses the method-to-payload pairing across pending requests and registry lookups.
    // This rule has no per-expression options. Biome checks the exact conversions in these two files.
    rules: { "@typescript-eslint/no-unsafe-type-assertion": "off" },
  },
  {
    name: "panel/vitest",
    files: testFiles,
    extends: [vitest.configs.recommended],
    languageOptions: {
      // Test doubles need TypeScript syntax; type-aware ESLint checks are scoped to production source.
      parser: tseslint.parser,
    },
    rules: {
      // Oracle drivers run assertions inside oracleProperty callbacks.
      "vitest/no-standalone-expect": ["error", { additionalTestBlockFunctions: ["oracleProperty"] }],
      // Tests can delegate their assertions to helpers for allowed operations and RPC request counts.
      "vitest/expect-expect": [
        "error",
        {
          assertFunctionNames: ["expect", "assert", "expectAllowedOperations", "expectRequestTimes"],
        },
      ],
      // Vitest supports a second argument for assertion failure context.
      "vitest/valid-expect": ["error", { maxArgs: 2 }],
      // Declare setup before teardown so suites read in lifecycle order.
      "vitest/prefer-hooks-in-order": "error",
      // Vitest reuses workers across suites. Module mocks can affect later tests.
      "vitest/no-restricted-vi-methods": ["error", { mock: null, doMock: null }],
    },
  },
  {
    name: "panel/shared-test-hooks",
    files: ["tests/**/*.{ts,tsx}"],
    // Suites own their hooks. Vitest loads restore-vitest as a setup file to register cleanup for each suite.
    ignores: ["tests/**/*.test.{ts,tsx}", "tests/**/*.spec.{ts,tsx}", "tests/support/restore-vitest.ts"],
    rules: {
      "no-restricted-syntax": [
        "error",
        {
          selector: "Program > ExpressionStatement > CallExpression[callee.name=/^(before|after|around)(Each|All)$/]",
          message: "Register shared hooks in an installer called by each suite. Imported helpers are cached.",
        },
      ],
    },
  },
]);
