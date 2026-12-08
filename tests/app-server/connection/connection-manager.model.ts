// Two callers can wait on one transport. Mark retirement at the event boundary, since a late initialization
// or exit can otherwise settle the wrong callers.
import { differs, pass } from "@tanstack/oracles";
import * as fc from "fast-check";
import type { OracleDefinition } from "../../support/oracle-definition";

const law = {
  statement:
    "Connect callers share one generation. Only its running transport can deliver, a retired initialization cannot succeed, and reconnection survives old exits.",
  authority: "docs/design.md — retired runtime context",
  limits: "Up to sixty events with immediate, microtask and whole-turn boundaries.",
};

export type ConnectionEvent =
  | { kind: "connect" | "disconnect" | "notify" | "request" | "log" | "exit" | "transport error" | "exit during opening"; slot: number }
  | { kind: "ready" | "fail"; slot: number; retire: "immediately" | "microtask" | "next microtask" | "never"; join?: boolean };

export function expectedConnection(events: ConnectionEvent[]) {
  let generation = 0;
  let phase: "idle" | "starting" | "connected" = "idle";
  const callers: (string | null)[] = [];
  const settle = (result: string) => {
    for (let i = 0; i < callers.length; i++) if (callers[i] === null) callers[i] = result;
  };
  const boundaries = events.map((event) => {
    const running = phase !== "idle" && event.slot % generation === generation - 1;
    const requestInterrupted = running && phase === "connected" && (event.kind === "transport error" || event.kind === "exit");
    const joining = event.kind === "ready" && event.join;
    const deliveryDelta = Number(requestInterrupted || (running && (joining || ["notify", "request", "log"].includes(event.kind))));
    if (event.kind === "connect" || joining) {
      if (phase === "idle") {
        generation++;
        phase = "starting";
      }
      const connected = phase === "connected" && !(joining && event.retire !== "never");
      const result = connected ? `/tmp/connection-${generation}` : null;
      callers.push(result);
      if (!joining) callers.push(result);
    }
    if (
      (running && phase === "starting" && event.kind === "exit during opening") ||
      event.kind === "disconnect" ||
      ("retire" in event && event.retire !== "never")
    ) {
      settle("stale");
      phase = "idle";
    } else if (running && (event.kind === "exit" || event.kind === "transport error")) {
      settle("failed");
      phase = "idle";
    } else if (running && phase === "starting" && (event.kind === "ready" || event.kind === "fail")) {
      settle(event.kind === "ready" ? `/tmp/connection-${generation}` : "failed");
      phase = event.kind === "ready" ? "connected" : "idle";
    }
    return {
      checkpoint: "boundary",
      value: {
        generation,
        running,
        deliveryDelta,
        interruptedRequest: requestInterrupted ? (event.kind === "exit" ? "process exited" : "transport failed") : null,
        addedByDuplicate: 0,
        live: Number(phase !== "idle"),
        current: phase === "connected" ? "latest" : "none",
      },
    };
  });
  settle("stale");
  return [
    ...boundaries,
    { checkpoint: "callers", value: callers },
    {
      checkpoint: "recovered",
      value: [
        { codexHome: "/tmp/recovered", platformFamily: "unix", platformOs: "linux", userAgent: "panel-runtime" },
        true,
        true,
        true,
        true,
        0,
      ],
    },
    { checkpoint: "closed during delivery", value: { handled: true, logsAfterClose: 0 } },
    { checkpoint: "closed", value: 0 },
  ];
}

const slot = fc.nat(9);

const events: fc.Arbitrary<ConnectionEvent[]> = fc.array(
  fc.oneof(
    fc.record({
      kind: fc.constantFrom("connect", "disconnect", "exit", "transport error", "notify", "request", "log", "exit during opening"),
      slot,
    }),
    fc.record({ kind: fc.constant("ready"), slot, retire: fc.constantFrom("never", "immediately", "microtask"), join: fc.boolean() }),
    fc.record({ kind: fc.constant("fail"), slot, retire: fc.constantFrom("never", "immediately", "microtask", "next microtask") }),
  ),
  { maxLength: 60, size: "max" },
);

export const definition = {
  id: "connection.transport-generation",
  law,
  histories: {
    arbitrary: events,
    states: ["joined caller retired during initialization"],
    constructed: [
      {
        name: "joined caller retired during initialization",
        enters: ["joined caller retired during initialization"],
        build: (history) => [
          { kind: "connect", slot: 0 },
          { kind: "ready", slot: 0, retire: "microtask", join: true },
          ...history.slice(0, 58),
        ],
      },
    ],
    runs: 200,
    fixedSeeds: [569],
    fixed: [
      {
        name: "process exits between initialization reply and connection delivery",
        history: [
          { kind: "connect", slot: 0 },
          { kind: "exit during opening", slot: 0 },
          { kind: "connect", slot: 1 },
          { kind: "ready", slot: 1, retire: "never", join: false },
        ],
      },
      {
        name: "connection retired while its initialization error is propagating",
        history: [
          { kind: "connect", slot: 0 },
          { kind: "fail", slot: 0, retire: "next microtask" },
        ],
      },
      {
        name: "notification and joining caller before retirement",
        history: [
          { kind: "connect", slot: 0 },
          { kind: "ready", slot: 0, retire: "microtask", join: true },
        ],
      },
      {
        name: "transport fails a pending request before exit and a new connection survives its late exit",
        history: [
          { kind: "connect", slot: 0 },
          { kind: "ready", slot: 0, retire: "never", join: false },
          { kind: "transport error", slot: 0 },
          { kind: "connect", slot: 0 },
          { kind: "ready", slot: 1, retire: "never", join: false },
          { kind: "exit", slot: 0 },
        ],
      },
      {
        name: "an initialized process exits during a request and the next connection accepts work",
        history: [
          { kind: "connect", slot: 0 },
          { kind: "ready", slot: 0, retire: "never", join: false },
          { kind: "exit", slot: 0 },
          { kind: "connect", slot: 0 },
          { kind: "ready", slot: 1, retire: "never", join: false },
          { kind: "exit", slot: 0 },
          { kind: "notify", slot: 1 },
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
  reached: (history) =>
    history[0]?.kind === "connect" && history[1]?.kind === "ready" && history[1].join && history[1].retire === "microtask"
      ? ["joined caller retired during initialization"]
      : [],
  model: expectedConnection,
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
} satisfies OracleDefinition<ConnectionEvent[]>;
