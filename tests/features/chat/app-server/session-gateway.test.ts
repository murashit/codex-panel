import { describe, expect, it, vi } from "vitest";
import type { AppServerClient } from "../../../../src/app-server/connection/client";
import { ThreadSubscriptions } from "../../../../src/app-server/connection/thread-subscriptions";
import { createChatAppServerGateway } from "../../../../src/features/chat/app-server/session-gateway";
import { connectedClient } from "../../../app-server/connection/fake-transport";
import {
  appServerThreadFixture,
  appServerAgentMessageFixture as assistant,
  appServerCompletedTurnFixture as turn,
  appServerUserMessageFixture as user,
} from "../../../support/app-server-records";

import { panelThreadFixture } from "../../../support/panel-thread";
import { emptyComposerInputSnapshot } from "../support/composer-input";

describe("steering through the app-server client", () => {
  it("classifies input preparation failure before dispatch as definitive", async () => {
    const { client, transport } = await connectedClient();
    const adapters = gatewayWithClient(client);
    const input = Array.from({ length: 9 }, (_, index) => ({
      type: "additionalContext" as const,
      key: `source-${String(index)}`,
      kind: "untrusted" as const,
      value: "context",
    }));

    await expect(adapters.turn.steerTurn({ ...steerRequest(), input })).resolves.toMatchObject({
      kind: "failed",
      error: { message: "Too many additional context sources (9)." },
    });
    expect(transport.sent).not.toContainEqual(expect.objectContaining({ method: "turn/steer" }));
  });

  it("clears previous attachment context when steering with plain text", async () => {
    const { client, transport } = await connectedClient();
    const sending = gatewayWithClient(client).turn.steerTurn(steerRequest());
    const sent = transport.lastRequest("turn/steer");
    expect(sent.params).toHaveProperty("additionalContext", {});
    transport.emitLine({ id: sent.id, result: { turnId: "turn" } });
    await expect(sending).resolves.toMatchObject({ kind: "completed" });
  });

  it("reports a failed write before dispatch as definitive", async () => {
    const { client, transport } = await connectedClient();
    transport.sendError = new Error("write failed");

    await expect(gatewayWithClient(client).turn.steerTurn(steerRequest())).resolves.toEqual({ kind: "failed", error: transport.sendError });
  });

  it.each([
    { event: "accepted", expected: { kind: "completed" } },
    { event: "exit", expected: { kind: "delivery-unknown" } },
    { event: "rpc-error", expected: { kind: "failed", error: { code: -32000, message: "old context rejected" } } },
  ])("classifies a dispatched steer after $event", async ({ event, expected }) => {
    const { client, transport } = await connectedClient();
    let currentClient: AppServerClient | null = client;
    const gateway = createChatAppServerGateway({
      vaultPath: "/vault",
      recordThreadSubscription: vi.fn(),
      currentClient: () => currentClient,
    });
    const outcome = gateway.turn.steerTurn({
      ...steerRequest(),
      input: [
        { type: "text", text: "follow up" },
        { type: "additionalContext", key: "codex_panel_web_context", kind: "untrusted", value: "page" },
      ],
    });
    const sent = transport.lastRequest("turn/steer");
    expect(sent.params).toMatchObject({ threadId: "thread", expectedTurnId: "turn", clientUserMessageId: "local-steer" });

    expect(sent.params).toMatchObject({
      input: [{ type: "text", text: "follow up", text_elements: [] }],
      additionalContext: {
        "codex_panel.local-steer.00.codex_panel_web_context.part_01_of_01": {
          kind: "untrusted",
          value: "Codex Panel context part 1/1.\nSource: codex_panel_web_context\n\npage",
        },
      },
    });
    if (event === "accepted") {
      transport.emitLine({ id: sent.id, result: { turnId: "turn" } });
    } else if (event === "exit") {
      transport.emitExit();
    } else {
      transport.emitLine({ id: sent.id, error: { code: -32000, message: "old context rejected" } });
      currentClient = null;
    }
    await expect(outcome).resolves.toMatchObject(expected);
  });
});

describe("chat app-server gateway", () => {
  it("reads referenced history and prepares one bundled input", async () => {
    const { client, transport } = await connectedClient();
    const thread = panelThreadFixture({ id: "019abcde-0000-7000-8000-000000000001", name: "Other" });
    const resolver = gatewayWithClient(client).threadReferences({
      resolveFileReference: (target) => (target === "Alpha" ? { name: "Alpha", path: "notes/Alpha.md" } : null),
    });
    const resolving = resolver(thread, "summarize [[Alpha]]", emptyComposerInputSnapshot());
    const history = transport.lastRequest("thread/turns/list");
    expect(history.params).toEqual({
      threadId: "019abcde-0000-7000-8000-000000000001",
      cursor: null,
      limit: 20,
      sortDirection: "desc",
      itemsView: "full",
    });
    transport.emitLine({
      id: history.id,
      result: {
        data: [
          turn([
            user("u1", "Original request"),
            assistant("a1", "Intermediate response", { phase: "commentary" }),
            user("u2", "Additional requirement"),
            assistant("a2", "Response"),
          ]),
        ],
        nextCursor: "older-turns",
      },
    });
    const result = await resolving;
    expect(result?.input[0]).toEqual({
      type: "text",
      text: "[Other](codex://threads/019abcde-0000-7000-8000-000000000001)\n\nsummarize [[Alpha]]",
    });
    expect(result?.input[1]).toMatchObject({
      type: "additionalContext",
      key: "codex_panel_referenced_thread",
      kind: "untrusted",
    });
    const reference = result.input[1];
    if (reference?.type !== "additionalContext") throw new Error("Expected referenced thread context");
    let previousPosition = -1;
    for (const text of ["Original request", "Intermediate response", "Additional requirement", "Response"]) {
      const position = reference.value.indexOf(text);
      expect(position).toBeGreaterThan(previousPosition);
      previousPosition = position;
    }
    expect(reference.value).toContain("Earlier turns not fetched: yes");
    expect(result?.input.slice(2)).toEqual([
      { type: "fileReference", name: "Alpha", path: "notes/Alpha.md" },
      {
        type: "additionalContext",
        key: "codex_panel_obsidian_context",
        kind: "untrusted",
        value: "Obsidian references for the current user input:\n- [[Alpha]] -> notes/Alpha.md",
      },
    ]);
    expect(result?.text).toBe("[Other](codex://threads/019abcde-0000-7000-8000-000000000001)\n\nsummarize [[Alpha]]");
  });

  it.each(["persistent-start", "temporary-start", "side-fork", "side-injection", "injection-failure"] as const)(
    "releases an unadopted root through the shared owner without interrupting (%s)",
    async (stage) => {
      const { client: original, transport } = await connectedClient();
      const replacement = await connectedClient();
      const response = {
        thread: appServerThreadFixture({
          id: "created",
          sessionId: "session",
          preview: "",
          ephemeral: stage !== "persistent-start",
          historyMode: "paginated",
          modelProvider: "openai",
          createdAt: 1,
          updatedAt: 1,
          status: { type: "idle" },
          cwd: "/vault",
          cliVersion: "0.163.0",
          source: "cli",
          turns: [],
        }),
      };
      let presented = true;
      const failure = vi.fn();
      const subscriptions = new ThreadSubscriptions(
        () => original,
        () => [],
        failure,
      );
      const adapters = createChatAppServerGateway({
        vaultPath: "/vault",
        currentClient: () => (presented ? original : replacement.client),
        recordThreadSubscription: (id, client) => subscriptions.record(id, client),
      });
      const creating = subscriptions.activate(null, () =>
        stage.endsWith("start")
          ? adapters.threadStart.startThread({ ephemeral: stage === "temporary-start" })
          : adapters.threadStart.forkSideChat("parent", {}, () => presented),
      );
      if (stage.startsWith("side") || stage === "injection-failure") {
        const config = await vi.waitFor(() => transport.lastRequest("config/read"), { interval: 1 });
        transport.emitLine({ id: config.id, result: { config: {} } });
      }
      const creation = await vi.waitFor(() => transport.lastRequest(stage.endsWith("start") ? "thread/start" : "thread/fork"), {
        interval: 1,
      });
      if (stage === "side-injection" || stage === "injection-failure") {
        transport.emitLine({ id: creation.id, result: response });
        const injection = await vi.waitFor(() => transport.lastRequest("thread/inject_items"), { interval: 1 });
        presented = false;
        if (stage === "injection-failure") {
          transport.emitLine({ id: injection.id, error: { code: -32000, message: "boundary failed" } });
        } else {
          transport.emitLine({ id: injection.id, result: {} });
        }
      } else {
        presented = false;
        transport.emitLine({ id: creation.id, result: response });
      }

      const outcome =
        stage === "injection-failure"
          ? { status: "rejected", reason: { message: "boundary failed" } }
          : { status: "fulfilled", value: { kind: stage === "side-fork" ? "not-started" : "completed" } };
      await expect(Promise.allSettled([creating])).resolves.toMatchObject([outcome]);
      const release = await vi.waitFor(() => transport.lastRequest("thread/unsubscribe"), { interval: 1 });
      expect(release.params).toEqual({ threadId: "created" });
      transport.emitLine({ id: release.id, result: { status: "unsubscribed" } });
      expect(transport.sent).not.toContainEqual(expect.objectContaining({ method: "turn/interrupt" }));
      expect(replacement.transport.sent.map((message) => ("method" in message ? message.method : null))).toEqual([
        "initialize",
        "initialized",
      ]);
      expect(failure).not.toHaveBeenCalled();
    },
  );
});

function gatewayWithClient(client: AppServerClient) {
  return createChatAppServerGateway({
    vaultPath: "/vault",
    recordThreadSubscription: vi.fn(),
    currentClient: () => client,
  });
}

function steerRequest() {
  return {
    threadId: "thread",
    turnId: "turn",
    input: [{ type: "text" as const, text: "follow up" }],
    clientUserMessageId: "local-steer",
  };
}
