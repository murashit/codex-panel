import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { deferred } from "../../../../support/async";
import { type ChatConnectionPort, createCoordinatorHarness } from "./connection-coordinator.fixture";
import { expectedHistory } from "./connection-coordinator.model";

oracleProperty({
  id: "connection.context-generation",
  owns: ["src/features/chat/application/connection/connection-coordinator.ts"],
  law: {
    statement: "An initialization retired by invalidation cannot publish metadata over its successor.",
    authority: "Runtime context ownership in docs/design.md",
    limits: "Both reply orders for two contexts.",
  },
  histories: [true, false],
  model: expectedHistory,
  async driver(history, observe) {
    const { coordinator, connect, setConnected, sessionActor } = createCoordinatorHarness();
    const obsolete = deferred<Awaited<ReturnType<ChatConnectionPort["connect"]>>>();
    const current = deferred<Awaited<ReturnType<ChatConnectionPort["connect"]>>>();
    connect.mockImplementationOnce(() => obsolete.promise).mockImplementationOnce(() => current.promise);

    const first = coordinator.ensureConnected();
    coordinator.invalidate();
    const second = coordinator.ensureConnected();
    setConnected(true);

    const replies = history
      ? ([
          [current, second, "current"],
          [obsolete, first, "obsolete"],
        ] as const)
      : ([
          [obsolete, first, "obsolete"],
          [current, second, "current"],
        ] as const);
    for (const [gate, done, home] of replies) {
      gate.resolve({ codexHome: `/${home}`, platformFamily: "unix", platformOs: "macos", userAgent: "test" });
      await done;
      observe(home, [connect.mock.calls.length, sessionActor.getSnapshot().context.connection.initializeResponse?.codexHome ?? null]);
    }
    sessionActor.stop();
  },
  check: (_, trace, expected) => differs("trace", "connection.context-generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired context replaces metadata",
      law: "connection.context-generation",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((e) => (e.checkpoint === "obsolete" ? { ...e, value: [2, "/obsolete"] } : e)),
    },
  ],
});
