import comments from "@eslint-community/eslint-plugin-eslint-comments/configs";
import vitest from "@vitest/eslint-plugin";
import { defineConfig } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
import tseslint from "typescript-eslint";

export default defineConfig([
  {
    ignores: ["main.js", "node_modules/**", "src/generated/**"],
  },
  {
    files: ["{src,tests}/**/*.{ts,tsx}", "scripts/smoke/**/*.{ts,mts}"],
    extends: [comments.recommended],
    rules: { "@eslint-community/eslint-comments/require-description": "error" },
  },
  {
    files: ["src/**/*.{ts,tsx}", "manifest.json", "LICENSE"],
    extends: [obsidianmd.configs.recommended],
  },
  {
    files: ["src/**/*.{ts,tsx}"],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: {
      ecmaVersion: 2022,
      sourceType: "module",
      parserOptions: {
        tsconfigRootDir: import.meta.dirname,
        projectService: true,
      },
    },
    rules: {
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      // Obsidian's replacement ignores its chaining `then` without weakening Promise checks.
      "@typescript-eslint/no-misused-promises": "off",
      "obsidianmd/ui/sentence-case": [
        "error",
        {
          enforceCamelCaseLower: true,
          acronyms: ["MCP"],
          brands: ["Codex", "Codex Panel", "Obsidian"],
        },
      ],
      // Biome import restrictions do not cover `import("...").T`; keep that type syntax out before source-boundary lint runs.
      "@typescript-eslint/consistent-type-imports": "error",
      "@typescript-eslint/require-await": "off",
    },
  },
  {
    extends: [vitest.configs.recommended],
    files: ["tests/**/*.{ts,tsx}", "scripts/smoke/**/*.{ts,mts}"],
    languageOptions: {
      parser: tseslint.parser,
    },
    rules: {
      "vitest/no-standalone-expect": ["error", { additionalTestBlockFunctions: ["oracleProperty"] }],
      "vitest/expect-expect": [
        "error",
        {
          assertFunctionNames: [
            "expect",
            "assert",
            "expectAllowedOperations",
            "expectNotificationRouteKind",
            "expectRequestRouteKind",
            "expectRequestTimes",
          ],
        },
      ],
      // Vitest supports a second argument for assertion failure context.
      "vitest/valid-expect": ["error", { maxArgs: 2 }],
      "vitest/prefer-hooks-in-order": "error",
      "vitest/no-restricted-vi-methods": ["error", { mock: null, doMock: null }],
    },
  },
  {
    files: ["tests/**/*.{ts,tsx}"],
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
