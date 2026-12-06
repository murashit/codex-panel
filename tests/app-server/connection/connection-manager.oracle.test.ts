import { differs, oracleProperty, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import { vi } from "vitest";
import type { AppServerClient } from "../../../src/app-server/connection/client";
import { ConnectionManager, StaleConnectionError } from "../../../src/app-server/connection/connection-manager";
import { commandApprovalRequestFixture } from "../../support/server-requests";
import { testClientFactory } from "./connection-manager.fixture";
import { expectedConnection } from "./connection-manager.model";
import { type FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

const events = fc.array(
  fc.record({
    kind: fc.constantFrom("connect", "ready", "fail", "exit", "disconnect", "notify", "request", "log"),
    slot: fc.nat(9),
    flush: fc.constantFrom("none", "microtask", "turn"),
  }),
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
        name: "notification after reconnection",
        history: [
          { kind: "connect", slot: 0, flush: "none" },
          { kind: "disconnect", slot: 0, flush: "none" },
          { kind: "connect", slot: 0, flush: "none" },
          { kind: "ready", slot: 1, flush: "turn" },
          { kind: "notify", slot: 0, flush: "none" },
          { kind: "notify", slot: 1, flush: "none" },
        ],
      },
      {
        name: "disconnect between initialization continuations",
        history: [
          { kind: "connect", slot: 0, flush: "none" },
          { kind: "ready", slot: 0, flush: "microtask" },
          { kind: "disconnect", slot: 0, flush: "turn" },
        ],
      },
    ],
  },
  model: expectedConnection,
  async driver(sequence, observe) {
    const transports: FakeTransport[] = [];
    const clients: AppServerClient[] = [];
    const outcomes: Promise<string>[] = [];
    const failures: unknown[] = [];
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
      const connecting = manager.connect(handlers);
      const expectedHome = `/tmp/connection-${clients.length}`;
      outcomes.push(
        connecting.then(
          (response) => {
            if (response.codexHome !== expectedHome) failures.push(response);
            return "connected";
          },
          (error: unknown) => {
            if (!(error instanceof Error)) failures.push(error);
            return error instanceof StaleConnectionError ? "stale" : "failed";
          },
        ),
      );
    }
    try {
      for (const event of sequence) {
        const transport = transports[event.slot % transports.length];
        const running = transport?.running ?? false;
        let countAfterFirst = transports.length;
        const observer = observers.get(event.kind);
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
        const deliveryDelta = (observer?.mock.calls.length ?? 0) - deliveriesBefore;
        // Allow shutdown both before client initialization continues and
        // between client initialization and the manager's continuation.
        if (event.flush === "microtask") await Promise.resolve();
        if (event.flush === "turn") await new Promise((resolve) => setImmediate(resolve));
        const runningCount = transports.filter((t) => t.running).length;
        observe("boundary", {
          kind: event.kind,
          addedByDuplicate,
          deliveryDelta,
          running,
          live: runningCount,
          current: manager.currentClient() === null ? "none" : manager.currentClient() === clients.at(-1) ? "latest" : "retired",
          failures: failures.length,
        });
      }
      manager.disconnect();
      observe("retired callers", await Promise.all(outcomes));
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
    observe("closed", [failures.length, transports.filter((t) => t.running).length]);
  },
  check: (_, trace, expected) => {
    const actual = trace.map((entry) => {
      if (entry.checkpoint === "retired callers") {
        const outcomes = entry.value as string[];
        return { checkpoint: entry.checkpoint, value: expected.staleCallers.map((caller) => outcomes[caller]) };
      }
      if (entry.checkpoint !== "boundary") return entry;
      const v = entry.value as {
        kind: string;
        running: boolean;
        live: number;
        current: string;
        deliveryDelta: number;
        addedByDuplicate: number;
        failures: number;
      };
      return {
        checkpoint: entry.checkpoint,
        value: {
          kind: v.kind,
          addedByDuplicate: v.addedByDuplicate,
          running: v.running,
          deliveryDelta: v.deliveryDelta,
          liveLimitExceeded: v.live > (v.kind === "disconnect" ? 0 : 1),
          retiredCurrent: v.current === "retired",
          failures: v.failures,
        },
      };
    });
    return differs("lifecycle", "generation", actual, expected.trace) ?? pass;
  },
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
      name: "obsolete initialization accepted",
      law: "generation",
      history: { fixed: "disconnect between initialization continuations" },
      corrupt: (trace) =>
        trace.map((entry) => (entry.checkpoint === "retired callers" ? { ...entry, value: ["stale", "connected"] } : entry)),
    },
  ],
});
