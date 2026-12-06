import { beforeEach, vi } from "vitest";

// Register first so suite cleanup can flush fake clocks and dispose resources.
// Test-finished callbacks still run when a suite's afterEach throws.
beforeEach(({ onTestFinished }) => {
  onTestFinished(() => {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
});
