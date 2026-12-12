import { defineConfig } from "oxlint";
import strict from "oxlint-config-presets/@typescript-eslint/strict.json" with { type: "json" };
import strictTypeChecked from "oxlint-config-presets/@typescript-eslint/strict-type-checked.json" with { type: "json" };
import vitest from "oxlint-config-presets/@vitest/recommended.json" with { type: "json" };
import boundaries from "./scripts/lint/oxlint/boundaries.mts";
import integrations from "./scripts/lint/oxlint/plugins.mts";
import preact from "./scripts/lint/oxlint/preact.mts";

const moduleMock = "Module mocks can leak between tests in a shared worker. Pass a fake dependency to the code under test.";

export default defineConfig({
  ignorePatterns: ["src/generated/**"],
  options: { typeAware: true, respectEslintDisableDirectives: false, reportUnusedDisableDirectives: "error" },
  // A plugins list replaces Oxlint's defaults. Keep unicorn, typescript and oxc alongside the project plugins.
  plugins: ["unicorn", "typescript", "oxc", "import", "react", "jsx-a11y", "vitest"],
  categories: { correctness: "error" },
  extends: [integrations, boundaries, preact],
  rules: {
    // Take the rule sets only. The ESLint compatibility overrides turn off native correctness checks.
    ...strict.rules,
    // The TypeScript preset rejects require(). Cover CommonJS exports and cycles across the static boundaries.
    "import/no-commonjs": ["error", { allowRequire: true }],
    "import/no-cycle": "error",
    // Type-aware await-thenable also covers variables and calls. Avoid a second report on literals.
    "unicorn/no-unnecessary-await": "off",
    // The RPC checks match "as" expressions. Angle-bracket assertions would bypass them.
    "typescript/consistent-type-assertions": "error",
  },
  overrides: [
    {
      files: ["src/**"],
      rules: {
        // Vitest matchers return any, and host doubles deliberately implement partial Obsidian objects.
        ...strictTypeChecked.rules,
        // Obsidian lifecycle callbacks can promise completion even when the implementation is synchronous.
        "typescript/require-await": "off",
      },
    },
    {
      files: ["src/**"],
      // Pending requests and registries lose their method/payload pairing. ast-grep checks the exact casts here.
      excludeFiles: ["src/app-server/connection/json-rpc-client.ts", "src/features/chat/app-server/inbound/notification-routing.ts"],
      rules: { "typescript/no-unsafe-type-assertion": "error" },
    },
    {
      files: ["tests/**", "scripts/oracles/**"],
      // Spies and ts.sys.readFile are passed as callbacks. Test IDs and oracle paths use lexical sorting.
      rules: {
        "typescript/unbound-method": "off",
        "typescript/require-array-sort-compare": "off",
      },
    },
    {
      files: ["tests/**", "scripts/smoke/**"],
      rules: {
        ...vitest.rules,
        // Vitest infers mocks from their implementations. Assertions can check rejection without coupling to host error text.
        "vitest/require-mock-type-parameters": "off",
        "vitest/require-to-throw-message": "off",
        "vitest/no-standalone-expect": ["error", { additionalTestBlockFunctions: ["oracleProperty", "it.extend"] }],
        "vitest/expect-expect": ["error", { assertFunctionNames: ["expect", "assert", "expectAllowedOperations", "expectRequestTimes"] }],
        "vitest/valid-expect": ["error", { maxArgs: 2 }],
        "vitest/no-restricted-vi-methods": ["error", { mock: moduleMock, doMock: moduleMock }],
      },
    },
  ],
});
