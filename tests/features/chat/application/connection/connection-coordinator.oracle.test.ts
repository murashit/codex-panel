import { oracleProperty } from "@tanstack/oracles";
import { deferred } from "../../../../support/async";
import { type ChatConnectionPort, createCoordinatorHarness } from "./connection-coordinator.fixture";
import { definition } from "./connection-coordinator.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/application/connection/connection-coordinator.ts"],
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
});
