import { createRequire } from "node:module";
import query from "@tanstack/eslint-plugin-query";
import { defineConfig, type DummyRuleMap } from "oxlint";

// These two plugins publish JavaScript without type declarations.
const require = createRequire(import.meta.url);
const { configs: oracles }: { configs: Record<"production" | "recommended", { rules: DummyRuleMap }> } =
  require("@tanstack/eslint-plugin-oracles").default;
const { rules: signalRules }: { rules: Record<string, unknown> } = require("@preact/eslint-plugin-signals").default;

function allRules(prefix: string, rules: object) {
  return Object.fromEntries(Object.keys(rules).map((name) => [prefix + name, "error"] as const));
}

// Oxlint lacks getInlineConfigNodes. ast-grep rejects suppression comments in both source and tests.
const oracleRules = (preset: keyof typeof oracles) => ({ ...oracles[preset].rules, "oracle/no-oracle-disable": "off" as const });

export default defineConfig({
  jsPlugins: ["@tanstack/eslint-plugin-query", "@preact/eslint-plugin-signals", "@tanstack/eslint-plugin-oracles"],
  rules: {
    // Query skips no-void-query-fn without ESLint parser services. Query options and observers supply result types.
    ...allRules("@tanstack/query/", query.rules),
    ...allRules("@preact/signals/", signalRules),
  },
  overrides: [
    { files: ["src/**"], rules: oracleRules("production") },
    { files: ["tests/**/*oracle*.{ts,tsx}", "tests/**/*.model.ts"], rules: oracleRules("recommended") },
  ],
});
