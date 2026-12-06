import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import type { AppServerClient } from "../../../src/app-server/connection/client";
import { ConnectionManager, StaleConnectionError } from "../../../src/app-server/connection/connection-manager";
import { commandApprovalRequestFixture } from "../../support/server-requests";
import { testClientFactory } from "./connection-manager.fixture";
import { type ConnectionEvent, expectedConnection } from "./connection-manager.model";
import { type FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

const slot = fc.nat(9);
const events: fc.Arbitrary<ConnectionEvent[]> = fc.array(
  fc.oneof(
    fc.record({ kind: fc.constantFrom("connect", "disconnect", "exit", "notify", "request", "log"), slot }),
    fc.record({ kind: fc.constant("ready"), slot, retire: fc.constantFrom("never", "immediately", "microtask"), join: fc.boolean() }),
    fc.record({ kind: fc.constant("fail"), slot, retire: fc.constantFrom("never", "immediately", "microtask") }),
  ),
  { maxLength: 60, size: "max" },
);

oracleProperty({
  id: "connection.transport-generation",
  owns: ["src/app-server/connection/connection-manager.ts", "src/app-server/connection/client.ts"],
  law: {
    statement:
      "Connect callers share one generation. Only its running transport can deliver, a retired initialization cannot succeed, and reconnection survives old exits.",
    authority: "docs/design.md — retired runtime context",
    limits: "Up to sixty events with immediate, microtask and whole-turn boundaries.",
  },
  histories: {
    arbitrary: events,
    runs: 200,
    fixedSeeds: [569],
    fixed: [
      {
        name: "notification and joining caller before retirement",
        history: [
          { kind: "connect", slot: 0 },
          { kind: "ready", slot: 0, retire: "microtask", join: true },
        ],
      },
      {
        name: "shared initialization failure",
        history: [
          { kind: "connect", slot: 0 },
          { kind: "fail", slot: 0, retire: "never" },
        ],
      },
      {
        name: "notification after reconnection",
        history: [
          { kind: "connect", slot: 0 },
          { kind: "disconnect", slot: 0 },
          { kind: "connect", slot: 0 },
          { kind: "ready", slot: 1, retire: "never", join: false },
          { kind: "notify", slot: 0 },
          { kind: "notify", slot: 1 },
        ],
      },
      {
        name: "disconnect between initialization continuations",
        history: [
          { kind: "connect", slot: 0 },
          { kind: "ready", slot: 0, retire: "microtask", join: false },
        ],
      },
    ],
  },
  model: expectedConnection,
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
  check: (_, trace, expected) => differs("lifecycle", "generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "active generation stopped and its notification lost",
      law: "generation",
      history: { fixed: "notification after reconnection" },
      corrupt: (trace) =>
        trace.map((entry, index) =>
          index === 5 ? { ...entry, value: { ...(entry.value as object), running: false, deliveryDelta: 0 } } : entry,
        ),
    },
    {
      name: "only the first caller receives the successful initialization",
      law: "generation",
      history: { fixed: "notification after reconnection" },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "callers" && Array.isArray(entry.value)
            ? { ...entry, value: [...entry.value.slice(0, -1), "failed"] }
            : entry,
        ),
    },
    {
      name: "obsolete initialization accepted",
      law: "generation",
      history: { fixed: "disconnect between initialization continuations" },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "callers" ? { ...entry, value: ["stale", "connected"] } : entry)),
    },
  ],
});
