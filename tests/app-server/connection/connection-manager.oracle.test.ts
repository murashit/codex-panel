import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { AppServerClient } from "../../../src/app-server/connection/client";
import { ConnectionManager, StaleConnectionError } from "../../../src/app-server/connection/connection-manager";
import { commandApprovalRequestFixture } from "../../support/server-requests";
import { testClientFactory } from "./connection-manager.fixture";
import { definition } from "./connection-manager.model";
import { type FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

oracleProperty({
  ...definition,
  owns: ["src/app-server/connection/connection-manager.ts", "src/app-server/connection/client.ts"],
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
    ]);
    const factory = testClientFactory({ requestTimeoutMs: 60_000, onTransport: (next) => transports.push(next) });
    const manager = new ConnectionManager({ codexPath: "/bin/codex", cwd: "/vault" }, TEST_INITIALIZE_PARAMS, (...args) => {
      const client = factory(...args);
      clients.push(client);
      return client;
    });
    function connect(): void {
      outcomes.push(
        manager.connect(handlers).then(
          (response) => response.codexHome,
          (error: unknown) => (error instanceof StaleConnectionError ? "stale" : error instanceof Error ? "failed" : "invalid rejection"),
        ),
      );
    }
    try {
      for (const event of sequence) {
        const transport = transports[event.slot % transports.length];
        const running = transport?.running ?? false;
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
            transport?.emitLine({ id: 1, result: { codexHome: `/tmp/connection-${transports.indexOf(transport) + 1}` } });
            break;
          case "fail":
            transport?.emitLine({ id: 1, error: { code: -32603, message: "Generated initialization failure" } });
            break;
          case "exit":
            transport?.emitExit();
            break;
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
        if ("retire" in event && event.retire === "microtask") await Promise.resolve();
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
          running,
          live: runningCount,
          current: manager.currentClient() === null ? "none" : manager.currentClient() === clients.at(-1) ? "latest" : "retired",
        });
      }
      manager.disconnect();
      observe("callers", await Promise.all(outcomes));
      const reconnecting = manager.connect(handlers);
      const transport = transports.at(-1);
      transport?.emitLine({ id: 1, result: { codexHome: "/tmp/recovered" } });
      const home = (await reconnecting).codexHome;
      const recovered = manager.currentClient();
      const latest = recovered === clients.at(-1);
      const exits = handlers.onExit.mock.calls.length;
      for (const retired of transports.slice(0, -1)) retired.emitExit();
      observe("recovered", [
        home,
        latest,
        manager.currentClient() === recovered,
        transport?.running,
        handlers.onExit.mock.calls.length - exits,
      ]);
    } finally {
      manager.disconnect();
      for (const client of clients) client.disconnect();
      await Promise.all(outcomes);
    }
    observe("closed", transports.filter((t) => t.running).length);
  },
});
