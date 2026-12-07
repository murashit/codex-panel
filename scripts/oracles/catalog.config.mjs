import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

export default defineConfig({
  resolve: { alias: { obsidian: fileURLToPath(new URL("../../tests/mocks/obsidian.ts", import.meta.url)) } },
  test: {
    pool: "threads",
    fsModuleCache: true,
    environment: "jsdom",
    include: ["scripts/oracles/catalog.collect.mjs"],
    server: { deps: { inline: ["obsidian-daily-notes-interface"] } },
  },
});
