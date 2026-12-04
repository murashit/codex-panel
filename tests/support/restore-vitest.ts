import { afterEach, vi } from "vitest";

// A setup file runs for every suite, even in a reused worker. Suite-specific
// teardown runs first so it can still flush its fake clock and dispose resources.
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
