import { describe, expect, onTestFinished, test, vi } from "vitest";
import type { AppServerClient, AppServerClientHandlers } from "../../../src/app-server/connection/client";
import type { InitializeResponse } from "../../../src/generated/app-server/InitializeResponse";
import type { ServerRequest } from "../../../src/generated/app-server/ServerRequest";
import { commandApprovalRequestFixture, mcpFormRequestFixture, mcpUrlRequestFixture } from "../../support/server-requests";
import { clientFixture, connectedClient, type FakeTransport } from "./fake-transport";

function handlerSpies(overrides: Partial<AppServerClientHandlers> = {}) {
  return {
    onLog: vi.fn(overrides.onLog),
    onExit: vi.fn(overrides.onExit),
    onNotification: vi.fn(overrides.onNotification),
    onServerRequest: vi.fn(overrides.onServerRequest),
  };
}

function connectingClient() {
  const handlers = handlerSpies();
  const fixture = clientFixture(handlers);
  onTestFinished(() => fixture.client.disconnect());
  return Object.assign(fixture, handlers, { connecting: fixture.client.connect() });
}

async function connectedServer(overrides?: Partial<AppServerClientHandlers>) {
  const handlers = handlerSpies(overrides);
  const { client, transport } = await connectedClient(handlers);
  onTestFinished(() => client.disconnect());
  return { client, transport, ...handlers };
}

function respondToInitialize(transport: FakeTransport): void {
  transport.emitLine({
    id: transport.lastRequest("initialize").id,
    result: { codexHome: "/tmp/codex" } satisfies Partial<InitializeResponse>,
  });
}

function useFakeWindowTimers(): void {
  vi.useFakeTimers();
  vi.stubGlobal("window", globalThis);
  onTestFinished(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });
}

const it = test.extend("server", () => connectedServer());

function failWith(message: string) {
  return () => {
    throw new Error(message);
  };
}

function listModels(client: AppServerClient): Promise<unknown> {
  return client.request("model/list", { includeHidden: false, limit: 100 });
}

function readFile(client: AppServerClient, path: string): Promise<unknown> {
  return client.request("fs/readFile", { path });
}

describe("AppServerClient", () => {
  it("ignores an initialize response retired before its promise resumes", async () => {
    const fixture = connectingClient();
    fixture.transport.emitLine({ id: 1, result: { codexHome: "old" } });
    fixture.client.disconnect();
    const second = fixture.client.connect();
    await expect(fixture.connecting).rejects.toThrow();
    expect(fixture.transport.sent).toHaveLength(1);
    expect(fixture.client.isConnected()).toBe(false);
    fixture.transport.emitLine({ id: 2, result: { codexHome: "new" } });
    await expect(second).resolves.toMatchObject({ codexHome: "new" });
  });

  it.each([false, true])("adopts a response before coalesced replay (adoption fails=%s)", async (fails) => {
    const order: string[] = [];
    const server = await connectedServer({ onNotification: () => order.push("replay") });
    const { client, transport } = server;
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
  });

  it("routes valid MCP elicitation form modes and URL requests with nullable turn correlation", ({ server }) => {
    const form = {
      method: "mcpServer/elicitation/request",
      params: {
        threadId: "thread",
        turnId: null,
        serverName: "github",
        environmentId: null,
        _meta: null,
        message: "Provide extended issue details",
      },
    } as const;
    const requests = [
      mcpFormRequestFixture(12, { type: "object", properties: {} }, { threadId: "thread", turnId: null, environmentId: "tools" }),
      {
        id: 13,
        method: form.method,
        params: {
          ...form.params,
          mode: "openai/form",
          requestedSchema: { type: "object", properties: { issue: { type: "string", format: "uri" } }, "x-openai-title": "Issue" },
        },
      },
      {
        id: 14,
        method: form.method,
        params: { ...form.params, mode: "openaiForm", requestedSchema: { type: "object", properties: { issue: { type: "string" } } } },
      },
      mcpUrlRequestFixture(15, "thread", "turn"),
    ] satisfies ServerRequest[];
    for (const request of requests) server.transport.emitLine(request);

    expect(server.onServerRequest.mock.calls.map(([request]) => request)).toEqual(requests);
  });

  it("logs malformed JSON-RPC envelopes without throwing from the transport callback", ({ server }) => {
    for (const message of [null, 42, "text", [], {}, { method: "warning" }, { id: 4 }, { id: 5, method: "request", params: null }]) {
      expect(() => server.transport.emitLine(message)).not.toThrow();
    }

    expect(server.onNotification).not.toHaveBeenCalled();
    expect(server.onServerRequest).not.toHaveBeenCalled();
    expect(server.onLog).toHaveBeenCalledTimes(8);
    expect(server.onLog.mock.calls.every(([message]) => message.startsWith("Invalid app-server JSON-RPC message:"))).toBe(true);
  });

  it("logs invalid raw JSON without throwing from the transport callback", ({ server }) => {
    expect(() => server.transport.emitRawLine("{not JSON")).not.toThrow();
    expect(server.onLog).toHaveBeenCalledExactlyOnceWith(expect.stringContaining("Invalid app-server JSON"));
  });

  it("contains notification handler failures at the JSON-RPC boundary", async () => {
    const { transport, onLog } = await connectedServer({ onNotification: failWith("notification failed") });

    expect(() => transport.emitLine({ method: "warning", params: { message: "careful" } })).not.toThrow();
    expect(onLog).toHaveBeenCalledExactlyOnceWith("App-server notification handler failed: notification failed");
  });

  it("contains server-request handler failures and sends an internal-error response", async () => {
    const { transport, onLog } = await connectedServer({ onServerRequest: failWith("request failed") });

    expect(() => transport.emitLine(commandApprovalRequestFixture(12))).not.toThrow();
    expect(onLog).toHaveBeenCalledExactlyOnceWith("App-server request handler failed: request failed");
    expect(transport.sent.at(-1)).toEqual({
      id: 12,
      error: { code: -32603, message: "Codex Panel failed to handle the app-server request." },
    });
  });

  it.for([
    ["approval thread", "threadId"],
    ["approval turn", "turnId"],
    ["approval item", "itemId"],
  ] as const)("rejects malformed %s request params without dispatching", ([, field], { server }) => {
    const params = { threadId: "thread", turnId: "turn", itemId: "item", [field]: 42 };
    server.transport.emitLine({ id: 12, method: "item/commandExecution/requestApproval", params });

    expect(server.transport.sent.at(-1)).toEqual({ id: 12, error: { code: -32602, message: "Invalid params." } });
    expect(server.onServerRequest).not.toHaveBeenCalled();
  });

  it.for([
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
  ] as const)("rejects MCP elicitation with invalid %s without dispatching", ([, overrides], { server }) => {
    const request = mcpFormRequestFixture(13, { type: "object", properties: {} }, { threadId: "thread", turnId: null });
    server.transport.emitLine({ ...request, params: { ...request.params, ...overrides } });

    expect(server.transport.sent.at(-1)).toEqual({ id: 13, error: { code: -32602, message: "Invalid params." } });
    expect(server.onServerRequest).not.toHaveBeenCalled();
  });

  it("correlates concurrent request results even when replies arrive out of order", async ({ server }) => {
    const first = readFile(server.client, "/vault/first.md");
    const firstSent = server.transport.lastRequest("fs/readFile");
    const second = readFile(server.client, "/vault/second.md");
    const secondSent = server.transport.lastRequest("fs/readFile");
    expect(firstSent).toMatchObject({ method: "fs/readFile", params: { path: "/vault/first.md" } });
    expect(secondSent).toMatchObject({ method: "fs/readFile", params: { path: "/vault/second.md" } });

    server.transport.emitLine({ id: secondSent.id, result: { dataBase64: btoa("second") } });
    server.transport.emitLine({ id: firstSent.id, result: { dataBase64: btoa("first") } });

    await expect(first).resolves.toEqual({ dataBase64: btoa("first") });
    await expect(second).resolves.toEqual({ dataBase64: btoa("second") });
  });

  it.each(["initializing", "initialized"] as const)(
    "rejects duplicate connect while %s and preserves the original session",
    async (phase) => {
      const { client, connecting, transport: originalTransport } = connectingClient();
      const initialized = { codexHome: "/tmp/codex" } satisfies Partial<InitializeResponse>;
      if (phase === "initialized") {
        originalTransport.emitLine({ id: 1, result: initialized });
        await connecting;
      }
      const listing = phase === "initialized" ? listModels(client) : null;
      const sent = originalTransport.lastRequest(listing ? "model/list" : "initialize");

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

  it("rejects pending requests and ignores the later transport exit on intentional disconnect", async ({ server }) => {
    const listing = listModels(server.client);

    server.client.disconnect();

    expect(server.client.isConnected()).toBe(false);
    await expect(listing).rejects.toThrow("Codex app-server disconnected.");

    server.transport.emitExit(0);

    expect(server.onExit).not.toHaveBeenCalled();
  });

  it("fails active transports on transport error without waiting for exit", async ({ server }) => {
    const listing = listModels(server.client);

    server.transport.emitError(new Error("transport failed"));

    expect(server.client.isConnected()).toBe(false);
    expect(server.transport.isRunning()).toBe(false);
    await expect(listing).rejects.toThrow("transport failed");
    expect(server.onExit).toHaveBeenCalledOnce();
    expect(server.onExit).toHaveBeenCalledWith(null, null);

    server.transport.emitExit(1);

    expect(server.onExit).toHaveBeenCalledOnce();
  });

  it.each([
    { failure: "rpc", guidance: "Could not connect to Codex" },
    { failure: "ENOTDIR", guidance: "absolute path" },
    { failure: "EACCES", guidance: "Check permission" },
    { failure: "EPERM", guidance: "Check permission" },
  ] as const)("cleans up a startup $failure failure and allows reconnecting", async ({ failure, guidance }) => {
    const fixture = connectingClient();
    const { client, connecting, onExit, transport: firstTransport } = fixture;
    const initialize = firstTransport.lastRequest("initialize");
    if (typeof initialize.id !== "number") throw new Error("Expected numeric initialize request ID.");

    if (failure === "rpc") firstTransport.emitLine({ id: initialize.id, error: { code: -32000, message: "initialize failed" } });
    else firstTransport.emitError(Object.assign(new Error("spawn failed"), { code: failure }));

    await expect(connecting).rejects.toThrow(guidance);
    expect(client.isConnected()).toBe(false);
    expect(firstTransport.isRunning()).toBe(false);

    firstTransport.emitExit(1);
    expect(onExit).not.toHaveBeenCalled();

    const reconnecting = client.connect();
    respondToInitialize(fixture.transport);

    await expect(reconnecting).resolves.toMatchObject({ codexHome: "/tmp/codex" });
    expect(client.isConnected()).toBe(true);
  });

  it("cleans up the active transport when initialize times out", async () => {
    useFakeWindowTimers();
    const { client, connecting, transport, onExit } = connectingClient();
    await Promise.all([expect(connecting).rejects.toThrow("Codex did not finish connecting."), vi.advanceTimersByTimeAsync(500)]);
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
    const { client, connecting, transport } = connectingClient();
    transport.emitLog(diagnostic);
    transport.emitExit(1);
    await expect(connecting).rejects.toThrow(guidance);
    expect(client.isConnected()).toBe(false);
  });

  it("keeps unrecognized startup logs out of failure guidance and allows reconnecting", async () => {
    const fixture = connectingClient();
    const { onExit } = fixture;
    fixture.transport.emitExit(1);
    const fallback = await fixture.connecting.catch((error: unknown) => error);
    expect(fallback).toBeInstanceOf(Error);
    expect(fixture.client.isConnected()).toBe(false);
    expect(onExit).not.toHaveBeenCalled();

    const retrying = fixture.client.connect();
    fixture.transport.emitLog("Error: authentication requirements do not permit any usable login method: private detail");
    fixture.transport.emitExit(1);
    await expect(retrying).rejects.toEqual(fallback);
    expect(onExit).not.toHaveBeenCalled();

    const reconnecting = fixture.client.connect();
    respondToInitialize(fixture.transport);
    await expect(reconnecting).resolves.toMatchObject({ codexHome: "/tmp/codex" });
  });

  it("delivers active transport logs and ignores stale events across reconnect", async () => {
    const fixture = connectingClient();
    const { client, onNotification, onServerRequest, onLog, onExit, transport: firstTransport } = fixture;
    firstTransport.emitLog("first startup");
    firstTransport.emitLine({ id: 1, result: { codexHome: "/tmp/codex" } satisfies Partial<InitializeResponse> });
    await fixture.connecting;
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
    expect(onLog.mock.calls.map(([message]) => message)).toEqual([
      "first startup",
      "first connected",
      "second startup",
      "second connected",
    ]);
    expect(onExit).not.toHaveBeenCalled();
  });

  it("clears the request timeout after a synchronous transport send failure", async () => {
    useFakeWindowTimers();
    const { client, transport } = await connectedServer();
    transport.sendError = new Error("write failed");

    expect(() => listModels(client)).toThrow("write failed");

    expect(vi.getTimerCount()).toBe(0);
  });

  it("preserves app-server RPC error codes", async ({ server }) => {
    const listing = listModels(server.client);
    server.transport.emitLine({ id: 2, error: { code: -32601, message: "Method not found" } });
    await expect(listing).rejects.toMatchObject({
      name: "AppServerRpcError",
      code: -32601,
      method: "model/list",
      message: "Method not found",
    });
  });

  it("rejects RPC errors with a non-string message", async ({ server }) => {
    const listing = listModels(server.client);
    server.transport.emitLine({ id: 2, error: { code: -32603, message: 42 } });

    await expect(listing).rejects.toThrow("Codex app-server returned an invalid error response for model/list.");
  });
});
