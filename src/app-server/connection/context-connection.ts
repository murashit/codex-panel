import type { ServerInitialization } from "../../domain/runtime/metadata";
import type { ThreadSubscriptionInterest } from "../../domain/threads/model";
import type { InitializeParams } from "../../generated/app-server/InitializeParams";
import type { AppServerClient, AppServerServerRequestResponder } from "./client";
import type { AppServerClientAccess } from "./client-access";
import { ConnectionManager, type ConnectionManagerHandlers, StaleConnectionError } from "./connection-manager";
import type { ServerNotification, ServerRequest } from "./rpc-messages";
import { ThreadSubscriptions } from "./thread-subscriptions";
import type { AppServerLaunchOptions } from "./transport";

export interface AppServerContextConnectionLeaseHandlers {
  onNotification(notification: ServerNotification): void;
  onServerRequest(request: ServerRequest, responder: AppServerServerRequestResponder): boolean;
  onLog(message: string): void;
  onExit(): void;
}

export interface AppServerContextConnectionHandlers {
  onNotification(notification: ServerNotification): boolean;
  onSubscriptionError(message: string): void;
  onExit(): void;
}

export interface AppServerContextConnectionLease {
  connect(handlers: AppServerContextConnectionLeaseHandlers): Promise<ServerInitialization>;
  currentClient: () => AppServerClient | null;
  isConnected(): boolean;
  disconnect(): void;
  updateThreadSubscriptions(interests: readonly ThreadSubscriptionInterest[]): void;
  recordThreadSubscription: (threadId: string, client: AppServerClient) => void;
  withThreadActivation: <T>(threadId: string | null, operation: () => Promise<T>) => Promise<T>;
}

interface ActiveLease {
  readonly handlers: AppServerContextConnectionLeaseHandlers;
  readonly interests: () => readonly ThreadSubscriptionInterest[];
}

interface ContextConnectionManager {
  connect(handlers: ConnectionManagerHandlers): Promise<ServerInitialization>;
  currentClient(): AppServerClient | null;
  disconnect(): void;
}

function autoAttachedThreadId(notification: ServerNotification): string | undefined {
  if (notification.method === "thread/started") return notification.params.thread.id;
  if (notification.method !== "item/started") return;
  const { item } = notification.params;
  // A live spawn already gets child updates, even before its rollout is readable.
  return item.type === "subAgentActivity" && item.kind === "started" ? item.agentThreadId : undefined;
}

export class AppServerContextConnection implements AppServerClientAccess {
  private readonly manager: ContextConnectionManager;
  private readonly leases = new Set<ActiveLease>();
  private disposed = false;
  private readonly subscriptions: ThreadSubscriptions;

  constructor(
    launch: AppServerLaunchOptions,
    initializeParams: InitializeParams,
    private readonly handlers: AppServerContextConnectionHandlers,
    manager?: ContextConnectionManager,
  ) {
    this.manager = manager ?? new ConnectionManager(launch, initializeParams);
    this.subscriptions = new ThreadSubscriptions(
      () => this.manager.currentClient(),
      () => this.activeLeases().flatMap((lease) => [...lease.interests()]),
      (message) => {
        this.handlers.onSubscriptionError(message);
      },
    );
  }

  createLease(): AppServerContextConnectionLease {
    this.assertActive();
    let active: ActiveLease | null = null;
    let interests: readonly ThreadSubscriptionInterest[] = [];
    const isAttached = (): boolean => {
      return active !== null && this.leases.has(active);
    };
    return {
      connect: async (handlers) => {
        this.assertActive();
        if (active) this.leases.delete(active);
        const nextActive = { handlers, interests: () => interests };
        active = nextActive;
        this.leases.add(nextActive);
        try {
          const initialization = await this.connect();
          if (active !== nextActive || !this.leases.has(nextActive)) throw new StaleConnectionError();
          this.subscriptions.reconcile();
          return initialization;
        } catch (error) {
          if (active === nextActive) {
            this.leases.delete(nextActive);
            active = null;
          }
          throw error;
        }
      },
      currentClient: () => (isAttached() ? this.manager.currentClient() : null),
      isConnected: () => isAttached() && this.manager.currentClient() !== null,
      disconnect: () => {
        if (active) this.leases.delete(active);
        active = null;
        this.subscriptions.reconcile();
      },
      updateThreadSubscriptions: (nextInterests) => {
        if (
          interests.length === nextInterests.length &&
          interests.every(
            (interest, index) =>
              interest.threadId === nextInterests[index]?.threadId && interest.canResume === nextInterests[index].canResume,
          )
        )
          return;
        interests = nextInterests;
        this.subscriptions.reconcile();
      },
      recordThreadSubscription: (threadId, client) => {
        this.subscriptions.record(threadId, client);
      },
      withThreadActivation: (threadId, operation) => this.subscriptions.activate(threadId, operation),
    };
  }

  async withClient<T>(operation: (client: AppServerClient) => Promise<T>): Promise<T> {
    this.assertActive();
    await this.connect();
    this.assertActive();
    const client = this.manager.currentClient();
    if (!client) throw new Error("Codex app-server is not connected.");
    return operation(client);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.subscriptions.reset();
    const retiring = this.activeLeases();
    this.leases.clear();
    for (const lease of retiring) lease.handlers.onExit();
    this.manager.disconnect();
  }

  private connect(): Promise<ServerInitialization> {
    return this.manager.connect(this.managerHandlers());
  }

  private managerHandlers(): ConnectionManagerHandlers {
    return {
      onNotification: (notification) => {
        const client = this.manager.currentClient();
        const attached = autoAttachedThreadId(notification);
        if (attached && client) this.subscriptions.record(attached, client);
        if (!this.handlers.onNotification(notification)) {
          for (const lease of this.activeLeases()) lease.handlers.onNotification(notification);
        }
        if (attached) this.subscriptions.reconcile();
      },
      onServerRequest: (request, responder) => {
        for (const lease of this.activeLeases()) {
          if (lease.handlers.onServerRequest(request, responder)) return;
        }
        switch (request.method) {
          case "item/commandExecution/requestApproval":
          case "item/fileChange/requestApproval":
          case "item/permissions/requestApproval":
            // An approval can race unsubscribe. Codex owns retention and resume replay.
            return;
        }
        responder.reject(-32601, `No Codex Panel view can handle app-server request: ${request.method}`);
      },
      onLog: (message) => {
        for (const lease of this.activeLeases()) lease.handlers.onLog(message);
      },
      onExit: () => {
        const exitedLeases = this.activeLeases();
        this.leases.clear();
        this.subscriptions.reset();
        this.handlers.onExit();
        for (const lease of exitedLeases) lease.handlers.onExit();
      },
    };
  }

  private activeLeases(): ActiveLease[] {
    return [...this.leases];
  }

  private assertActive(): void {
    if (this.disposed) throw new Error("Codex app-server context connection is disposed.");
  }
}
