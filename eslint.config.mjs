import signals from "@preact/eslint-plugin-signals";
import oracles from "@tanstack/eslint-plugin-oracles";
import query from "@tanstack/eslint-plugin-query";
import vitest from "@vitest/eslint-plugin";
import { defineConfig, globalIgnores } from "eslint/config";
import obsidianmd from "eslint-plugin-obsidianmd";
import tseslint from "typescript-eslint";
import { domTooltip } from "./scripts/lint/dom-tooltip.mjs";
import { replayableInputs } from "./scripts/lint/replayable-inputs.mjs";

const sourceFiles = ["src/**/*.{ts,tsx}"];
const testFiles = ["tests/**/*.{ts,tsx,mjs}", "scripts/smoke/**/*.{ts,mts}"];
const typedProject = { tsconfigRootDir: import.meta.dirname, projectService: true };
const moduleMock = "Module mocks can leak between tests in a shared worker. Pass a fake dependency to the code under test.";
const modelFiles = "tests/**/*.model.ts";

// Signals exports rules individually. Include new checks automatically when the plugin is updated.
const signalRules = Object.fromEntries(Object.keys(signals.rules).map((name) => [`signals/${name}`, "error"]));

export default defineConfig([
  globalIgnores(["main.js", "node_modules/**", "src/generated/**"]),
  { linterOptions: { noInlineConfig: true } },
  oracles.configs.production,
  { ...oracles.configs.recommended, files: [...oracles.configs.recommended.files, modelFiles] },

  {
    name: "panel/obsidian-plugin",
    files: [...sourceFiles, "manifest.json", "LICENSE"],
    extends: [obsidianmd.configs.recommended],
  },
  {
    name: "panel/source",
    files: sourceFiles,
    extends: [tseslint.configs.strictTypeCheckedOnly, query.configs["flat/recommended"]],
    plugins: { signals, panel: { rules: { "dom-tooltip": domTooltip } } },
    languageOptions: {
      sourceType: "module",
      parserOptions: typedProject,
    },
    rules: {
      ...signalRules,
      // A model and a DOM node can both have a title. GritQL cannot resolve the receiver type.
      "panel/dom-tooltip": "error",
      // A generated RPC union can grow when the CLI changes. A narrowing cast silently skips the new variants.
      "@typescript-eslint/no-unsafe-type-assertion": "error",
      // Obsidian and Panel callbacks can promise completion even when all their work is synchronous.
      "@typescript-eslint/require-await": "off",
      // Keep Obsidian's promise rule active after strictTypeCheckedOnly. Obsidian components have a chainable then().
      "@typescript-eslint/no-misused-promises": "off",
      // The plugin treats product names and MCP as ordinary capitalized words unless registered here.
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
    name: "panel/replay",
    files: [
      "src/domain/**/*.{ts,tsx}",
      "src/features/*/domain/**/*.{ts,tsx}",
      "src/features/chat/application/state/**/*.{ts,tsx}",
      "src/**/*-{facts,projection}.{ts,tsx}",
      modelFiles,
    ],
    // The oracle plugin follows predictions in the registration file. Panel keeps them in sibling model modules.
    languageOptions: { parser: tseslint.parser, parserOptions: typedProject },
    plugins: { replay: { rules: { inputs: replayableInputs } } },
    rules: {
      // Obsidian suggests host APIs for app, fetch and localStorage. These modules must receive their results instead.
      "no-restricted-globals": "off",
      "replay/inputs": "error",
    },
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
    // Test doubles need the TypeScript parser without the production type checks.
    languageOptions: { parser: tseslint.parser },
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
      "vitest/prefer-hooks-in-order": "error",
      "vitest/no-restricted-vi-methods": ["error", { mock: moduleMock, doMock: moduleMock }],
    },
  },
]);
