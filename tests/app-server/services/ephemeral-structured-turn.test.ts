// @vitest-environment jsdom

import * as fc from "fast-check";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  AppServerClientHandlers,
  AppServerServerRequestResponder,
  ClientResponseByMethod,
} from "../../../src/app-server/connection/client";
import type { TurnItem, TurnRecord } from "../../../src/app-server/protocol/turn";
import { type EphemeralStructuredTurnClient, runEphemeralStructuredTurn } from "../../../src/app-server/services/ephemeral-structured-turn";
import type { RequestId } from "../../../src/generated/app-server/RequestId";
import type { ServerNotification } from "../../../src/generated/app-server/ServerNotification";
import type { ServerRequest } from "../../../src/generated/app-server/ServerRequest";
import { appServerAgentMessageFixture as agentMessage, appServerCompletedTurnFixture as turn } from "../../support/app-server-records";
import { deferred, eventOrders } from "../../support/async";
import { modelMetadataFixture } from "../../support/model-metadata";

type TurnStartResponse = ClientResponseByMethod["turn/start"];

describe("runEphemeralStructuredTurn", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it.each(eventOrders("reply", "completion", "abort"))("settles once and stops progress for $order", async ({ order }) => {
    const controller = new AbortController();
    const reply = deferred<TurnStartResponse>();
    const progress = vi.fn();
    const answer = agentMessage("answer", '{"ok":true}');
    const fake = structuredTurnServer();
    fake.rpc["turn/start"].mockImplementation(() => reply.promise);
    const running = fake.run({ signal: controller.signal, onProgress: progress });
    const outcome = Promise.allSettled([running]);
    await fake.structuredTurnStarted;
    for (const event of order) {
      switch (event) {
        case "reply":
          reply.resolve({ turn: turn([], { id: "turn", status: "inProgress" }) });
          break;
        case "completion":
          fake.emit(completedItemNotification("thread", "turn", answer));
          fake.emit(turnCompletedNotification("thread", turn([], { id: "turn", status: "completed" })));
          break;
        case "abort":
          controller.abort();
          fake.emit(agentDeltaNotification("thread", "turn", "late"));
          break;
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
    }
    expect(await outcome).toMatchObject([
      order.at(-1) === "abort"
        ? { status: "fulfilled", value: answer.text }
        : { status: "rejected", reason: new Error("Ephemeral structured turn cancelled.") },
    ]);
    expect(progress).not.toHaveBeenCalled();
    expect(fake.disconnect).toHaveBeenCalledOnce();
  });

  it.each(["completed reply", "rejected reply"] as const)(
    "keeps the start RPC authoritative after an early completion (%s)",
    async (reply) => {
      vi.useFakeTimers();
      const progress = vi.fn();
      const error = new Error("start RPC failed");
      const fake = structuredTurnServer();
      fake.rpc["turn/start"].mockImplementation(async () => {
        fake.emit(turnCompletedNotification("thread", turn([agentMessage("early", "early result")])));
        fake.emit(agentDeltaNotification("thread", "turn", "late progress"));
        fake.emitExit();
        if (reply === "rejected reply") throw error;
        return { turn: turn([agentMessage("reply", "reply result")]) };
      });
      const running = fake.run({ onProgress: progress });
      await expect(Promise.allSettled([running])).resolves.toMatchObject([
        reply === "rejected reply" ? { status: "rejected", reason: error } : { status: "fulfilled", value: "reply result" },
      ]);
      expect(progress).not.toHaveBeenCalled();
      expect(fake.disconnect).toHaveBeenCalledOnce();
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("does not create a thread when a config read returns after cancellation", async () => {
    const entered = deferred<void>();
    const config = deferred<{ config: Record<string, unknown> }>();
    const abort = new AbortController();
    const fake = structuredTurnServer();
    fake.rpc["config/read"].mockImplementation(() => {
      entered.resolve();
      return config.promise;
    });
    const running = fake.run({ signal: abort.signal });
    await entered.promise;
    abort.abort();
    await expect(running).rejects.toThrow("Ephemeral structured turn cancelled.");
    config.resolve({ config: {} });
    await new Promise<void>((resolve) => setImmediate(resolve));
    expect(fake.rpc["thread/start"]).not.toHaveBeenCalled();
    expect(fake.disconnect).toHaveBeenCalledOnce();
  });

  it("enforces the deadline when completion precedes a stalled start reply", async () => {
    vi.useFakeTimers();
    const fake = structuredTurnServer();
    fake.rpc["turn/start"].mockImplementation(() => {
      fake.emit(turnCompletedNotification("thread", turn([], { id: "turn", status: "completed" })));
      return deferred<TurnStartResponse>().promise;
    });
    const running = fake.run({ timeoutMs: 125 });
    await fake.structuredTurnStarted;
    vi.advanceTimersByTime(125);
    await expect(running).rejects.toThrow("Structured test timed out.");
    expect(fake.disconnect).toHaveBeenCalledOnce();
  });

  it("keeps the turn alive when a progress callback throws at the notification boundary", async () => {
    const onProgress = vi.fn(() => {
      throw new Error("preview failed");
    });
    const fake = structuredTurnServer();
    const running = fake.run({ onProgress });
    await fake.structuredTurnStarted;
    fake.emit(reasoningNotification("thread", "turn"));
    expect(onProgress).toHaveBeenCalledOnce();
    const completed = turn([agentMessage("answer", "result"), { type: "plan", id: "plan", text: "ignored" }]);
    fake.emit(turnCompletedNotification("thread", completed));
    await expect(running).resolves.toBe("result");
  });

  it("collects only matching progress and completion after turn/start resolves", async () => {
    const progress: unknown[] = [];
    const fake = structuredTurnServer();
    const running = fake.run({
      onProgress: (event) => {
        progress.push(event);
      },
    });

    await fake.structuredTurnStarted;
    // Deliver notifications in the next event-loop turn, after the start response's promise chain settles.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    fake.emit(agentDeltaNotification("other-thread", "turn", "ignored"));
    fake.emit(agentDeltaNotification("thread", "other-turn", "ignored"));
    fake.emit(reasoningNotification("thread", "other-turn"));
    fake.emit(completedItemNotification("thread", "other-turn", agentMessage("wrong", "ignored")));
    fake.emit(turnCompletedNotification("thread", turn([], { id: "other-turn", status: "completed" })));
    fake.emit(reasoningNotification("thread", "turn"));
    fake.emit(agentDeltaNotification("thread", "turn", "draft"));
    fake.emit(completedItemNotification("thread", "turn", agentMessage("answer", '{"ok":true}')));
    fake.emit(turnCompletedNotification("thread", turn([], { id: "turn", status: "completed" })));

    await expect(running).resolves.toBe('{"ok":true}');
    expect(progress).toEqual([{ type: "reasoning-activity" }, { type: "agent-message-delta", delta: "draft" }]);
  });

  it("returns the same final answer for streamed items and the equivalent completion snapshot", async () => {
    const item = fc.oneof(
      fc.string().map((text) => agentMessage("message", text)),
      fc.constant(agentMessage("blank", "  ")),
      fc.constant({ type: "plan", id: "plan", text: "plan" } as const),
    );
    await fc.assert(
      fc.asyncProperty(fc.array(item, { maxLength: 12 }), fc.boolean(), async (entries, completionFirst) => {
        const items = entries.map((entry, index) => ({ ...entry, id: String(index) }));
        const expected =
          items.flatMap((entry) => (entry.type === "agentMessage" && entry.text.trim() ? [entry.text.trim()] : [])).at(-1) ?? null;
        for (const streamed of [true, false]) {
          const fake = structuredTurnServer();
          const reply = deferred<TurnStartResponse>();
          fake.rpc["turn/start"].mockReturnValue(reply.promise);
          const running = fake.run();
          await fake.structuredTurnStarted;
          const acknowledge = () => reply.resolve({ turn: turn([], { status: "inProgress" }) });
          if (!completionFirst) {
            acknowledge();
            await new Promise<void>((resolve) => setImmediate(resolve));
          }
          if (streamed) {
            for (const entry of items) fake.emit(completedItemNotification("thread", "turn", entry));
          }
          fake.emit(completedItemNotification("unrelated", "turn", agentMessage("foreign", "foreign answer")));
          fake.emit(turnCompletedNotification("thread", turn(streamed ? [] : items)));
          if (completionFirst) acknowledge();
          await expect(running).resolves.toBe(expected);
        }
      }),
    );
  });

  it("preserves a pending start RPC's transport diagnostic on exit", async () => {
    const fake = structuredTurnServer();
    const reply = deferred<TurnStartResponse>();
    fake.rpc["turn/start"].mockReturnValue(reply.promise);
    const running = fake.run();
    await fake.structuredTurnStarted;
    const diagnostic = new Error("Codex app-server exited: 137");
    reply.reject(diagnostic);
    fake.emitExit();
    await expect(running).rejects.toBe(diagnostic);
  });

  it("uses a non-empty completion snapshot even when it contains no answer", async () => {
    const fake = structuredTurnServer();
    const running = fake.run();
    await fake.structuredTurnStarted;
    fake.emit(completedItemNotification("thread", "turn", agentMessage("streamed", "earlier answer")));
    fake.emit(turnCompletedNotification("thread", turn([{ type: "plan", id: "plan", text: "plan" }])));
    await expect(running).resolves.toBeNull();
  });

  it.each(["start reply", "completion notification"] as const)("rejects unsuccessful turns from the %s", async (source) => {
    for (const status of ["failed", "interrupted"] as const) {
      const fake = structuredTurnServer();
      const error =
        status === "failed" ? { message: "Model unavailable", codexErrorInfo: null, additionalDetails: null, misalignment: null } : null;
      const terminal = turn([agentMessage("partial", '{"replacementText":"partial"}')], { status, error });
      if (source === "start reply") fake.rpc["turn/start"].mockResolvedValue({ turn: terminal });
      const running = fake.run({ timeoutMs: 100 });
      if (source === "completion notification") {
        await fake.structuredTurnStarted;
        fake.emit(turnCompletedNotification("thread", terminal));
      }
      await expect(running).rejects.toThrow(error?.message ?? "Codex turn interrupted.");
    }
  });

  it("rejects a process exit while waiting for completion and releases the client and timer", async () => {
    vi.useFakeTimers();
    const fake = structuredTurnServer();
    const running = fake.run();
    await fake.structuredTurnStarted;
    await vi.advanceTimersByTimeAsync(0);

    fake.emitExit();

    await expect(running).rejects.toThrow(new Error("Structured test app-server exited."));
    expect(fake.disconnect).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("cleans up abort listeners after an operation settles", async () => {
    const controller = new AbortController();
    const add = vi.spyOn(controller.signal, "addEventListener");
    const remove = vi.spyOn(controller.signal, "removeEventListener");
    const fake = structuredTurnServer();
    fake.rpc["turn/start"].mockResolvedValue({ turn: turn([agentMessage("answer", '{"ok":true}')]) });

    await fake.run({ signal: controller.signal });

    expect(add).toHaveBeenCalled();
    for (const [event, listener] of add.mock.calls) {
      expect(remove).toHaveBeenCalledWith(event, listener);
    }
  });

  it("returns the completed answer and disconnects without requesting deletion of an unpersisted thread", async () => {
    const fake = structuredTurnServer();
    fake.rpc["turn/start"].mockResolvedValue({ turn: turn([agentMessage("answer", '{"ok":true}')]) });

    await expect(fake.run()).resolves.toBe('{"ok":true}');

    expect(fake.request.mock.calls.map(([method]) => method)).not.toContain("thread/delete");
    expect(fake.disconnect).toHaveBeenCalledOnce();
  });

  it("rejects server requests with the configured message", async () => {
    const fake = structuredTurnServer();
    const reject = vi.fn();
    fake.connect.mockImplementation(async () => fake.serverRequest(serverRequest(123), reject));
    fake.rpc["turn/start"].mockResolvedValue({ turn: turn([agentMessage("answer", '{"ok":true}')]) });

    await fake.run();

    expect(reject).toHaveBeenCalledWith(-32601, "Structured test does not handle server requests.");
  });

  it("resolves runtime on the same client before starting the ephemeral thread", async () => {
    const fake = structuredTurnServer();
    fake.rpc["turn/start"].mockResolvedValue({ turn: turn([agentMessage("answer", '{"ok":true}')]) });

    await fake.run({
      runtimeSettings: { model: "gpt-5.1", effort: "low" },
    });

    expect(fake.request.mock.calls.map(([method]) => method)).toEqual(["model/list", "config/read", "thread/start", "turn/start"]);
    expect(fake.request).toHaveBeenCalledWith("model/list", { includeHidden: false, cursor: null, limit: 100 });
    expect(fake.request).toHaveBeenCalledWith("turn/start", {
      threadId: "thread",
      cwd: "/vault",
      input: [{ type: "text", text: "Run.", text_elements: [] }],
      outputSchema: { type: "object" },
      model: "gpt-5.1",
      effort: "low",
    });
  });

  it("requests an ephemeral thread with configured tools and capabilities disabled", async () => {
    const fake = structuredTurnServer();
    fake.rpc["config/read"].mockResolvedValue({
      config: {
        mcp_servers: {
          docs: { url: "https://example.com/mcp" },
          required: { command: "required-mcp", required: true },
        },
      },
    });
    fake.rpc["turn/start"].mockResolvedValue({ turn: turn([agentMessage("answer", '{"ok":true}')]) });

    await fake.run();

    expect(fake.request).toHaveBeenCalledWith("config/read", { cwd: "/vault", includeLayers: false });
    expect(fake.request).toHaveBeenCalledWith(
      "thread/start",
      expect.objectContaining({
        cwd: "/vault",
        serviceName: "structured-test",
        developerInstructions: "Return JSON.",
        ephemeral: true,
        sandbox: "read-only",
        approvalPolicy: "never",
        environments: [],
        runtimeWorkspaceRoots: [],
        dynamicTools: [],
        selectedCapabilityRoots: [],
        config: expect.objectContaining({
          "features.apps": false,
          "features.memories": false,
          "features.multi_agent": false,
          "features.plugins": false,
          "features.shell_tool": false,
          "orchestrator.skills.enabled": false,
          "skills.include_instructions": false,
          web_search: "disabled",
          mcp_servers: {
            docs: { enabled: false },
            required: { enabled: false },
          },
        }),
      }),
    );
  });

  it("does not start an ephemeral thread when its effective configuration cannot be isolated", async () => {
    const fake = structuredTurnServer();
    fake.rpc["config/read"].mockImplementation(async () => {
      throw new Error("config unavailable");
    });

    await expect(fake.run()).rejects.toThrow("config unavailable");

    expect(fake.rpc["thread/start"]).not.toHaveBeenCalled();
    expect(fake.disconnect).toHaveBeenCalledOnce();
  });

  it("rejects a known unsupported reasoning effort before creating the ephemeral thread", async () => {
    const fake = structuredTurnServer();
    fake.rpc["model/list"].mockImplementation(async () => ({
      data: [
        modelMetadataFixture("gpt-5.4-mini", {
          supportedReasoningEfforts: ["low", "medium"].map((reasoningEffort) => ({ reasoningEffort, description: "" })),
        }),
      ],
      nextCursor: null,
    }));

    await expect(fake.run({ runtimeSettings: { model: "gpt-5.4-mini", effort: "ultra" } })).rejects.toThrow(
      "Reasoning effort ultra is unavailable for gpt-5.4-mini. Supported: low, medium.",
    );

    expect(fake.rpc["thread/start"]).not.toHaveBeenCalled();
  });

  it("defers explicit runtime intent to app-server when model metadata is unavailable", async () => {
    const fake = structuredTurnServer();
    fake.rpc["model/list"].mockImplementation(async () => {
      throw new Error("model catalog unavailable");
    });
    fake.rpc["turn/start"].mockResolvedValue({ turn: turn([agentMessage("answer", '{"ok":true}')]) });

    await fake.run({ runtimeSettings: { model: "custom-model", effort: "custom-effort" } });

    expect(fake.request).toHaveBeenCalledWith(
      "turn/start",
      expect.objectContaining({
        model: "custom-model",
        effort: "custom-effort",
      }),
    );
  });

  it.each(["connect", "model/list", "config/read", "thread/start", "turn/start", "completion"] as const)(
    "times out during %s and disconnects the client",
    async (stage) => {
      vi.useFakeTimers();
      const reached = deferred<void>();
      const fake = structuredTurnServer();
      if (stage === "completion") {
        fake.rpc["turn/start"].mockImplementation(async () => {
          reached.resolve();
          return { turn: turn([], { status: "inProgress" }) };
        });
      } else {
        const operation = stage === "connect" ? fake.connect : fake.rpc[stage];
        operation.mockImplementation(() => {
          reached.resolve();
          return new Promise<never>(() => {});
        });
      }
      const running = fake.run({ runtimeSettings: { model: "gpt-5.1", effort: "low" } });
      const completion = Promise.allSettled([running]);
      await reached.promise;

      await vi.advanceTimersByTimeAsync(9_999);
      expect(fake.disconnect).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(fake.disconnect).toHaveBeenCalledOnce();
      expect(await completion).toEqual([{ status: "rejected", reason: new Error("Structured test timed out.") }]);
    },
  );
});

function runOptions(): Parameters<typeof runEphemeralStructuredTurn>[0] {
  return {
    codexPath: "/bin/codex",
    cwd: "/vault",
    serviceName: "structured-test",
    developerInstructions: "Return JSON.",
    prompt: "Run.",
    outputSchema: { type: "object" },
    timeoutMs: 10_000,
    serverRequestRejectionMessage: "Structured test does not handle server requests.",
    runtimeSettings: { model: null, effort: null },
    exitedMessage: "Structured test app-server exited.",
    timedOutMessage: "Structured test timed out.",
  };
}

function structuredTurnServer() {
  const started = deferred<void>();
  const connect = vi.fn(async () => {});
  const disconnect = vi.fn();
  const rpc = {
    "config/read": vi.fn(async (): Promise<{ config: Record<string, unknown> }> => ({ config: {} })),
    "model/list": vi.fn(
      async (): Promise<{ data: ReturnType<typeof modelMetadataFixture>[]; nextCursor: null }> => ({ data: [], nextCursor: null }),
    ),
    "thread/start": vi.fn(async () => ({ thread: { id: "thread" } })),
    "turn/start": vi.fn(async () => ({ turn: turn([], { status: "inProgress" }) })),
  };
  let handlers: AppServerClientHandlers;
  const request = vi.fn((method: keyof typeof rpc, _params: unknown) => {
    if (method === "turn/start") started.resolve();
    return rpc[method]();
  });
  return {
    rpc,
    connect,
    disconnect,
    request,
    structuredTurnStarted: started.promise,
    run(options: Partial<Parameters<typeof runEphemeralStructuredTurn>[0]> = {}) {
      return runEphemeralStructuredTurn({ ...runOptions(), ...options }, (_path, _cwd, callbacks) => {
        handlers = callbacks;
        return { connect, disconnect, request: (method, params) => (request as EphemeralStructuredTurnClient["request"])(method, params) };
      });
    },
    emit(notification: ServerNotification) {
      handlers.onNotification(notification);
    },
    emitExit() {
      handlers.onExit(1, null);
    },
    serverRequest(request: ServerRequest, reject: AppServerServerRequestResponder["reject"]) {
      handlers.onServerRequest(request, { respond: vi.fn(), reject });
    },
  };
}

function completedItemNotification(threadId: string, turnId: string, item: TurnItem): ServerNotification {
  return {
    method: "item/completed",
    params: { threadId, turnId, item, completedAtMs: 1 },
  };
}

function turnCompletedNotification(threadId: string, completedTurn: TurnRecord): ServerNotification {
  return {
    method: "turn/completed",
    params: { threadId, turn: completedTurn },
  };
}

function agentDeltaNotification(threadId: string, turnId: string, delta: string): ServerNotification {
  return {
    method: "item/agentMessage/delta",
    params: { threadId, turnId, itemId: "agent", delta },
  };
}

function reasoningNotification(threadId: string, turnId: string): ServerNotification {
  return {
    method: "item/reasoning/textDelta",
    params: { threadId, turnId, itemId: "reasoning", contentIndex: 0, delta: "thinking" },
  };
}

function serverRequest(id: RequestId): ServerRequest {
  return {
    id,
    method: "item/tool/requestUserInput",
    params: {},
  } as ServerRequest;
}
