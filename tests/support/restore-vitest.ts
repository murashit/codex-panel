import { beforeEach, vi } from "vitest";

beforeEach(({ onTestFinished }) => {
  onTestFinished(function restoreAfterSuiteCleanup() {
    vi.restoreAllMocks();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });
});
