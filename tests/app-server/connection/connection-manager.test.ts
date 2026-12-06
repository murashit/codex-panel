import { describe, expect, it, vi } from "vitest";
import {
  ConnectionManager,
  type ConnectionManagerHandlers,
  StaleConnectionError,
} from "../../../src/app-server/connection/connection-manager";
import type { ServerNotification } from "../../../src/app-server/connection/rpc-messages";
import { commandApprovalRequestFixture } from "../../support/server-requests";
import { testClientFactory } from "./connection-manager.fixture";
import { type FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

describe("ConnectionManager", () => {
  it("shares an in-flight connection attempt", async () => {
    const fixture = managerFixture();

    const first = fixture.connect();
    const second = fixture.connect();
    fixture.transport.emitLine({ id: 1, result: { codexHome: "/tmp/codex" } });

    await expect(first).resolves.toMatchObject({ codexHome: "/tmp/codex" });
    await expect(second).resolves.toMatchObject({ codexHome: "/tmp/codex" });
    expect(fixture.transport.sent).toHaveLength(2);
    expect(fixture.manager.currentClient()?.isConnected()).toBe(true);
  });

  it("delivers inbound events from the active connection", async () => {
    const onNotification = vi.fn();
    const fixture = managerFixture();

    const connecting = fixture.connect({
      onNotification,
      onServerRequest: (_request, responder) => responder.respond({ decision: "decline" }),
    });
    fixture.transport.emitLine({ id: 1, result: { codexHome: "/tmp/codex-a" } });
    await connecting;
    const notification = {
      method: "thread/name/updated",
      params: { threadId: "thread-a", threadName: "A" },
    } satisfies Extract<ServerNotification, { method: "thread/name/updated" }>;

    fixture.transport.emitLine(notification);

    expect(onNotification).toHaveBeenCalledWith(notification);
    fixture.transport.emitLine(commandApprovalRequestFixture(46));
    expect(fixture.transport.sent.at(-1)).toEqual({ id: 46, result: { decision: "decline" } });
  });

  it("reports an exit from a connected client", async () => {
    const fixture = managerFixture();
    const onExit = vi.fn();
    const connecting = fixture.connect({ onExit });
    fixture.transport.emitLine({ id: 1, result: { codexHome: "/tmp/codex" } });
    await connecting;
    fixture.transport.emitExit();
    expect(fixture.manager.currentClient()).toBeNull();
    expect(onExit).toHaveBeenCalledOnce();
  });

  it("allows another connection after the transport exits during initialization", async () => {
    const fixture = managerFixture();
    const onExit = vi.fn();
    const connecting = fixture.connect({ onExit });
    fixture.transport.emitExit();
    await expect(connecting).rejects.toThrow("Codex stopped before the connection was ready.");
    expect(fixture.manager.currentClient()).toBeNull();
    expect(onExit).not.toHaveBeenCalled();

    const retry = fixture.connect();
    fixture.transport.emitLine({ id: 1, result: { codexHome: "/tmp/retry" } });
    await expect(retry).resolves.toMatchObject({ codexHome: "/tmp/retry" });
    expect(fixture.manager.currentClient()?.isConnected()).toBe(true);
  });

  it("marks initialization completed after disconnect as stale", async () => {
    const onExit = vi.fn();
    const fixture = managerFixture();

    const connecting = fixture.connect({ onExit });
    fixture.manager.disconnect();
    expect(fixture.transport.running).toBe(false);
    fixture.transport.emitLine({ id: 1, result: { codexHome: "/tmp/codex" } });

    await expect(connecting).rejects.toBeInstanceOf(StaleConnectionError);
    expect(onExit).not.toHaveBeenCalled();
    expect(fixture.manager.currentClient()).toBeNull();
  });

  it("stops the transport when disconnecting an initialized client", async () => {
    const fixture = managerFixture();
    const connecting = fixture.connect();
    fixture.transport.emitLine({ id: 1, result: { codexHome: "/tmp/codex" } });
    await connecting;
    expect(fixture.transport.running).toBe(true);

    fixture.manager.disconnect();

    expect(fixture.transport.running).toBe(false);
    expect(fixture.manager.currentClient()).toBeNull();
  });
});

function silentConnectionHandlers(): ConnectionManagerHandlers {
  return {
    onNotification: () => undefined,
    onServerRequest: () => undefined,
    onLog: () => undefined,
    onExit: () => undefined,
  };
}

function managerFixture() {
  let transport: FakeTransport;
  const manager = new ConnectionManager(
    { codexPath: "/bin/codex", cwd: "/vault" },
    TEST_INITIALIZE_PARAMS,
    testClientFactory({
      onTransport: (next) => {
        transport = next;
      },
    }),
  );
  return {
    manager,
    get transport() {
      return transport;
    },
    connect: (handlers: Partial<ConnectionManagerHandlers> = {}) => manager.connect({ ...silentConnectionHandlers(), ...handlers }),
  };
}
