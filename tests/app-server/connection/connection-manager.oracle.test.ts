import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { AppServerClient } from "../../../src/app-server/connection/client";
import { ConnectionManager, StaleConnectionError } from "../../../src/app-server/connection/connection-manager";
import { commandApprovalRequestFixture } from "../../support/server-requests";
import { testClientFactory } from "./connection-manager.fixture";
import { definition } from "./connection-manager.model";
import { deliverProcessExit, type FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/connection/connection-manager.ts",
    "src/app-server/connection/client.ts",
    "src/app-server/connection/json-rpc-client.ts#JsonRpcClient.notify",
  ],
  async driver(sequence, observe) {
    const transports: FakeTransport[] = [];
    const clients: AppServerClient[] = [];
    const outcomes: Promise<string>[] = [];
    const handlers = {
      onNotification: vi.fn(),
      onServerRequest: vi.fn(),
      onLog: vi.fn(),
      onExit: vi.fn(),
    };
    const observers = new Map([
      ["notify", handlers.onNotification],
      ["request", handlers.onServerRequest],
      ["log", handlers.onLog],
      ["exit", handlers.onExit],
      ["transport error", handlers.onExit],
    ]);
    const factory = testClientFactory({ requestTimeoutMs: 60_000, onTransport: (next) => transports.push(next) });
    const manager = new ConnectionManager({ codexPath: "/bin/codex", cwd: "/vault" }, TEST_INITIALIZE_PARAMS, (...args) => {
      const client = factory(...args);
      clients.push(client);
      return client;
    });
    const initialized = new Set<FakeTransport>();
    function replyToInitialize(transport: FakeTransport | undefined, response: unknown) {
      if (!transport || initialized.has(transport)) return;
      initialized.add(transport);
      transport.emitLine(response);
    }
    function connect(): void {
      outcomes.push(
        manager.connect(handlers).then(
          (response) => response.codexHome,
          (error: unknown) => (error instanceof StaleConnectionError ? "stale" : error instanceof Error ? "failed" : "invalid rejection"),
        ),
      );
    }
    // Advance the real RPC deadline on a virtual clock after the last transport
    // event. A missing reply is then a caller outcome instead of a minute of idle time.
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    vi.stubGlobal("window", globalThis);
    try {
      for (const event of sequence) {
        const transport = transports[event.slot % transports.length];
        const running = transport?.running ?? false;
        let interruptedRequest: string | null = null;
        let countAfterFirst = transports.length;
        const joining = event.kind === "ready" && event.join;
        const observer = observers.get(joining ? "notify" : event.kind);
        const deliveriesBefore = observer?.mock.calls.length ?? 0;
        switch (event.kind) {
          case "connect": {
            connect();
            countAfterFirst = transports.length;
            connect();
            break;
          }
          case "ready":
            if (transport)
              replyToInitialize(transport, { id: 1, result: { codexHome: `/tmp/connection-${transports.indexOf(transport) + 1}` } });
            break;
          case "fail":
            replyToInitialize(transport, { id: 1, error: { code: -32603, message: "Generated initialization failure" } });
            break;
          case "exit during opening":
            if (transport === transports.at(-1) && running && !manager.currentClient()) {
              replyToInitialize(transport, { id: 1, result: { codexHome: "/tmp/exiting" } });
              await Promise.resolve();
              deliverProcessExit(transport, 17);
            }
            break;
          case "exit":
          case "transport error": {
            if (transport && running && manager.currentClient() === clients[transports.indexOf(transport)]) {
              interruptedRequest = "pending";
              void manager
                .currentClient()
                ?.request("model/list", { includeHidden: false, limit: 100 })
                .then(
                  () => {
                    interruptedRequest = "received models";
                  },
                  (error: unknown) => {
                    interruptedRequest =
                      error instanceof Error ? (/exited.*17/u.test(error.message) ? "process exited" : error.message) : "invalid rejection";
                  },
                );
            }
            if (event.kind === "exit") deliverProcessExit(transport, 17);
            else transport?.emitError(new Error("transport failed"));
            break;
          }
          case "disconnect":
            manager.disconnect();
            break;
          case "notify": {
            transport?.emitLine({ method: "thread/name/updated", params: { threadId: "thread", threadName: "Generated" } });
            break;
          }
          case "request": {
            transport?.emitLine(commandApprovalRequestFixture(46));
            break;
          }
          case "log": {
            transport?.emitLog("generated log");
            break;
          }
        }
        const addedByDuplicate = transports.length - countAfterFirst;
        if ("retire" in event && (event.retire === "microtask" || event.retire === "next microtask")) await Promise.resolve();
        if ("retire" in event && event.retire === "next microtask") await Promise.resolve();
        if (joining) {
          transport?.emitLine({ method: "thread/name/updated", params: { threadId: "thread", threadName: "Generated" } });
          connect();
        }
        const deliveryDelta = (observer?.mock.calls.length ?? 0) - deliveriesBefore;
        if ("retire" in event && event.retire !== "never") manager.disconnect();
        await new Promise((resolve) => setImmediate(resolve));
        const runningCount = transports.filter((t) => t.running).length;
        observe("boundary", {
          generation: transports.length,
          addedByDuplicate,
          deliveryDelta,
          interruptedRequest,
          running,
          live: runningCount,
          current: manager.currentClient() === null ? "none" : manager.currentClient() === clients.at(-1) ? "latest" : "retired",
        });
      }
      manager.disconnect();
      await vi.advanceTimersByTimeAsync(60_000);
      observe("callers", await Promise.all(outcomes));
      const reconnecting = manager.connect(handlers);
      const transport = transports.at(-1);
      const handshake = transport?.sent.find((message) => "method" in message && message.method === "initialize");
      if (handshake && "id" in handshake)
        transport?.emitLine({
          id: handshake.id,
          result: { codexHome: "/tmp/recovered", platformFamily: "unix", platformOs: "linux", userAgent: "panel-runtime" },
        });
      const recoveredResponse = reconnecting.then(
        (reply) => reply,
        () => null,
      );
      await vi.advanceTimersByTimeAsync(60_000);
      const response = await recoveredResponse;
      const recovered = manager.currentClient();
      const latest = recovered === clients.at(-1);
      const exits = handlers.onExit.mock.calls.length;
      for (const retired of transports.slice(0, -1)) deliverProcessExit(retired);
      observe("recovered", [
        response,
        transport?.sent.some((message) => "method" in message && message.method === "initialized"),
        latest,
        manager.currentClient() === recovered,
        transport?.running,
        handlers.onExit.mock.calls.length - exits,
      ]);
      // A panel can close while handling the final event from its process. A diagnostic
      // produced by that handler still belongs to the closed generation.
      handlers.onNotification.mockImplementationOnce(() => {
        manager.disconnect();
        throw new Error("panel closed while handling a notification");
      });
      const originalLogs = handlers.onLog.mock.calls.length;
      let delivered = true;
      try {
        transport?.emitLine({ method: "thread/name/updated", params: { threadId: "closing", threadName: "Archived" } });
      } catch {
        delivered = false;
      }
      observe("closed during delivery", {
        handled: delivered && manager.currentClient() === null,
        logsAfterClose: handlers.onLog.mock.calls.length - originalLogs,
      });
    } finally {
      manager.disconnect();
      for (const client of clients) client.disconnect();
      await vi.advanceTimersByTimeAsync(60_000);
      vi.unstubAllGlobals();
      vi.useRealTimers();
      await Promise.all(outcomes);
    }
    observe("closed", transports.filter((t) => t.running).length);
  },
});
