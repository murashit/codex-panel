import { describe, expect, it, vi } from "vitest";

import type { AppServerClient, AppServerServerRequestResponder } from "../../../src/app-server/connection/client";
import type { ConnectionManagerHandlers } from "../../../src/app-server/connection/connection-manager";
import {
  AppServerContextConnection,
  type AppServerContextConnectionLeaseHandlers,
} from "../../../src/app-server/connection/context-connection";
import type { ServerNotification } from "../../../src/app-server/connection/rpc-messages";
import type { ServerInitialization } from "../../../src/domain/runtime/metadata";
import type { InitializeParams } from "../../../src/generated/app-server/InitializeParams";
import { waitForAsyncWork } from "../../support/async";
import { userInputRequestFixture } from "../../support/server-requests";

const INITIALIZE_PARAMS = {
  clientInfo: { name: "test", title: "Test", version: "0" },
  capabilities: { experimentalApi: true, requestAttestation: false },
} satisfies InitializeParams;

const INITIALIZATION: ServerInitialization = {
  codexHome: "/tmp/codex",
  platformFamily: "unix",
  platformOs: "macos",
  userAgent: "test",
};

describe("AppServerContextConnection", () => {
  it("fans unconsumed notifications out to connected panel leases", async () => {
    const manager = managerFixture();
    const onContextNotification = vi.fn(() => false);
    const connection = contextConnection(manager, onContextNotification);
    const first = leaseHandlers();
    const second = leaseHandlers();
    await connection.createLease().connect(first);
    await connection.createLease().connect(second);
    const notification = {
      method: "thread/name/updated",
      params: { threadId: "thread", threadName: "Renamed" },
    } satisfies Extract<ServerNotification, { method: "thread/name/updated" }>;

    manager.handlers?.onNotification(notification);

    expect(first.onNotification).toHaveBeenCalledWith(notification);
    expect(second.onNotification).toHaveBeenCalledWith(notification);
    expect(onContextNotification).toHaveBeenCalledExactlyOnceWith(notification);
  });

  it("does not fan context-owned lifecycle notifications out to panel leases", async () => {
    const manager = managerFixture();
    const onContextNotification = vi.fn(() => true);
    const connection = contextConnection(manager, onContextNotification);
    const panel = leaseHandlers();
    await connection.createLease().connect(panel);
    const notification = {
      method: "thread/archived",
      params: { threadId: "thread" },
    } satisfies Extract<ServerNotification, { method: "thread/archived" }>;

    manager.handlers?.onNotification(notification);

    expect(onContextNotification).toHaveBeenCalledWith(notification);
    expect(panel.onNotification).not.toHaveBeenCalled();
  });

  it("delivers inbound messages to a lease while its shared connect is settling", async () => {
    const manager = managerFixture();
    const connection = contextConnection(manager);
    const handlers = leaseHandlers({ onServerRequest: vi.fn(() => true) });

    const connecting = connection.createLease().connect(handlers);
    const notification = {
      method: "thread/archived",
      params: { threadId: "descendant" },
    } satisfies Extract<ServerNotification, { method: "thread/archived" }>;
    const request = userInputRequestFixture(1, { isBlocking: true });
    const responder = responderFixture();
    manager.handlers?.onNotification(notification);
    manager.handlers?.onServerRequest(request, responder);

    expect(handlers.onNotification).toHaveBeenCalledWith(notification);
    expect(handlers.onServerRequest).toHaveBeenCalledWith(request, responder);
    expect(responder.reject).not.toHaveBeenCalled();
    await connecting;
  });

  it("gives each server request to only the first panel that claims its scope", async () => {
    const manager = managerFixture();
    const connection = contextConnection(manager);
    const inactive = leaseHandlers({ onServerRequest: vi.fn(() => false) });
    const owner = leaseHandlers({ onServerRequest: vi.fn(() => true) });
    const other = leaseHandlers({ onServerRequest: vi.fn(() => true) });
    await connection.createLease().connect(inactive);
    await connection.createLease().connect(owner);
    await connection.createLease().connect(other);
    const request = userInputRequestFixture(1, { isBlocking: true });
    const responder = responderFixture();

    manager.handlers?.onServerRequest(request, responder);

    expect(inactive.onServerRequest).toHaveBeenCalledWith(request, responder);
    expect(owner.onServerRequest).toHaveBeenCalledWith(request, responder);
    expect(other.onServerRequest).not.toHaveBeenCalled();
    expect(responder.reject).not.toHaveBeenCalled();
  });

  it("expires every lease before invoking the first process-exit callback", async () => {
    const manager = managerFixture();
    const onContextExit = vi.fn();
    const connection = contextConnection(
      manager,
      vi.fn(() => false),
      onContextExit,
    );
    const first = connection.createLease();
    const second = connection.createLease();
    const firstHandlers = leaseHandlers({
      onExit: vi.fn(() => {
        expect(onContextExit).toHaveBeenCalledOnce();
        expect(first.currentClient()).toBeNull();
        expect(first.isConnected()).toBe(false);
        expect(second.currentClient()).toBeNull();
        expect(second.isConnected()).toBe(false);
      }),
    });
    const secondHandlers = leaseHandlers();
    await first.connect(firstHandlers);
    await second.connect(secondHandlers);

    manager.handlers?.onExit();

    expect(firstHandlers.onExit).toHaveBeenCalledOnce();
    expect(secondHandlers.onExit).toHaveBeenCalledOnce();
  });

  it("does not reactivate exited panel leases when a context operation reconnects the process", async () => {
    const manager = managerFixture();
    const connection = contextConnection(manager);
    const { first, second, firstHandlers, secondHandlers } = await connectedLeasePair(connection);
    manager.exit();

    await connection.withClient(async (client) => client);
    const responder = responderFixture();
    manager.handlers?.onNotification(threadNameNotification());
    manager.handlers?.onServerRequest(userInputRequestFixture(1, { isBlocking: true }), responder);

    expect(first.currentClient()).toBeNull();
    expect(second.currentClient()).toBeNull();
    expect(firstHandlers.onNotification).not.toHaveBeenCalled();
    expect(secondHandlers.onNotification).not.toHaveBeenCalled();
    expect(firstHandlers.onServerRequest).not.toHaveBeenCalled();
    expect(secondHandlers.onServerRequest).not.toHaveBeenCalled();
    expect(responder.reject).toHaveBeenCalledOnce();
  });

  it("reattaches only the panel lease that explicitly reconnects after process exit", async () => {
    const manager = managerFixture();
    const connection = contextConnection(manager);
    const { first, second, firstHandlers, secondHandlers } = await connectedLeasePair(connection);
    manager.exit();
    const reconnectedHandlers = leaseHandlers({ onServerRequest: vi.fn(() => true) });

    await first.connect(reconnectedHandlers);
    const responder = responderFixture();
    manager.handlers?.onNotification(threadNameNotification());
    manager.handlers?.onServerRequest(userInputRequestFixture(1, { isBlocking: true }), responder);

    expect(first.currentClient()).toBe(manager.client);
    expect(second.currentClient()).toBeNull();
    expect(reconnectedHandlers.onNotification).toHaveBeenCalledOnce();
    expect(reconnectedHandlers.onServerRequest).toHaveBeenCalledOnce();
    expect(firstHandlers.onNotification).not.toHaveBeenCalled();
    expect(secondHandlers.onNotification).not.toHaveBeenCalled();
    expect(secondHandlers.onServerRequest).not.toHaveBeenCalled();
    expect(responder.reject).not.toHaveBeenCalled();
  });

  it("rejects an unclaimed server request once", async () => {
    const manager = managerFixture();
    const connection = contextConnection(manager);
    await connection.createLease().connect(leaseHandlers({ onServerRequest: vi.fn(() => false) }));
    const responder = responderFixture();

    manager.handlers?.onServerRequest(userInputRequestFixture(1, { isBlocking: true }), responder);

    expect(responder.reject).toHaveBeenCalledExactlyOnceWith(-32601, expect.stringContaining("No Codex Panel view"));
  });

  it.each([false, true])("cleans up acknowledged creation attachments without a panel consumer (ephemeral=%s)", async (ephemeral) => {
    const manager = managerFixture();
    const request = vi.mocked(manager.client.request).mockResolvedValue({ status: "unsubscribed" } as never);
    const connection = contextConnection(manager);
    await connection.withClient(async () => undefined);
    manager.handlers?.onNotification({
      method: "thread/started",
      params: { thread: { id: "unowned", ephemeral } },
    } as ServerNotification);
    await waitForAsyncWork(() =>
      expect(request).toHaveBeenCalledExactlyOnceWith("thread/unsubscribe", { threadId: "unowned" }, expect.anything()),
    );
    connection.dispose();
  });

  const spawn = {
    threadId: "parent",
    turnId: "turn",
    item: {
      type: "subAgentActivity",
      kind: "started",
      id: "spawn",
      agentThreadId: "child",
      agentPath: "/worker",
      model: null,
      reasoningEffort: null,
    },
  } as const;
  it.each([
    { method: "item/started", params: { ...spawn, startedAtMs: 1 }, resumes: false },
    { method: "item/completed", params: { ...spawn, completedAtMs: 2 }, resumes: true },
    { method: "item/started", params: { ...spawn, item: { ...spawn.item, kind: "interacted" }, startedAtMs: 3 }, resumes: true },
  ] as const)("handles child subscription on $method ($params.item.kind)", async (notification) => {
    const manager = managerFixture();
    const connection = contextConnection(manager);
    const panel = connection.createLease();
    await panel.connect(leaseHandlers({ onNotification: () => panel.updateThreadSubscriptions([{ threadId: "child", canResume: true }]) }));
    manager.handlers?.onNotification(notification);
    expect(vi.mocked(manager.client.request).mock.calls).toEqual(
      notification.resumes ? [["thread/resume", { threadId: "child", excludeTurns: true }]] : [],
    );
    connection.dispose();
  });

  it.each([
    { canResume: true, failCleanup: false },
    { canResume: false, failCleanup: true },
  ])(
    "retains shared presentation until the last panel leaves ($canResume, cleanup failure=$failCleanup)",
    async ({ canResume, failCleanup }) => {
      const manager = managerFixture();
      const failure = vi.fn();
      const connection = contextConnection(
        manager,
        vi.fn(() => false),
        vi.fn(),
        failure,
      );
      const { first, second, firstHandlers, secondHandlers } = await connectedLeasePair(connection);
      first.updateThreadSubscriptions([{ threadId: "child", canResume }]);
      second.updateThreadSubscriptions([{ threadId: "child", canResume }]);
      second.updateThreadSubscriptions([{ threadId: "child", canResume }]);
      await waitForAsyncWork(() =>
        expect(vi.mocked(manager.client.request).mock.calls).toEqual(
          canResume ? [["thread/resume", { threadId: "child", excludeTurns: true }]] : [],
        ),
      );
      if (failCleanup) vi.mocked(manager.client.request).mockRejectedValueOnce(new Error("unsubscribe failed"));

      first.disconnect();
      expect(manager.client.request).toHaveBeenCalledTimes(canResume ? 1 : 0);
      manager.handlers?.onNotification({
        method: "thread/archived",
        params: { threadId: "thread" },
      } satisfies Extract<ServerNotification, { method: "thread/archived" }>);

      expect(firstHandlers.onNotification).not.toHaveBeenCalled();
      expect(secondHandlers.onNotification).toHaveBeenCalledOnce();
      expect(manager.disconnect).not.toHaveBeenCalled();

      second.disconnect();
      await waitForAsyncWork(() => expect(manager.client.request).toHaveBeenCalledTimes(canResume ? 2 : 1));
      expect(manager.client.request).toHaveBeenLastCalledWith("thread/unsubscribe", { threadId: "child" }, expect.anything());
      const cleanupError = expect.stringContaining("unsubscribe failed");
      await waitForAsyncWork(() => expect(failure.mock.calls).toEqual(failCleanup ? [[cleanupError]] : []));
      connection.dispose();
      expect(manager.disconnect).toHaveBeenCalledOnce();
    },
  );
});

function contextConnection(
  manager: ReturnType<typeof managerFixture>,
  onNotification = vi.fn(() => false),
  onExit = vi.fn(),
  onSubscriptionError = vi.fn(),
): AppServerContextConnection {
  return new AppServerContextConnection(
    "codex",
    "/vault",
    INITIALIZE_PARAMS,
    { onNotification, onExit, onSubscriptionError },
    manager as never,
  );
}

function managerFixture() {
  const client = { request: vi.fn(), disconnect: vi.fn() } as unknown as AppServerClient;
  let handlers: ConnectionManagerHandlers | null = null;
  let connected = false;
  return {
    client,
    get handlers(): ConnectionManagerHandlers | null {
      return handlers;
    },
    connect: vi.fn(async (nextHandlers: ConnectionManagerHandlers) => {
      handlers ??= nextHandlers;
      connected = true;
      return INITIALIZATION;
    }),
    currentClient: vi.fn(() => (connected ? client : null)),
    exit: () => {
      connected = false;
      handlers?.onExit();
    },
    disconnect: vi.fn(() => {
      connected = false;
    }),
  };
}

function leaseHandlers(
  overrides: Partial<AppServerContextConnectionLeaseHandlers> = {},
): AppServerContextConnectionLeaseHandlers & Record<"onNotification" | "onServerRequest" | "onLog" | "onExit", ReturnType<typeof vi.fn>> {
  return {
    onNotification: vi.fn(),
    onServerRequest: vi.fn(() => false),
    onLog: vi.fn(),
    onExit: vi.fn(),
    ...overrides,
  } as never;
}

function responderFixture(): AppServerServerRequestResponder & {
  respond: ReturnType<typeof vi.fn<(result: unknown) => void>>;
  reject: ReturnType<typeof vi.fn<(code: number, message: string) => void>>;
} {
  return { respond: vi.fn<(result: unknown) => void>(), reject: vi.fn<(code: number, message: string) => void>() };
}

function threadNameNotification(): Extract<ServerNotification, { method: "thread/name/updated" }> {
  return { method: "thread/name/updated", params: { threadId: "thread", threadName: "Renamed" } };
}

async function connectedLeasePair(connection: AppServerContextConnection) {
  const firstHandlers = leaseHandlers();
  const secondHandlers = leaseHandlers();
  const first = connection.createLease();
  const second = connection.createLease();
  await first.connect(firstHandlers);
  await second.connect(secondHandlers);
  return { first, second, firstHandlers, secondHandlers };
}
