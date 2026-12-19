import { execFileSync } from "node:child_process";
import { defineConfig } from "vitest/config";
import { coverage } from "../oracles/coverage.mts";

if (process.env["VITEST"] && !process.env["PANEL_CODEX_BINARY"]) {
  process.env["PANEL_CODEX_BINARY"] = execFileSync("bash", ["scripts/smoke/install-cli.sh", "--print"], { encoding: "utf8" }).trim();
}

export default defineConfig({
  test: {
    coverage,
    include: ["scripts/smoke/**/*.smoke.{ts,mts}"],
    testTimeout: 45000,
  },
});
