import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppServerClientHandlers, AppServerServerRequestResponder } from "../../../src/app-server/connection/client";
import { AppServerClient } from "../../../src/app-server/connection/client";
import type { RpcOutboundMessage } from "../../../src/app-server/connection/rpc-messages";
import type { InitializeResponse } from "../../../src/generated/app-server/InitializeResponse";
import type { ServerRequest } from "../../../src/generated/app-server/ServerRequest";
import { eventOrders } from "../../support/async";
import { commandApprovalRequestFixture } from "../../support/server-requests";

import { FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

function clientFixture(handlers: Partial<AppServerClientHandlers> = {}, initializeParams = TEST_INITIALIZE_PARAMS) {
  let transport: FakeTransport;
  const client = new AppServerClient({
    codexPath: "/bin/codex",
    cwd: "/vault",
    initializeParams,
    requestTimeoutMs: 500,
    handlers: {
      onLog: () => undefined,
      onExit: () => undefined,
      onNotification: () => undefined,
      onServerRequest: () => undefined,
      ...handlers,
    },
    transportFactory: (callbacks) => (transport = new FakeTransport(callbacks)),
  });
  return {
    client,
    get transport() {
      return transport;
    },
  };
}

async function connectedClient(
  handlerOverrides: Partial<AppServerClientHandlers> = {},
): Promise<{ client: AppServerClient; transport: FakeTransport }> {
  const fixture = clientFixture(handlerOverrides);
  const connecting = fixture.client.connect();
  fixture.transport.emitLine({ id: 1, result: { codexHome: "/tmp/codex" } satisfies Partial<InitializeResponse> });
  await connecting;
  return { client: fixture.client, transport: fixture.transport };
}

function latestSent(transport: FakeTransport): RpcOutboundMessage {
  const message = transport.sent.at(-1);
  if (!message) throw new Error("Expected an outbound app-server message.");
  return message;
}

function listModels(client: AppServerClient): Promise<unknown> {
  return client.request("model/list", { includeHidden: false, limit: 100 });
}

function readFile(client: AppServerClient, path: string, options: { timeoutMs?: number } = {}): Promise<unknown> {
  return client.request("fs/readFile", { path }, options);
}

describe("AppServerClient", () => {
  it("ignores an initialize response retired before its promise resumes", async () => {
    const fixture = clientFixture();
    const first = fixture.client.connect();
    fixture.transport.emitLine({ id: 1, result: { codexHome: "old" } });
    fixture.client.disconnect();
    const second = fixture.client.connect();
    await expect(first).rejects.toThrow();
    expect(fixture.transport.sent).toHaveLength(1);
    expect(fixture.client.isConnected()).toBe(false);
    fixture.transport.emitLine({ id: 2, result: { codexHome: "new" } });
    await expect(second).resolves.toMatchObject({ codexHome: "new" });
  });

  beforeEach(() => {
    vi.stubGlobal("window", {
      clearTimeout,
      setTimeout,
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it.each([false, true])("adopts a response before coalesced replay (adoption fails=%s)", async (fails) => {
    const order: string[] = [];
    const { client, transport } = await connectedClient({ onNotification: () => order.push("replay") });
    const result = client.request(
      "thread/resume",
      { threadId: "thread", excludeTurns: true },
      {
        onResponse: () => {
          order.push("snapshot");
          if (fails) throw new Error("Snapshot rejected");
        },
      },
    );
    const settled = Promise.allSettled([result]);
    transport.emitLine({ id: 2, result: {} });
    transport.emitLine({ method: "thread/readState/changed", params: { threadId: "thread", readState: null } });
    expect(order).toEqual(["snapshot", "replay"]);
    await expect(settled).resolves.toEqual([
      fails ? { status: "rejected", reason: new Error("Snapshot rejected") } : { status: "fulfilled", value: {} },
    ]);
    client.disconnect();
  });

  it("routes responses, notifications, and server requests", async () => {
    const notifications: string[] = [];
    const serverRequests: ServerRequest[] = [];
    const serverRequestResponders: AppServerServerRequestResponder[] = [];
    const initializeParams = {
      clientInfo: { name: "custom_client", title: "Custom Client", version: "1.2.3" },
      capabilities: { experimentalApi: true, requestAttestation: false },
    };
    const fixture = clientFixture(
      {
        onNotification: (notification) => notifications.push(notification.method),
        onServerRequest: (request, responder) => {
          serverRequests.push(request);
          serverRequestResponders.push(responder);
        },
      },
      initializeParams,
    );
    const connecting = fixture.client.connect();
    const { transport } = fixture;
    expect(transport.sent[0]).toMatchObject({
      id: 1,
      method: "initialize",
      params: initializeParams,
    });
    transport.emitLine({ id: 1, result: { codexHome: "/tmp/codex" } satisfies Partial<InitializeResponse> });
    await expect(connecting).resolves.toMatchObject({ codexHome: "/tmp/codex" });
    expect(transport.sent[1]).toEqual({ method: "initialized" });

    transport.emitLine({ method: "warning", params: { message: "careful" } });
    expect(notifications).toEqual(["warning"]);

    transport.emitLine(commandApprovalRequestFixture(99));
    expect(serverRequests[0]?.method).toBe("item/commandExecution/requestApproval");
    serverRequestResponders[0]?.reject(-32601, "Request not handled.");
    expect(latestSent(transport)).toEqual({ id: 99, error: { code: -32601, message: "Request not handled." } });
  });

  it("routes valid MCP elicitation form modes and URL requests with nullable turn correlation", async () => {
    const serverRequests: ServerRequest[] = [];
    const { transport } = await connectedClient({
      onServerRequest: (request) => serverRequests.push(request),
    });

    const requests = [
      {
        id: 12,
        method: "mcpServer/elicitation/request",
        params: {
          threadId: "thread",
          turnId: null,
          serverName: "github",
          environmentId: "tools",
          mode: "form",
          _meta: null,
          message: "Provide issue details",
          requestedSchema: { type: "object", properties: {} },
        },
      },
      {
        id: 13,
        method: "mcpServer/elicitation/request",
        params: {
          threadId: "thread",
          turnId: null,
          serverName: "github",
          environmentId: null,
          mode: "openai/form",
          _meta: null,
          message: "Provide extended issue details",
          requestedSchema: {
            type: "object",
            properties: { issue: { type: "string", format: "uri" } },
            "x-openai-title": "Issue",
          },
        },
      },
      {
        id: 14,
        method: "mcpServer/elicitation/request",
        params: {
          threadId: "thread",
          turnId: null,
          serverName: "github",
          environmentId: null,
          mode: "openaiForm",
          _meta: null,
          message: "Provide extended issue details",
          requestedSchema: { type: "object", properties: { issue: { type: "string" } } },
        },
      },
      {
        id: 15,
        method: "mcpServer/elicitation/request",
        params: {
          threadId: "thread",
          turnId: "turn",
          serverName: "github",
          environmentId: null,
          mode: "url",
          _meta: null,
          message: "Confirm in browser",
          url: "https://example.com/confirm",
          elicitationId: "elicit-1",
        },
      },
    ] satisfies ServerRequest[];
    for (const request of requests) transport.emitLine(request);

    expect(serverRequests).toEqual(requests);
  });

  it("logs malformed JSON-RPC envelopes without throwing from the transport callback", async () => {
    const logs: string[] = [];
    const notifications = vi.fn();
    const serverRequests = vi.fn();
    const { transport } = await connectedClient({
      onNotification: notifications,
      onServerRequest: serverRequests,
      onLog: (message) => logs.push(message),
    });

    for (const message of [null, 42, "text", [], {}, { method: "warning" }, { id: 4 }, { id: 5, method: "request", params: null }]) {
      expect(() => transport.emitLine(message)).not.toThrow();
    }

    expect(notifications).not.toHaveBeenCalled();
    expect(serverRequests).not.toHaveBeenCalled();
    expect(logs).toHaveLength(8);
    expect(logs.every((message) => message.startsWith("Invalid app-server JSON-RPC message:"))).toBe(true);
  });

  it("logs invalid raw JSON without throwing from the transport callback", async () => {
    const logs: string[] = [];
    const { transport } = await connectedClient({
      onLog: (message) => logs.push(message),
    });

    expect(() => transport.emitRawLine("{not JSON")).not.toThrow();
    expect(logs).toHaveLength(1);
    expect(logs[0]).toContain("Invalid app-server JSON");
  });

  it("contains notification handler failures at the JSON-RPC boundary", async () => {
    const logs: string[] = [];
    const { transport } = await connectedClient({
      onNotification: () => {
        throw new Error("notification failed");
      },
      onLog: (message) => logs.push(message),
    });

    expect(() => transport.emitLine({ method: "warning", params: { message: "careful" } })).not.toThrow();
    expect(logs).toEqual(["App-server notification handler failed: notification failed"]);
  });

  it("contains server-request handler failures and sends an internal-error response", async () => {
    const logs: string[] = [];
    const { transport } = await connectedClient({
      onServerRequest: () => {
        throw new Error("request failed");
      },
      onLog: (message) => logs.push(message),
    });

    expect(() => transport.emitLine(commandApprovalRequestFixture(12))).not.toThrow();
    expect(logs).toEqual(["App-server request handler failed: request failed"]);
    expect(latestSent(transport)).toEqual({
      id: 12,
      error: { code: -32603, message: "Codex Panel failed to handle the app-server request." },
    });
  });

  it.each([
    ["approval thread", "item/commandExecution/requestApproval", { threadId: 42, turnId: "turn", itemId: "item" }],
    ["approval turn", "item/commandExecution/requestApproval", { threadId: "thread", turnId: 42, itemId: "item" }],
    ["approval item", "item/commandExecution/requestApproval", { threadId: "thread", turnId: "turn", itemId: 42 }],
  ])("rejects malformed %s request params without dispatching", async (_case, method, params) => {
    const serverRequests = vi.fn();
    const { transport } = await connectedClient({ onServerRequest: serverRequests });

    transport.emitLine({ id: 12, method, params });

    expect(latestSent(transport)).toEqual({ id: 12, error: { code: -32602, message: "Invalid params." } });
    expect(serverRequests).not.toHaveBeenCalled();
  });

  it.each([
    ["thread ID", { threadId: 42 }],
    ["turn ID", { turnId: 42 }],
    ["server name", { serverName: 42 }],
    ["registration scope", { environmentId: 42 }],
    ["missing registration scope", { environmentId: undefined }],
    ["message", { message: 42 }],
    ["form schema", { requestedSchema: null }],
    ["form schema type", { requestedSchema: { type: "string", properties: {} } }],
    ["form properties", { requestedSchema: { type: "object", properties: [] } }],
    ["unknown mode", { mode: "other" }],
    ["URL without elicitation ID", { mode: "url", url: "https://example.com/confirm" }],
  ])("rejects MCP elicitation with invalid %s without dispatching", async (_case, overrides) => {
    const serverRequests = vi.fn();
    const { transport } = await connectedClient({ onServerRequest: serverRequests });

    transport.emitLine({
      id: 13,
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "thread",
        turnId: null,
        serverName: "github",
        environmentId: null,
        mode: "form",
        _meta: null,
        message: "Provide issue details",
        requestedSchema: { type: "object", properties: {} },
        ...overrides,
      },
    });

    expect(latestSent(transport)).toEqual({ id: 13, error: { code: -32602, message: "Invalid params." } });
    expect(serverRequests).not.toHaveBeenCalled();
  });

  it("correlates concurrent request results even when replies arrive out of order", async () => {
    const { client, transport } = await connectedClient();
    const first = readFile(client, "/vault/first.md");
    const firstSent = latestSent(transport);
    const second = readFile(client, "/vault/second.md");
    const secondSent = latestSent(transport);
    expect(firstSent).toMatchObject({ method: "fs/readFile", params: { path: "/vault/first.md" } });
    expect(secondSent).toMatchObject({ method: "fs/readFile", params: { path: "/vault/second.md" } });
    if (!("id" in firstSent) || !("id" in secondSent)) throw new Error("Expected request ids.");

    transport.emitLine({ id: secondSent.id, result: { dataBase64: btoa("second") } });
    transport.emitLine({ id: firstSent.id, result: { dataBase64: btoa("first") } });

    await expect(first).resolves.toEqual({ dataBase64: btoa("first") });
    await expect(second).resolves.toEqual({ dataBase64: btoa("second") });
  });

  it.each(["initializing", "initialized"] as const)(
    "rejects duplicate connect while %s and preserves the original session",
    async (phase) => {
      const fixture = clientFixture();
      const { client } = fixture;
      const connecting = client.connect();
      const originalTransport = fixture.transport;
      const initialized = { codexHome: "/tmp/codex" } satisfies Partial<InitializeResponse>;
      if (phase === "initialized") {
        originalTransport.emitLine({ id: 1, result: initialized });
        await connecting;
      }
      const listing = phase === "initialized" ? listModels(client) : null;
      const sent = latestSent(originalTransport);
      if (!("id" in sent)) throw new Error("Expected a pending request.");

      const duplicate = client.connect();
      originalTransport.emitLine({ id: sent.id, result: listing ? { data: [], nextCursor: null } : initialized });
      await Promise.all([
        expect(connecting).resolves.toEqual(initialized),
        expect(duplicate).rejects.toThrow("already connecting or connected"),
        expect(Promise.resolve(listing)).resolves.toEqual(listing ? { data: [], nextCursor: null } : null),
      ]);

      expect(client.isConnected()).toBe(true);

      originalTransport.emitExit(0);

      expect(client.isConnected()).toBe(false);
    },
  );

  it("clears initialized state and rejects pending requests on disconnect", async () => {
    const { client } = await connectedClient();
    const listing = listModels(client);

    client.disconnect();

    expect(client.isConnected()).toBe(false);
    await expect(listing).rejects.toThrow("Codex app-server disconnected.");
  });

  it("does not notify external exit handlers for intentional disconnect exits", async () => {
    const onExit = vi.fn();
    const { client, transport } = await connectedClient({ onExit });

    client.disconnect();
    transport.emitExit(0);

    expect(onExit).not.toHaveBeenCalled();
  });

  it("fails active transports on transport error without waiting for exit", async () => {
    const onExit = vi.fn();
    const { client, transport } = await connectedClient({ onExit });
    const listing = listModels(client);

    transport.emitError(new Error("transport failed"));

    expect(client.isConnected()).toBe(false);
    expect(transport.isRunning()).toBe(false);
    await expect(listing).rejects.toThrow("transport failed");
    expect(onExit).toHaveBeenCalledOnce();
    expect(onExit).toHaveBeenCalledWith(null, null);

    transport.emitExit(1);

    expect(onExit).toHaveBeenCalledOnce();
  });

  it.each([
    { failure: "rpc", guidance: "Could not connect to Codex" },
    { failure: "permission", guidance: "Check permission to run the Codex executable and access the vault folder" },
  ] as const)("cleans up a startup $failure failure and allows reconnecting", async ({ failure, guidance }) => {
    const onExit = vi.fn();
    const fixture = clientFixture({ onExit });
    const { client } = fixture;

    const connecting = client.connect();
    const firstTransport = fixture.transport;
    const initialize = latestSent(firstTransport);
    if (!("id" in initialize) || typeof initialize.id !== "number") throw new Error("Expected initialize request.");

    const error = failure === "rpc" ? { code: -32000, message: "initialize failed" } : { code: "EACCES", message: "permission denied" };
    if (failure === "rpc") firstTransport.emitLine({ id: initialize.id, error });
    else firstTransport.emitError(Object.assign(new Error(error.message), { code: error.code }));

    await expect(connecting).rejects.toThrow(guidance);
    expect(client.isConnected()).toBe(false);
    expect(firstTransport.isRunning()).toBe(false);

    firstTransport.emitExit(1);
    expect(onExit).not.toHaveBeenCalled();

    const reconnecting = client.connect();
    const secondTransport = fixture.transport;
    respondToInitialize(secondTransport);

    await expect(reconnecting).resolves.toMatchObject({ codexHome: "/tmp/codex" });
    expect(client.isConnected()).toBe(true);
  });

  it("cleans up the active transport when initialize times out", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {
      clearTimeout,
      setTimeout,
    });
    const onExit = vi.fn();
    const fixture = clientFixture({ onExit });
    const { client } = fixture;

    const connecting = client.connect();
    const { transport } = fixture;
    await Promise.all([expect(connecting).rejects.toBeInstanceOf(Error), vi.advanceTimersByTimeAsync(500)]);
    expect(client.isConnected()).toBe(false);
    expect(transport.isRunning()).toBe(false);

    transport.emitExit(1);
    expect(onExit).not.toHaveBeenCalled();
  });

  it.each([
    { diagnostic: "Error: authentication requirements do not permit any usable login method", guidance: "Check the sign-in requirements" },
    {
      diagnostic: "Error: windows.require_mxc = true requires MXC to be selected on this Windows host",
      guidance: "Check the Codex sandbox configuration",
    },
    {
      diagnostic: 'Error: approval_policy = "untrusted" is no longer supported; remove this setting',
      guidance: "Check the approval policy",
    },
  ])("shows actionable startup guidance for $diagnostic", async ({ diagnostic, guidance }) => {
    const fixture = clientFixture();
    const connecting = fixture.client.connect();
    fixture.transport.emitLog(diagnostic);
    fixture.transport.emitExit(1);
    await expect(connecting).rejects.toThrow(guidance);
    expect(fixture.client.isConnected()).toBe(false);
  });

  it("keeps unrecognized startup logs out of failure guidance and allows reconnecting", async () => {
    const onExit = vi.fn();
    const fixture = clientFixture({ onExit });
    const connecting = fixture.client.connect();
    fixture.transport.emitExit(1);
    const fallback = await connecting.catch((error: unknown) => error);
    expect(fallback).toBeInstanceOf(Error);
    expect(fixture.client.isConnected()).toBe(false);
    expect(onExit).not.toHaveBeenCalled();

    const retrying = fixture.client.connect();
    fixture.transport.emitLog("Error: authentication requirements do not permit any usable login method: private detail");
    fixture.transport.emitExit(1);
    await expect(retrying).rejects.toEqual(fallback);
    expect(onExit).not.toHaveBeenCalled();

    const reconnecting = fixture.client.connect();
    const initialize = latestSent(fixture.transport);
    if (!("id" in initialize)) throw new Error("Expected initialize request.");
    fixture.transport.emitLine({ id: initialize.id, result: { codexHome: "/tmp/codex" } satisfies Partial<InitializeResponse> });
    await expect(reconnecting).resolves.toMatchObject({ codexHome: "/tmp/codex" });
  });

  it("delivers active transport logs and ignores stale events across reconnect", async () => {
    const onExit = vi.fn();
    const onNotification = vi.fn();
    const onServerRequest = vi.fn<AppServerClientHandlers["onServerRequest"]>();
    const logs: string[] = [];
    const fixture = clientFixture({
      onNotification,
      onServerRequest,
      onLog: (message) => logs.push(message),
      onExit,
    });
    const { client } = fixture;

    const firstConnect = client.connect();
    const firstTransport = fixture.transport;
    firstTransport.emitLog("first startup");
    firstTransport.emitLine({ id: 1, result: { codexHome: "/tmp/codex" } satisfies Partial<InitializeResponse> });
    await firstConnect;
    firstTransport.emitLog("first connected");
    firstTransport.emitLine(commandApprovalRequestFixture(9));
    const responder = onServerRequest.mock.calls[0]?.[1];
    expect(responder).toBeDefined();
    client.disconnect();
    firstTransport.emitLog("disconnected log");
    const secondConnect = client.connect();
    const secondTransport = fixture.transport;
    secondTransport.emitLog("second startup");
    respondToInitialize(secondTransport);
    await secondConnect;

    firstTransport.emitLine({ method: "warning", params: { message: "stale" } });
    firstTransport.emitLine(commandApprovalRequestFixture(9));
    firstTransport.emitLog("stale log");
    firstTransport.emitError(new Error("stale failure"));
    firstTransport.emitExit(1);
    expect(() => responder?.respond({})).toThrow("disconnected transport");
    expect(() => responder?.reject(-1, "old")).toThrow("disconnected transport");
    expect(secondTransport.sent).toHaveLength(2);
    secondTransport.emitLog("second connected");

    expect(client.isConnected()).toBe(true);
    expect(onNotification).not.toHaveBeenCalled();
    expect(onServerRequest).toHaveBeenCalledOnce();
    expect(logs).toEqual(["first startup", "first connected", "second startup", "second connected"]);
    expect(onExit).not.toHaveBeenCalled();
  });

  it.each(eventOrders("reply", "deadline", "disconnect"))(
    "settles an RPC once and handles its repeated reply for $order",
    async ({ order }) => {
      vi.useFakeTimers();
      vi.stubGlobal("window", { clearTimeout, setTimeout });
      const onLog = vi.fn();
      const { client, transport } = await connectedClient({ onLog });
      const settled = Promise.allSettled([readFile(client, "/tmp/slow.jsonl", { timeoutMs: 10 })]);
      const sent = latestSent(transport);
      if (!("id" in sent)) throw new Error("Expected a request id.");
      const response = { id: sent.id, result: { dataBase64: btoa("file") } };
      for (const event of order) {
        if (event === "deadline") await vi.advanceTimersByTimeAsync(10);
        if (event === "disconnect") client.disconnect();
        if (event === "reply") {
          transport.emitLine(response);
          transport.emitLine(response);
        }
      }
      const outcomes = {
        reply: { status: "fulfilled", value: response.result },
        deadline: { status: "rejected", reason: { message: "Codex app-server request timed out: fs/readFile" } },
        disconnect: { status: "rejected", reason: { message: "Codex app-server disconnected." } },
      };
      expect(await settled).toMatchObject([outcomes[order[0]]]);
      const duplicateLog = [expect.stringContaining("Orphan app-server response")];
      expect(onLog.mock.calls).toEqual(order.indexOf("reply") < order.indexOf("disconnect") ? [duplicateLog] : []);
      expect(vi.getTimerCount()).toBe(0);
    },
  );

  it("eventually forgets old timeouts while still suppressing recent late responses", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", { clearTimeout, setTimeout });
    const onLog = vi.fn();
    const { client, transport } = await connectedClient({ onLog });
    const requests = Array.from({ length: 1024 }, () => readFile(client, "/tmp/slow.jsonl", { timeoutMs: 10 }));
    const settled = Promise.allSettled(requests);
    const sent = transport.sent.filter((message) => "method" in message && message.method === "fs/readFile");
    const oldest = sent[0];
    const newest = sent.at(-1);
    if (!oldest || !("id" in oldest) || !newest || !("id" in newest)) throw new Error("Expected request ids.");

    await vi.advanceTimersByTimeAsync(10);
    expect((await settled).every((result) => result.status === "rejected")).toBe(true);

    transport.emitLine({ id: newest.id, result: {} });
    expect(onLog).not.toHaveBeenCalled();
    transport.emitLine({ id: oldest.id, result: {} });
    expect(onLog).toHaveBeenCalledWith(expect.stringContaining("Orphan app-server response:"));
  });

  it("clears the request timeout after a synchronous transport send failure", async () => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {
      clearTimeout,
      setTimeout,
    });
    const { client, transport } = await connectedClient();
    transport.sendError = new Error("write failed");

    expect(() => listModels(client)).toThrow("write failed");

    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves app-server RPC error codes", async () => {
    const { client, transport } = await connectedClient();

    const listing = listModels(client);
    transport.emitLine({ id: 2, error: { code: -32601, message: "Method not found" } });

    await expect(listing).rejects.toMatchObject({
      name: "AppServerRpcError",
      code: -32601,
      method: "model/list",
      message: "Method not found",
    });
  });

  it("rejects RPC errors with a non-string message", async () => {
    const { client, transport } = await connectedClient();

    const listing = listModels(client);
    transport.emitLine({ id: 2, error: { code: -32603, message: 42 } });

    await expect(listing).rejects.toThrow("Codex app-server returned an invalid error response for model/list.");
  });
});

function respondToInitialize(transport: FakeTransport): void {
  const request = latestSent(transport);
  if (!("method" in request) || request.method !== "initialize" || !("id" in request)) throw new Error("Expected initialize request.");
  transport.emitLine({ id: request.id, result: { codexHome: "/tmp/codex" } satisfies Partial<InitializeResponse> });
}
