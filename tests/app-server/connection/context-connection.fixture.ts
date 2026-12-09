import { vi } from "vitest";
import {
  AppServerContextConnection,
  type AppServerContextConnectionHandlers,
  type AppServerContextConnectionLeaseHandlers,
} from "../../../src/app-server/connection/context-connection";
import { createChatInboundHandler } from "../../../src/features/chat/app-server/inbound/handler";
import { createLocalIdSource } from "../../../src/features/chat/application/local-id-source";
import { createChatSessionActor } from "../../../src/features/chat/application/state/actor";
import { activeRunningState, sessionFixture } from "../../features/chat/support/state";
import { sessionStreamItems } from "../../features/chat/support/thread-stream";
import { installAppServerTransport } from "../../support/app-server-transport";
import { type FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

export function contextFixture(
  handlers: Partial<AppServerContextConnectionHandlers> = {},
  options: { initialize?: Promise<void>; failCleanup?: boolean } = {},
) {
  let transport: FakeTransport;
  installAppServerTransport((_options, next) => {
    transport = next;
    return async (request) => {
      switch (request.method) {
        case "initialize":
          if (typeof request.params?.clientInfo?.name !== "string" || typeof request.params?.clientInfo?.version !== "string")
            throw new Error("initialize requires a client name and version");
          await options.initialize;
          return { codexHome: "/tmp/codex", platformFamily: "unix", platformOs: "linux", userAgent: "test" };
        case "thread/resume":
          return {};
        case "thread/unsubscribe":
          if (options.failCleanup) throw new Error("unsubscribe failed");
          return { status: "unsubscribed" };
        default:
          throw new Error(`Unexpected request: ${request.method}`);
      }
    };
  });
  const connection = new AppServerContextConnection({ codexPath: "codex", cwd: "/vault" }, TEST_INITIALIZE_PARAMS, {
    onNotification: () => false,
    onExit: () => undefined,
    onSubscriptionError: () => undefined,
    ...handlers,
  });
  return {
    connection,
    get transport() {
      return transport;
    },
  };
}

export function answerRequest(answer: string): AppServerContextConnectionLeaseHandlers["onServerRequest"] {
  return (_request, responder) => {
    responder.respond({ answers: { note: { answers: [answer] } } });
    return true;
  };
}

export function leaseHandlers(overrides: Partial<AppServerContextConnectionLeaseHandlers> = {}) {
  return {
    onNotification: vi.fn(overrides.onNotification),
    onServerRequest: vi.fn(overrides.onServerRequest ?? (() => false)),
    onLog: vi.fn(overrides.onLog),
    onExit: vi.fn(overrides.onExit),
  };
}

/** Request parameters at the Panel/Codex protocol boundary, before generated types apply. */
export function wireRequestExamples() {
  const form = {
    threadId: "thread",
    turnId: null,
    environmentId: null,
    serverName: "notes",
    _meta: null,
    message: "Select a note",
    mode: "form",
    requestedSchema: { type: "object", properties: {} },
  };
  const url = { ...form, mode: "url", turnId: "turn", environmentId: "tools", url: "https://example.org", elicitationId: "authorize" };
  const mcp = (params: unknown) => ({ method: "mcpServer/elicitation/request", params });
  const valid = [form, url, { ...form, mode: "openai/form" }, { ...form, mode: "openaiForm" }].map(mcp);
  const invalid = [
    null,
    [],
    ...["threadId", "turnId", "environmentId", "serverName", "message"].map((field) => ({ ...form, [field]: 42 })),
    { ...form, _meta: undefined },
    { ...form, mode: "other" },
    { ...form, requestedSchema: null },
    { ...form, requestedSchema: { type: "string", properties: {} } },
    { ...form, requestedSchema: { type: "object", properties: [] } },
    { ...form, mode: "openai/form", requestedSchema: undefined },
    { ...form, mode: "openaiForm", requestedSchema: undefined },
    { ...url, url: undefined },
    { ...url, elicitationId: undefined },
  ].map(mcp);
  for (const method of [
    "item/commandExecution/requestApproval",
    "item/fileChange/requestApproval",
    "item/tool/requestUserInput",
    "execCommandApproval",
    "applyPatchApproval",
  ]) {
    const params = method.startsWith("item/")
      ? { threadId: "thread", turnId: "turn", itemId: "item" }
      : { conversationId: "thread", callId: "call" };
    valid.push({ method, params });
    invalid.push({ method, params: null }, ...Object.keys(params).map((field) => ({ method, params: { ...params, [field]: 42 } })));
  }
  return { valid, invalid };
}

export async function routeDynamicTool(history: "success" | "resolver fails" | "reply fails") {
  const server = contextFixture();
  const calls: string[] = [];
  const panels = [false, true].map((owner) => {
    const actor = createChatSessionActor(owner ? activeRunningState() : sessionFixture({ activeThread: { id: "other" } }));
    const handler = createChatInboundHandler(
      actor,
      {
        maybeNameThread() {},
        executeDynamicTool(call) {
          calls.push(owner ? "owner" : "other");
          if (history === "resolver fails") throw new Error("Note index unavailable");
          return { success: true, contentItems: [{ type: "inputText", text: JSON.stringify(call.arguments) }] };
        },
      },
      createLocalIdSource({ nowMs: () => 1, seed: "panel" }),
    );
    return { actor, handler, lease: server.connection.createLease() };
  });
  try {
    for (const { handler, lease } of panels) {
      const ready = lease.connect(
        leaseHandlers({ onServerRequest: handler.handleServerRequest, onNotification: handler.handleNotification }),
      );
      await vi.runAllTimersAsync();
      await ready;
    }
    if (history === "reply fails") server.transport.sendError = new Error("Pipe closed");
    let handled = true;
    try {
      server.transport.emitLine({
        id: 61,
        method: "item/tool/call",
        params: {
          threadId: "thread-active",
          turnId: "turn-active",
          callId: "call",
          namespace: "codex_panel",
          tool: "resolve_wikilinks",
          arguments: { note: "Projects/Atlas" },
        },
      });
    } catch {
      // No exception should escape the incoming transport event; the panel owns delivery feedback.
      handled = false;
    }
    return {
      handled,
      calls,
      replies: server.transport.sent.flatMap((message) => ("result" in message && message.id === 61 ? [message.result] : [])),
      deliveryNotices: panels.map(
        ({ actor }) =>
          sessionStreamItems(actor.getSnapshot()).filter(
            (item) => item.kind === "system" && /could not send.*tool response/i.test(item.text),
          ).length,
      ),
    };
  } finally {
    server.transport.sendError = null;
    for (const { lease, actor } of panels) {
      lease.disconnect();
      actor.stop();
    }
    server.connection.dispose();
  }
}
