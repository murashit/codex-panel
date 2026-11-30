import { type ActorRefFrom, assign, createActor, fromPromise, setup, waitFor } from "xstate";
import type { ServerInitialization } from "../../../../domain/runtime/metadata";
import { errorMessage } from "../../../../domain/text/error-message";
import type { ChatSessionActor } from "../state/actor";
import type { ChatConnectionPhase } from "../state/model";

const STATUS_CONNECTION_STOPPED = "Codex app-server stopped.";
const STATUS_CONNECTION_STARTING = "Starting Codex app-server...";
const STATUS_CONNECTED = "Connected.";
const STATUS_CONNECTION_FAILED = "Connection failed.";

interface ChatConnectionPort {
  connect(): Promise<ServerInitialization>;
  isConnected(): boolean;
}

export interface ChatConnectionCoordinatorHost {
  sessionActor: ChatSessionActor;
  connection: ChatConnectionPort;
  canConnect: () => boolean;
  ensureAppServerMetadata: () => Promise<unknown>;
  refreshAppServerMetadata: () => Promise<unknown>;
  refreshToolInventory: () => Promise<unknown>;
  invalidateThreadWork: () => void;
  ensureSharedThreads: () => Promise<void>;
  refreshSharedThreads: () => Promise<void>;
  refreshTabHeader: () => void;
  resetThreadTurnPresence: (hadTurns: boolean) => void;
  setStatus: (statusText: string, phase?: ChatConnectionPhase) => void;
  addSystemMessage: (text: string) => void;
  isStaleConnectionError: (error: unknown) => boolean;
  notifyConnectionFailed: () => void;
}

type ChatConnectionExitHost = Pick<
  ChatConnectionCoordinatorHost,
  "invalidateThreadWork" | "setStatus" | "sessionActor" | "resetThreadTurnPresence"
>;

function handleChatConnectionExit(host: ChatConnectionExitHost): void {
  host.invalidateThreadWork();
  host.setStatus(STATUS_CONNECTION_STOPPED, { kind: "disconnected", message: STATUS_CONNECTION_STOPPED });
  host.sessionActor.send({ type: "connection.scoped-cleared" });
  host.resetThreadTurnPresence(false);
}

export interface ChatConnectionCoordinator {
  ensureConnected(): Promise<void>;
  ensureHydrated(): Promise<void>;
  invalidate(): void;
  handleExit(): void;
  refreshActiveThreads(): Promise<void>;
  refreshStatusPanel(): Promise<void>;
}

function connectionWorkflow(host: ChatConnectionCoordinatorHost) {
  const types: { events?: { type: "invalidate" }; context?: { error: unknown } } = {};
  return setup({
    types,
    actors: {
      initialize: fromPromise(({ signal }) => initializeConnection(host, () => signal.aborted)),
      hydrate: fromPromise(({ signal }) => hydrateConnectedResources(host, () => signal.aborted)),
    },
  }).createMachine({
    context: { error: null },
    initial: "initializing",
    on: { invalidate: ".finished" },
    states: {
      initializing: {
        invoke: {
          src: "initialize",
          onDone: [{ guard: () => host.connection.isConnected(), target: "hydrating" }, { target: "finished" }],
          onError: { target: "failed", actions: assign({ error: ({ event }) => event.error }) },
        },
      },
      hydrating: {
        invoke: {
          src: "hydrate",
          onDone: "finished",
          onError: { target: "failed", actions: assign({ error: ({ event }) => event.error }) },
        },
      },
      finished: { type: "final" },
      failed: { type: "final" },
    },
  });
}
export function createChatConnectionCoordinator(host: ChatConnectionCoordinatorHost): ChatConnectionCoordinator {
  const machine = connectionWorkflow(host);
  let active: ActorRefFrom<typeof machine> | undefined;
  const invalidate = () => {
    active?.send({ type: "invalidate" });
  };
  async function ensure(hydrate: boolean) {
    if (!host.canConnect()) return;
    let actor = active;
    if (!actor) {
      if (host.connection.isConnected()) return;
      actor = createActor(machine);
      active = actor;
      actor.subscribe({
        complete: () => {
          if (active === actor) active = undefined;
        },
      });
      actor.start();
    }
    const state = await waitFor(actor, (state) => state.status === "done" || (!hydrate && state.matches("hydrating")));
    if (state.matches("failed")) throw state.context.error;
  }
  const coordinator: ChatConnectionCoordinator = {
    ensureConnected: () => ensure(false),
    ensureHydrated: () => ensure(true),
    invalidate,
    handleExit: () => {
      invalidate();
      handleChatConnectionExit(host);
    },
    refreshActiveThreads: () => refreshActiveThreads(host),
    refreshStatusPanel: () => refreshStatusPanel(host, coordinator),
  };
  return coordinator;
}

async function refreshActiveThreads(host: ChatConnectionCoordinatorHost): Promise<void> {
  if (!host.connection.isConnected()) return;
  try {
    await host.refreshSharedThreads();
    host.refreshTabHeader();
  } catch (error) {
    host.addSystemMessage(errorMessage(error));
  }
}

async function refreshStatusPanel(
  host: ChatConnectionCoordinatorHost,
  coordinator: Pick<ChatConnectionCoordinator, "ensureConnected">,
): Promise<void> {
  await coordinator.ensureConnected();
  if (!host.connection.isConnected()) return;
  const results = await Promise.allSettled([host.refreshAppServerMetadata(), host.refreshToolInventory(), refreshActiveThreads(host)]);
  const failed = results.find((result): result is PromiseRejectedResult => result.status === "rejected");
  if (failed) host.addSystemMessage(errorMessage(failed.reason));
}

async function initializeConnection(host: ChatConnectionCoordinatorHost, isStale: () => boolean): Promise<void> {
  host.setStatus(STATUS_CONNECTION_STARTING, { kind: "connecting" });
  try {
    const initialization = await host.connection.connect();
    if (isStale()) return;
    host.sessionActor.send({ type: "connection.initialized", initializeResponse: initialization });
    if (!host.connection.isConnected()) throw new Error("Codex app-server connection did not initialize.");
    host.refreshTabHeader();
    host.setStatus(STATUS_CONNECTED, { kind: "connected" });
  } catch (error) {
    if (isStale()) return;
    if (host.isStaleConnectionError(error)) return;
    const message = errorMessage(error);
    host.setStatus(STATUS_CONNECTION_FAILED, { kind: "failed", message });
    host.addSystemMessage(message);
    host.notifyConnectionFailed();
    return;
  }
}

async function hydrateConnectedResources(host: ChatConnectionCoordinatorHost, isStale: () => boolean): Promise<void> {
  await Promise.all([
    host.ensureAppServerMetadata().catch((error: unknown) => {
      if (!isStale()) host.addSystemMessage(`Could not refresh Codex metadata: ${errorMessage(error)}`);
    }),
    host.ensureSharedThreads().catch((error: unknown) => {
      if (!isStale()) host.addSystemMessage(`Could not refresh Codex threads: ${errorMessage(error)}`);
    }),
  ]);
}
