import { defineConfig } from "vitest/config";
export default defineConfig({
  cacheDir: "/tmp/vite",
  test: {
    include: ["scripts/smoke/desktop/*.test.mjs"],
    silent: "passed-only",
    isolate: false,
    fileParallelism: false,
    testTimeout: 90000,
    hookTimeout: 60000,
  },
});
