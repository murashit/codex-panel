import { describe, expect, it } from "vitest";
import { rateLimitSnapshotFromAccountRateLimitsResponse } from "../../../../../src/app-server/protocol/runtime-metrics";
import { contextSummary, rateLimitSummary } from "../../../../../src/features/chat/ui/runtime/status";
import { runtimeSnapshot } from "../../domain/runtime/support";

describe("runtime status presentation", () => {
  it("summarizes context meter state from one runtime snapshot", () => {
    const snapshot = runtimeSnapshot({ activeThreadId: "thread" });
    expect(contextSummary(snapshot)).toMatchObject({
      detail: "0 / 100,000 (0%). No turns in this thread yet.",
      percent: 0,
    });
    expect(
      contextSummary(
        runtimeSnapshot({
          activeThreadId: "thread",
          tokenUsage: {
            last: { inputTokens: 1000, cachedInputTokens: 0, outputTokens: 200, reasoningOutputTokens: 50, totalTokens: 1250 },
            total: { inputTokens: 2000, cachedInputTokens: 0, outputTokens: 500, reasoningOutputTokens: 100, totalTokens: 2600 },
            modelContextWindow: 100_000,
          },
        }),
      ),
    ).toMatchObject({
      detail: "1,000 / 100,000 (1%). Latest usage: 1,000 input, 200 output, 50 reasoning. Total: 2,600 tokens.",
    });
    expect(
      contextSummary(
        runtimeSnapshot({
          activeThreadId: "thread",
          hasThreadTurns: true,
        }),
      ),
    ).toMatchObject({
      percent: null,
    });
  });

  it("summarizes Codex usage limits independently from context usage", () => {
    expect(
      rateLimitSummary(
        runtimeSnapshot({
          rateLimit: {
            limitId: "codex",
            limitName: "Codex",
            primary: { usedPercent: 72.4, windowDurationMins: 300, resetsAt: 1_800_000_000 },
            secondary: null,
            individualLimit: null,
            rateLimitReachedType: null,
          },
        }),
        1_799_991_600_000,
      ),
    ).toMatchObject({
      rows: [{ label: "5h", value: "72%", resetLabel: "reset in 2h 20m", percent: 72, meterDivisions: 5 }],
    });

    expect(
      rateLimitSummary(
        runtimeSnapshot({
          rateLimit: {
            limitId: "codex",
            limitName: null,
            primary: { usedPercent: 95, windowDurationMins: null, resetsAt: null },
            secondary: null,
            individualLimit: null,
            rateLimitReachedType: "rate_limit_reached",
          },
        }),
        0,
      ),
    ).toMatchObject({
      rows: [{ percent: 95, resetLabel: null }],
    });

    expect(
      rateLimitSummary(
        runtimeSnapshot({
          rateLimit: {
            limitId: "codex",
            limitName: "Codex",
            primary: { usedPercent: 15, windowDurationMins: 300, resetsAt: null },
            secondary: { usedPercent: 38, windowDurationMins: 10_080, resetsAt: null },
            individualLimit: null,
            rateLimitReachedType: null,
          },
        }),
        0,
      ),
    ).toMatchObject({
      rows: [
        { label: "5h", value: "15%", meterDivisions: 5 },
        { label: "1w", value: "38%", meterDivisions: 7 },
      ],
    });

    expect(
      rateLimitSummary(
        runtimeSnapshot({
          rateLimit: {
            limitId: "codex",
            limitName: "Codex",
            primary: { usedPercent: 10, windowDurationMins: 300, resetsAt: 1_800_000_000 },
            secondary: null,
            individualLimit: null,
            rateLimitReachedType: null,
          },
        }),
        1_800_000_001_000,
      ),
    ).toMatchObject({
      rows: [{ resetLabel: "reset due" }],
    });
  });

  it.each([
    {
      kind: "legacy credits",
      amounts: { limit: "100", used: "72", remainingPercent: 28 },
      row: { value: "72 / 100", percent: 72, level: "warn" },
    },
    {
      kind: "capped USD spend",
      amounts: { unit: "usd", limit: "100.00", used: "72.1234567", remainingPercent: 28 },
      row: { value: "$72.1234567 / $100.00", percent: 72, level: "warn" },
    },
    {
      kind: "uncapped USD spend",
      amounts: { unit: "usd", limit: "unlimited", used: "72.1234567", remainingPercent: 100 },
      row: { value: "$72.1234567 (unlimited)", percent: null, level: "ok" },
    },
  ] as const)("summarizes $kind from app-server", ({ amounts, row }) => {
    const rateLimit = rateLimitSnapshotFromAccountRateLimitsResponse({
      rateLimits: {
        limitId: "provider",
        limitName: "Provider",
        primary: null,
        secondary: null,
        credits: null,
        individualLimit: { ...amounts, resetsAt: 1_800_000_000 },
        normalModelSlug: null,
        planType: null,
        rateLimitReachedType: null,
        spendControlReached: false,
      },
      rateLimitsByLimitId: null,
    });

    expect(rateLimitSummary({ rateLimit }, 1_799_991_600_000)).toEqual({
      rows: [{ label: "monthly", resetLabel: "reset in 2h 20m", meterDivisions: null, ...row }],
    });
  });
});
