import { describe, expect, it } from "vitest";

import {
  accountRateLimitsSummaryFromResponse,
  rateLimitSnapshotFromAccountRateLimitsResponse,
} from "../../../src/app-server/protocol/runtime-metrics";

type AccountRateLimitsResponse = Parameters<typeof rateLimitSnapshotFromAccountRateLimitsResponse>[0];
type AppServerRateLimitSnapshot = AccountRateLimitsResponse["rateLimits"];

function accountResponse(rateLimitsByLimitId: AccountRateLimitsResponse["rateLimitsByLimitId"]): AccountRateLimitsResponse {
  return { rateLimits: bucket("single-bucket", 12), rateLimitsByLimitId };
}

describe("app-server runtime metrics", () => {
  it("projects the codex rate limit bucket when multi-bucket limits are available", () => {
    const response = accountResponse({
      other: bucket("other", 34),
      codex: { ...bucket("codex", 56), secondary: { usedPercent: 78, windowDurationMins: 10_080, resetsAt: 123 } },
    });
    expect(rateLimitSnapshotFromAccountRateLimitsResponse(response)).toMatchObject({
      limitId: "codex",
      primary: { usedPercent: 56, windowDurationMins: 300, resetsAt: null },
      secondary: { usedPercent: 78, windowDurationMins: 10_080, resetsAt: 123 },
    });
  });

  it("falls back to the single-bucket rate limit snapshot when no codex bucket is available", () => {
    const response = accountResponse({ other: bucket("other", 34) });
    expect(rateLimitSnapshotFromAccountRateLimitsResponse(response)).toMatchObject({
      limitId: "single-bucket",
      primary: { usedPercent: 12 },
    });
  });

  it.each([
    [{}, "credit"],
    [{ unit: "credit" }, "credit"],
    [{ unit: "usd" }, "usd"],
  ] as const)("projects the individual spend limit from %j as %s", (wireUnit, expectedUnit) => {
    const rateLimits = bucket("codex", 25);
    const amounts = { limit: "100", used: "25", remainingPercent: 75, resetsAt: 123 };
    rateLimits.individualLimit = { ...wireUnit, ...amounts };
    const snapshot = rateLimitSnapshotFromAccountRateLimitsResponse({ rateLimits, rateLimitsByLimitId: null });
    expect(snapshot.individualLimit).toEqual({ ...amounts, unit: expectedUnit });
  });

  it("summarizes account rate limit response availability", () => {
    const response = accountResponse({ codex: bucket("codex", 56), other: bucket("other", 34) });
    expect(accountRateLimitsSummaryFromResponse(response)).toBe("2 limits");
    expect(accountRateLimitsSummaryFromResponse(accountResponse(null))).toBe("available");
  });
});

function bucket(limitId: string, usedPercent: number): AppServerRateLimitSnapshot {
  return {
    limitId,
    limitName: limitId,
    normalModelSlug: null,
    primary: { usedPercent, windowDurationMins: 300, resetsAt: null },
    secondary: null,
    credits: null,
    spendControlReached: null,
    individualLimit: null,
    planType: null,
    rateLimitReachedType: null,
  };
}
