import { setImmediate as nextTask } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AppServerContextConnection,
  type AppServerContextConnectionHandlers,
  type AppServerContextConnectionLeaseHandlers,
} from "../../../src/app-server/connection/context-connection";
import type { ServerNotification } from "../../../src/app-server/connection/rpc-messages";
import { installAppServerTransport } from "../../support/app-server-transport";
import { deferred, waitForAsyncWork } from "../../support/async";
import { userInputRequestFixture } from "../../support/server-requests";
import { type FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

const threadName = { method: "thread/name/updated", params: { threadId: "thread", threadName: "Renamed" } } satisfies ServerNotification;

beforeEach(() => vi.stubGlobal("window", { setTimeout, clearTimeout }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("AppServerContextConnection", () => {
  it("delivers only notifications left unconsumed by the context to all connected panels", async () => {
    const archived = { method: "thread/archived", params: { threadId: "thread" } } satisfies ServerNotification;
    const onNotification = vi.fn((notification: ServerNotification) => notification.method === "thread/archived");
    const server = contextFixture({ onNotification });
    const { firstHandlers, secondHandlers } = await connectedLeasePair(server.connection);
    server.transport.emitLine(archived);
    server.transport.emitLine(threadName);
    expect(onNotification.mock.calls).toEqual([[archived], [threadName]]);
    expect(firstHandlers.onNotification.mock.calls).toEqual([[threadName]]);
    expect(secondHandlers.onNotification.mock.calls).toEqual([[threadName]]);
  });

  it("delivers inbound messages during initialization", async () => {
    const initialize = deferred<void>();
    const server = contextFixture({}, { initialize: initialize.promise });
    const onNotification = vi.fn();
    const connecting = server.connection.createLease().connect(leaseHandlers({ onNotification, onServerRequest: answerRequest("ready") }));
    server.transport.emitLine(threadName);
    server.transport.emitLine(userInputRequestFixture(17, { isBlocking: true }));
    expect(onNotification).toHaveBeenCalledExactlyOnceWith(threadName);
    expect(server.transport.sent.at(-1)).toEqual({ id: 17, result: { answers: { note: { answers: ["ready"] } } } });
    initialize.resolve();
    await connecting;
  });

  it("returns exactly the first claiming panel's answer and rejects unclaimed requests", async () => {
    const server = contextFixture();
    await server.connection.createLease().connect(leaseHandlers());
    const owner = server.connection.createLease();
    const other = server.connection.createLease();
    await owner.connect(leaseHandlers({ onServerRequest: answerRequest("first") }));
    await other.connect(leaseHandlers({ onServerRequest: answerRequest("second") }));
    server.transport.emitLine(userInputRequestFixture(17, { isBlocking: true }));
    expect(server.transport.sent.filter((message) => "id" in message && message.id === 17)).toEqual([
      { id: 17, result: { answers: { note: { answers: ["first"] } } } },
    ]);
    owner.disconnect();
    other.disconnect();
    server.transport.emitLine(userInputRequestFixture(18, { isBlocking: true }));
    expect(server.transport.sent.filter((message) => "id" in message && message.id === 18)).toEqual([
      { id: 18, error: { code: -32601, message: expect.stringContaining("No Codex Panel view") } },
    ]);
  });

  it("expires both panels before exit handlers run and reattaches only panels that reconnect", async () => {
    const onExit = vi.fn();
    const server = contextFixture({ onExit });
    const first = server.connection.createLease();
    const second = server.connection.createLease();
    const expired = vi.fn();
    const firstHandlers = leaseHandlers({
      onExit: () =>
        expired(onExit.mock.calls.length, first.currentClient(), second.currentClient(), first.isConnected(), second.isConnected()),
    });
    const secondHandlers = leaseHandlers();
    await first.connect(firstHandlers);
    await second.connect(secondHandlers);
    server.transport.emitExit();
    expect(expired).toHaveBeenCalledExactlyOnceWith(1, null, null, false, false);
    expect(secondHandlers.onExit).toHaveBeenCalledOnce();

    await server.connection.withClient(async () => undefined);
    server.transport.emitLine(threadName);
    server.transport.emitLine(userInputRequestFixture(17, { isBlocking: true }));
    expect(server.transport.sent.at(-1)).toMatchObject({ id: 17, error: { code: -32601 } });
    expect(first.isConnected()).toBe(false);
    expect(second.isConnected()).toBe(false);

    const reconnected = leaseHandlers({ onServerRequest: answerRequest("reconnected") });
    await first.connect(reconnected);
    server.transport.emitLine(threadName);
    server.transport.emitLine(userInputRequestFixture(18, { isBlocking: true }));
    expect(first.isConnected()).toBe(true);
    expect(second.isConnected()).toBe(false);
    expect(reconnected.onNotification.mock.calls).toEqual([[threadName]]);
    expect(server.transport.sent.at(-1)).toEqual({ id: 18, result: { answers: { note: { answers: ["reconnected"] } } } });
    expect(firstHandlers.onNotification).not.toHaveBeenCalled();
    expect(secondHandlers.onNotification).not.toHaveBeenCalled();
    expect(firstHandlers.onServerRequest).not.toHaveBeenCalled();
    expect(secondHandlers.onServerRequest).not.toHaveBeenCalled();
  });

  it.each([false, true])("releases an unowned creation attachment (ephemeral=%s)", async (ephemeral) => {
    const server = contextFixture();
    await server.connection.withClient(async () => undefined);
    server.transport.emitLine({ method: "thread/started", params: { thread: { id: "unowned", ephemeral } } });
    await waitForAsyncWork(() => expect(server.transport.lastRequest("thread/unsubscribe").params).toEqual({ threadId: "unowned" }));
  });

  const spawn = {
    threadId: "parent",
    turnId: "turn",
    item: {
      type: "subAgentActivity",
      kind: "started",
      id: "spawn",
      agentThreadId: "child",
      agentPath: "/worker",
      model: null,
      reasoningEffort: null,
    },
  } as const;
  it.each([
    { method: "item/started", params: { ...spawn, startedAtMs: 1 }, resumes: false },
    { method: "item/completed", params: { ...spawn, completedAtMs: 2 }, resumes: true },
    { method: "item/started", params: { ...spawn, item: { ...spawn.item, kind: "interacted" }, startedAtMs: 3 }, resumes: true },
  ] as const)("uses live child attachment when available on $method ($params.item.kind)", async ({ method, params, resumes }) => {
    const server = contextFixture();
    const panel = server.connection.createLease();
    await panel.connect(leaseHandlers({ onNotification: () => panel.updateThreadSubscriptions([{ threadId: "child", canResume: true }]) }));
    server.transport.emitLine({ method, params });
    // Releasing the last presentation waits for any pending resume.
    panel.disconnect();
    await waitForAsyncWork(() => expect(server.transport.lastRequest("thread/unsubscribe").params).toEqual({ threadId: "child" }));
    const paramsSent = server.transport.sent.flatMap((message) =>
      "method" in message && message.method === "thread/resume" ? [message.params] : [],
    );
    expect(paramsSent).toEqual(resumes ? [{ threadId: "child", excludeTurns: true }] : []);
  });

  it.each([true, false])("keeps a shared subscription until the last panel leaves (resumable=%s)", async (canResume) => {
    const onSubscriptionError = vi.fn();
    const server = contextFixture({ onSubscriptionError }, { failCleanup: !canResume });
    const { first, second, firstHandlers, secondHandlers } = await connectedLeasePair(server.connection);
    const interests = [{ threadId: "child", canResume }];
    first.updateThreadSubscriptions(interests);
    second.updateThreadSubscriptions(interests);
    second.updateThreadSubscriptions(interests);
    first.disconnect();
    await nextTask();
    server.transport.emitLine(threadName);
    expect(firstHandlers.onNotification).not.toHaveBeenCalled();
    expect(secondHandlers.onNotification.mock.calls).toEqual([[threadName]]);
    expect(server.transport.sent).not.toContainEqual(expect.objectContaining({ method: "thread/unsubscribe" }));
    expect(server.transport.running).toBe(true);
    second.disconnect();
    await waitForAsyncWork(() => expect(server.transport.lastRequest("thread/unsubscribe").params).toEqual({ threadId: "child" }));
    expect(server.transport.sent.filter((message) => "method" in message && message.method === "thread/resume")).toHaveLength(
      canResume ? 1 : 0,
    );
    const cleanupError = expect.stringContaining("unsubscribe failed");
    await waitForAsyncWork(() => expect(onSubscriptionError.mock.calls).toEqual(canResume ? [] : [[cleanupError]]));
    server.connection.dispose();
    expect(server.transport.running).toBe(false);
  });
});

function contextFixture(
  handlers: Partial<AppServerContextConnectionHandlers> = {},
  options: { initialize?: Promise<void>; failCleanup?: boolean } = {},
) {
  let transport: FakeTransport;
  installAppServerTransport((_options, next) => {
    transport = next;
    return async (request) => {
      switch (request.method) {
        case "initialize":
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
  const connection = new AppServerContextConnection("codex", "/vault", TEST_INITIALIZE_PARAMS, {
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

function answerRequest(answer: string): AppServerContextConnectionLeaseHandlers["onServerRequest"] {
  return (_request, responder) => {
    responder.respond({ answers: { note: { answers: [answer] } } });
    return true;
  };
}

function leaseHandlers(overrides: Partial<AppServerContextConnectionLeaseHandlers> = {}) {
  return {
    onNotification: vi.fn(overrides.onNotification),
    onServerRequest: vi.fn(overrides.onServerRequest ?? (() => false)),
    onLog: vi.fn(overrides.onLog),
    onExit: vi.fn(overrides.onExit),
  };
}

async function connectedLeasePair(connection: AppServerContextConnection) {
  const firstHandlers = leaseHandlers();
  const secondHandlers = leaseHandlers();
  const first = connection.createLease();
  const second = connection.createLease();
  await first.connect(firstHandlers);
  await second.connect(secondHandlers);
  return { first, second, firstHandlers, secondHandlers };
}
