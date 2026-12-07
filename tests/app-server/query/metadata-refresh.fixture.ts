import { vi } from "vitest";
import type { RateLimitSnapshot } from "../../../src/domain/runtime/usage";
export function appServerRateLimit(usedPercent: number): RateLimitSnapshot {
  return {
    limitId: "codex",
    limitName: "Codex",
    primary: { usedPercent, windowDurationMins: 300, resetsAt: null },
    secondary: null,
    individualLimit: null,
    rateLimitReachedType: null,
  };
}

export function metadataRequestHandlers(overrides: Record<string, (params: unknown) => Promise<unknown>>) {
  return {
    "config/read": vi.fn().mockResolvedValue({}),
    "configRequirements/read": vi.fn().mockResolvedValue({ requirements: null }),
    "model/list": vi.fn().mockResolvedValue({ data: [] }),
    "skills/list": vi.fn().mockResolvedValue({ data: [{ skills: [] }] }),
    "permissionProfile/list": vi.fn().mockResolvedValue({ data: [], nextCursor: null }),
    "account/rateLimits/read": vi.fn().mockResolvedValue({ rateLimits: appServerRateLimit(0), rateLimitsByLimitId: null }),
    ...overrides,
  };
}
