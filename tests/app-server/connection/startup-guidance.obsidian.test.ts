// @vitest-environment jsdom
import { expect, it, vi } from "vitest";
import { chatHost, chatView, setupViewConnectionHarness } from "../../features/chat/host/view-connection-harness";
import { deferred } from "../../support/async";
import { contextFixture } from "./context-connection.fixture";
import { deliverProcessExit } from "./fake-transport";

setupViewConnectionHarness();
it.each([
  ["Error: authentication requirements do not permit any usable login method", "sign-in"],
  ["Error: authentication requirements do not permit any usable login method: private detail", "reconnect"],
  ["Error: windows.require_mxc = true requires MXC to be selected on this Windows host", "sandbox"],
  ['Error: approval_policy = "untrusted" is no longer supported; remove this setting', "approval policy"],
] as const)("guides the reader after the startup diagnostic %s", async (diagnostic, action) => {
  const handshake = deferred<void>();
  const server = contextFixture({}, { initialize: handshake.promise });
  const view = await chatView({ host: { ...chatHost(), appServerConnection: server.connection } });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await view.onOpen();
    const connecting = view.surface.connect();
    await new Promise<void>((resolve) => setImmediate(resolve));
    server.transport?.emitLog(diagnostic);
    deliverProcessExit(server.transport, 1);
    await vi.runAllTimersAsync();
    await connecting;
    await new Promise<void>((resolve) => setImmediate(resolve));
    const advice = [...view.containerEl.querySelectorAll(".codex-panel__stream-item--system")].map((row) => row.textContent).join("\n");
    const setting = ["sign-in", "sandbox", "approval policy"].find((setting) => advice.toLowerCase().includes(setting));
    const shown = /configuration/i.test(advice) && setting ? setting : /\/reconnect\b/u.test(advice) ? "reconnect" : "missing advice";
    expect(shown).toBe(action);
  } finally {
    handshake.resolve();
    await view.onClose();
    server.connection.dispose();
    vi.useRealTimers();
    vi.restoreAllMocks();
  }
});
