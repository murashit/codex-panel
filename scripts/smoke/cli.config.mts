import { defineConfig } from "vitest/config";
import { coverage } from "../oracles/coverage.mts";

export default defineConfig({
  test: {
    coverage,
    include: ["scripts/smoke/**/*.smoke.{ts,mts}"],
    testTimeout: 45000,
  },
});
