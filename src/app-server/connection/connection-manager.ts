import { type ActorRefFrom, createActor, fromPromise, toPromise } from "xstate";
import type { ServerInitialization } from "../../domain/runtime/metadata";
import type { InitializeParams } from "../../generated/app-server/InitializeParams";
import type { ServerNotification } from "../../generated/app-server/ServerNotification";
import type { ServerRequest } from "../../generated/app-server/ServerRequest";
import { AppServerClient, type AppServerClientHandlers, type AppServerServerRequestResponder } from "./client";
import type { AppServerLaunchOptions } from "./transport";

export interface ConnectionManagerHandlers {
  onNotification: (notification: ServerNotification) => void;
  onServerRequest: (request: ServerRequest, responder: AppServerServerRequestResponder) => void;
  onLog: (message: string) => void;
  onExit: () => void;
}

type AppServerClientFactory = (launch: AppServerLaunchOptions, handlers: AppServerClientHandlers) => AppServerClient;

const initialize = fromPromise<ServerInitialization, AppServerClient>(({ input }) => input.connect());
interface ConnectionAttempt {
  client: AppServerClient;
  initialization: ActorRefFrom<typeof initialize>;
  ready: Promise<ServerInitialization>;
}

export class StaleConnectionError extends Error {
  constructor() {
    super("Stale Codex app-server connection ignored.");
    this.name = "StaleConnectionError";
  }
}

export class ConnectionManager {
  private attempt: ConnectionAttempt | undefined;

  constructor(
    private readonly launch: AppServerLaunchOptions,
    initializeParams: InitializeParams,
    private readonly clientFactory: AppServerClientFactory = (launch, handlers) =>
      new AppServerClient({ ...launch, handlers, initializeParams }),
  ) {}

  currentClient(): AppServerClient | null {
    const attempt = this.attempt;
    return attempt?.initialization.getSnapshot().status === "done" && attempt.client.isConnected() ? attempt.client : null;
  }

  async connect(handlers: ConnectionManagerHandlers): Promise<ServerInitialization> {
    let attempt = this.attempt;
    if (!attempt || (attempt.initialization.getSnapshot().status !== "active" && !this.currentClient())) {
      this.disconnect();
      attempt = this.createAttempt(handlers);
      this.attempt = attempt;
      attempt.initialization.start();
    }
    const response = await attempt.ready.catch((error: unknown) => {
      if (this.attempt !== attempt) throw new StaleConnectionError();
      throw error;
    });
    if (this.attempt !== attempt) throw new StaleConnectionError();
    const { userAgent, codexHome, platformFamily, platformOs } = response;
    return { userAgent, codexHome, platformFamily, platformOs };
  }

  private createAttempt(handlers: ConnectionManagerHandlers): ConnectionAttempt {
    const isCurrent = () => this.attempt?.client === client;
    const client = this.clientFactory(this.launch, {
      onNotification: (notification) => {
        if (!isCurrent()) return;
        handlers.onNotification(notification);
      },
      onServerRequest: (request, responder) => {
        if (!isCurrent()) return;
        handlers.onServerRequest(request, responder);
      },
      onLog: (message) => {
        if (!isCurrent()) return;
        handlers.onLog(message);
      },
      onExit: () => {
        if (!isCurrent()) return;
        this.disconnect();
        handlers.onExit();
      },
    });
    const initialization = createActor(initialize, { input: client });
    return { client, initialization, ready: toPromise(initialization) };
  }

  disconnect(): void {
    const attempt = this.attempt;
    this.attempt = undefined;
    attempt?.initialization.stop();
    attempt?.client.disconnect();
  }
}
