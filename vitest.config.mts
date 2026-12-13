import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const measure = Boolean(process.env["PANEL_ORACLE_BASE"]) && process.env["PANEL_CHECK_SCOPE"] !== "unit";

export default defineConfig({
  plugins: [
    {
      name: "panel-oracle-checks",
      configureVitest({ vitest }) {
        const reporters = vitest.config.reporters;
        const checker = fileURLToPath(new URL("./scripts/oracles/reporter.mjs", import.meta.url));
        if (reporters.some(Array.isArray) && !reporters.some((reporter) => Array.isArray(reporter) && reporter[0] === checker))
          reporters.push([checker, { measure }]);
      },
    },
  ],
  test: {
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          sequence: { groupOrder: 1 },
          exclude: [...configDefaults.exclude, "upstream/codex/**", "**/*.obsidian.test.{ts,tsx}"],
        },
      },
      {
        extends: true,
        resolve: { alias: { obsidian: fileURLToPath(new URL("./tests/mocks/obsidian.ts", import.meta.url)) } },
        test: {
          name: "obsidian",
          include: ["tests/**/*.obsidian.test.{ts,tsx}"],
          server: { deps: { inline: ["obsidian-daily-notes-interface"] } },
        },
      },
    ],
    pool: "threads",
    ...(process.env["CI"] ? { maxWorkers: 1, sequence: { shuffle: true } } : {}),
    fsModuleCache: true,
    isolate: false,
    setupFiles: ["./tests/support/restore-vitest.ts", ...(measure ? ["./scripts/oracles/calls.mjs"] : [])],
    coverage: {
      enabled: measure,
      provider: measure ? "istanbul" : "v8",
      exclude: ["src/generated/**"],
      include: ["src/**/*.{ts,tsx}"],
      reporter: ["json"],
    },
    environment: "node",
    globals: false,
  },
});
