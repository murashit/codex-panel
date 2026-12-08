// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { chatHost, chatView, setupViewConnectionHarness } from "../../features/chat/host/view-connection-harness";
import { deferred } from "../../support/async";
import { contextFixture } from "./context-connection.fixture";
import { deliverProcessExit } from "./fake-transport";
import { definition } from "./startup-guidance.model";

setupViewConnectionHarness();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/connection/startup-error.ts#startupDiagnostic",
    "src/app-server/connection/startup-error.ts#startupExitError",
    "src/app-server/connection/client.ts#AppServerClient.connect",
    "src/features/chat/application/connection/connection-coordinator.ts#initializeConnection",
  ],
  async driver(cause, observe) {
    const handshake = deferred<void>();
    const server = contextFixture({}, { initialize: handshake.promise });
    const view = await chatView({ host: { ...chatHost(), appServerConnection: server.connection } });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      await view.onOpen();
      const connecting = view.surface.connect();
      await new Promise<void>((resolve) => setImmediate(resolve));
      const signIn = "Error: authentication requirements do not permit any usable login method";
      server.transport?.emitLog(
        {
          "no permitted login": signIn,
          "unrecognized startup failure": signIn + ": private detail",
          "required Windows sandbox": "Error: windows.require_mxc = true requires MXC to be selected on this Windows host",
          "obsolete approval policy": 'Error: approval_policy = "untrusted" is no longer supported; remove this setting',
        }[cause],
      );
      deliverProcessExit(server.transport, 1);
      await vi.runAllTimersAsync();
      await connecting;
      await new Promise<void>((resolve) => setImmediate(resolve));
      const advice = [...view.containerEl.querySelectorAll(".codex-panel__stream-item--system")].map((row) => row.textContent).join("\n");
      const setting = ["sign-in", "sandbox", "approval policy"].find((setting) => advice.toLowerCase().includes(setting));
      observe(
        "recovery advice",
        /configuration/i.test(advice) && setting ? setting : /\/reconnect\b/u.test(advice) ? "reconnect" : "missing advice",
      );
    } finally {
      handshake.resolve();
      await view.onClose();
      server.connection.dispose();
      vi.useRealTimers();
      vi.restoreAllMocks();
    }
  },
});
