import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["scripts/smoke/**/*.smoke.{ts,mts}"],
    testTimeout: 45000,
  },
});
