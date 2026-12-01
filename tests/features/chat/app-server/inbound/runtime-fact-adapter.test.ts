import { describe, expect, it } from "vitest";
import type { ServerNotification } from "../../../../../src/app-server/connection/rpc-messages";
import { turnRuntimeFactFromNotification } from "../../../../../src/features/chat/app-server/inbound/runtime-fact-adapter";
import { appServerAgentMessageFixture, appServerTurnFixture } from "../../../../support/app-server-records";

describe("app-server turn runtime fact adapter", () => {
  it.each([
    ["modelProvider/authRecoveryStarted", "running"],
    ["modelProvider/authRecoveryCompleted", "completed"],
  ] as const)("maps %s to transient auth recovery state", (method, phase) => {
    const notification = {
      method,
      params: { threadId: "thread-active", turnId: "turn-active", provider: " aws ", message: " Refreshing AWS authentication. " },
    } satisfies Extract<ServerNotification, { method: typeof method }>;

    expect(turnRuntimeFactFromNotification(notification, (prefix) => `${prefix}-1`)).toEqual({
      type: "auth-recovery.updated",
      turnId: "turn-active",
      progress: {
        message: "Refreshing AWS authentication.",
        phase,
      },
    });
  });

  it("provides an auth recovery fallback without exposing blank protocol values", () => {
    const notification = {
      method: "modelProvider/authRecoveryCompleted",
      params: { threadId: "thread-active", turnId: "turn-active", provider: "", message: " " },
    } satisfies Extract<ServerNotification, { method: "modelProvider/authRecoveryCompleted" }>;

    expect(turnRuntimeFactFromNotification(notification, () => "unused")).toEqual({
      type: "auth-recovery.updated",
      turnId: "turn-active",
      progress: { message: "Credentials refreshed.", phase: "completed" },
    });
  });

  it("maps hook runs to compact items while omitting unavailable duration", () => {
    const notification = {
      method: "hook/completed",
      params: {
        threadId: "thread-active",
        turnId: "turn-active",
        run: {
          id: "hook-1",
          eventName: "postToolUse",
          handlerType: "command",
          executionMode: "sync",
          scope: "turn",
          sourcePath: "/vault/.codex/hooks.json",
          source: "project",
          displayOrder: 1n,
          status: "completed",
          statusMessage: "Formatted 1 file.",
          startedAt: 1n,
          completedAt: null,
          durationMs: null,
          entries: [{ kind: "feedback", text: "ok" }],
        },
      },
    } satisfies Extract<ServerNotification, { method: "hook/completed" }>;

    const facts = turnRuntimeFactFromNotification(notification, (prefix) => `${prefix}-1`);

    expect(facts).toEqual({
      type: "hookRunObserved",
      item: expect.objectContaining({
        id: "hook-hook-1-1",
        turnId: "turn-active",
        kind: "hook",
        operation: "postToolUse",
        primaryTarget: { kind: "value", value: "Formatted 1 file." },
        executionState: "completed",
        hookRun: {
          eventName: "postToolUse",
          statusMessage: "Formatted 1 file.",
          entries: [{ kind: "feedback", text: "ok" }],
        },
      }),
    });
    const fact = facts;
    if (fact?.type !== "hookRunObserved") throw new Error("Expected a hook runtime fact");
    if (fact.item.kind !== "hook") throw new Error("Expected a hook item");
    expect(fact.item.hookRun).not.toHaveProperty("durationMs");
  });
  it.each(["completed", "failed", "interrupted"] as const)("preserves %s as a distinct turn outcome", (status) => {
    const fact = turnRuntimeFactFromNotification(
      {
        method: "turn/completed",
        params: {
          threadId: "thread",
          turn: appServerTurnFixture({
            id: "turn",
            status,
            itemsView: "notLoaded",
            items: [],
          }),
        },
      },
      () => "unused",
    );
    expect(fact).toMatchObject({ type: "turn.completed", outcome: status, turnItems: [] });
  });

  it("does not treat items accompanying an unacquired completion as a replacement snapshot", () => {
    const fact = turnRuntimeFactFromNotification(
      {
        method: "turn/completed",
        params: {
          threadId: "thread",
          turn: appServerTurnFixture({
            id: "turn",
            status: "completed",
            itemsView: "notLoaded",
            items: [appServerAgentMessageFixture("a", "not acquired")],
          }),
        },
      },
      () => "unused",
    );
    expect(fact).toMatchObject({ type: "turn.completed", turnItems: [], completedTurnTranscriptSummary: null });
  });

  it("keeps a failed turn reason when the completed notification omits history items", () => {
    const fact = turnRuntimeFactFromNotification(
      {
        method: "turn/completed",
        params: {
          threadId: "thread-active",
          turn: appServerTurnFixture({
            id: "turn-active",
            status: "failed",
            error: { message: "The request failed.", codexErrorInfo: "badRequest", additionalDetails: null, misalignment: null },
            startedAt: 1,
            completedAt: 2,
            durationMs: 1,
            itemsView: "notLoaded",
            items: [],
          }),
        },
      } satisfies Extract<ServerNotification, { method: "turn/completed" }>,
      () => "unused",
    );

    expect(fact).toMatchObject({
      type: "turn.completed",
      outcome: "failed",
      turnItems: [{ id: "turn-error:turn-active", kind: "system", text: "The request failed." }],
    });
  });
});
