/**
 * Only the current connection may publish its status and metadata after initialization.
 *
 * ```ts
 * coordinator.invalidate() // → a late failure from the retired attempt cannot replace the new status
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { deferred } from "../../../../support/async";
import { type ChatConnectionPort, createCoordinatorHarness } from "./connection-coordinator.fixture";
import { definition } from "./connection-coordinator.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/chat/application/connection/connection-coordinator.ts"],
  async driver({ currentFirst, currentFails, obsoleteFails }, observe) {
    const { coordinator, connect, setConnected, sessionActor, host } = createCoordinatorHarness();
    const obsolete = deferred<Awaited<ReturnType<ChatConnectionPort["connect"]>>>();
    const current = deferred<Awaited<ReturnType<ChatConnectionPort["connect"]>>>();
    connect.mockImplementationOnce(() => obsolete.promise).mockImplementationOnce(() => current.promise);

    let status: string | undefined;
    vi.mocked(host.setStatus).mockImplementation((_text, phase) => {
      status = phase?.kind;
    });
    const first = coordinator.ensureConnected();
    coordinator.invalidate();
    const second = coordinator.ensureConnected();
    setConnected(true);

    const replies = currentFirst
      ? ([
          [current, second, "current"],
          [obsolete, first, "obsolete"],
        ] as const)
      : ([
          [obsolete, first, "obsolete"],
          [current, second, "current"],
        ] as const);
    for (const [gate, done, home] of replies) {
      if (home === "current" ? currentFails : obsoleteFails) gate.reject(new Error(`${home} connection failed`));
      else gate.resolve({ codexHome: `/${home}`, platformFamily: "unix", platformOs: "macos", userAgent: "test" });
      await done;
      observe(home, { home: sessionActor.getSnapshot().context.connection.initializeResponse?.codexHome ?? null, status });
    }
    sessionActor.stop();
  },
});
