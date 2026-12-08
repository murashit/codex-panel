import { vi } from "vitest";
import {
  AppServerContextConnection,
  type AppServerContextConnectionHandlers,
  type AppServerContextConnectionLeaseHandlers,
} from "../../../src/app-server/connection/context-connection";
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
