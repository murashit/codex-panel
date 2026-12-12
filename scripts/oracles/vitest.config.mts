import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

// Gap runs instrument one Vitest project. Use the same Obsidian host boundary
// and worker cleanup as the unit and simulated-Obsidian suites.
export default defineConfig({
  resolve: { alias: { obsidian: fileURLToPath(new URL("../../tests/mocks/obsidian.ts", import.meta.url)) } },
  test: {
    include: ["tests/**/*.oracle{,.obsidian}.test.{ts,tsx}"],
    server: { deps: { inline: ["obsidian-daily-notes-interface"] } },
    setupFiles: ["./tests/support/restore-vitest.ts"],
  },
});
