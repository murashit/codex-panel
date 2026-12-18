import type { InitializeParams, InitializeResponse, ServerNotification, ServerRequest, v2 } from "../../generated/app-server";
import { JsonRpcClient } from "./json-rpc-client";
import type { ClientRequestMethod, ClientRequestParams, RpcOutboundMessage } from "./rpc-messages";
import { startupDiagnostic, startupError, startupExitError } from "./startup-error";
import {
  type AppServerLaunchOptions,
  type AppServerTransport,
  type AppServerTransportHandlers,
  StdioAppServerTransport,
} from "./transport";

const DEFAULT_REQUEST_TIMEOUT_MS = 120_000;

export interface AppServerClientHandlers {
  onNotification: (notification: ServerNotification) => void;
  onServerRequest: (request: ServerRequest, responder: AppServerServerRequestResponder) => void;
  onLog: (message: string) => void;
  onExit: (code: number | null, signal: NodeJS.Signals | null) => void;
}

export interface AppServerServerRequestResponder {
  respond(result: unknown): void;
  reject(code: number, message: string): void;
}

type AppServerTransportFactory = (handlers: AppServerTransportHandlers) => AppServerTransport;

export interface AppServerClientOptions extends AppServerLaunchOptions {
  handlers: AppServerClientHandlers;
  initializeParams: InitializeParams;
  requestTimeoutMs?: number;
  transportFactory?: AppServerTransportFactory;
}

export interface ClientResponseByMethod {
  initialize: InitializeResponse;
  "config/batchWrite": v2.ConfigWriteResponse;
  "config/read": v2.ConfigReadResponse;
  "configRequirements/read": v2.ConfigRequirementsReadResponse;
  "hooks/list": v2.HooksListResponse;
  "thread/start": v2.ThreadStartResponse;
  "thread/resume": v2.ThreadResumeResponse;
  "thread/fork": v2.ThreadForkResponse;
  "thread/goal/get": v2.ThreadGoalGetResponse;
  "thread/goal/set": v2.ThreadGoalSetResponse;
  "thread/goal/clear": v2.ThreadGoalClearResponse;
  "thread/inject_items": v2.ThreadInjectItemsResponse;
  "thread/list": v2.ThreadListResponse;
  "thread/section/move": v2.ThreadSectionMoveResponse;
  "thread/read": v2.ThreadReadResponse;
  "thread/readState/update": v2.ThreadReadStateUpdateResponse;
  "thread/archive": v2.ThreadArchiveResponse;
  "thread/delete": v2.ThreadDeleteResponse;
  "thread/unsubscribe": v2.ThreadUnsubscribeResponse;
  "thread/unarchive": v2.ThreadUnarchiveResponse;
  "thread/name/set": v2.ThreadSetNameResponse;
  "thread/settings/update": v2.ThreadSettingsUpdateResponse;
  "thread/turns/list": v2.ThreadTurnsListResponse;
  "thread/items/list": v2.ThreadItemsListResponse;
  "skills/list": v2.SkillsListResponse;
  "plugin/installed": v2.PluginInstalledResponse;
  "model/list": v2.ModelListResponse;
  "permissionProfile/list": v2.PermissionProfileListResponse;
  "account/rateLimits/read": v2.GetAccountRateLimitsResponse;
  "mcpServerStatus/list": v2.ListMcpServerStatusResponse;
  "thread/compact/start": v2.ThreadCompactStartResponse;
  "turn/start": v2.TurnStartResponse;
  "turn/steer": v2.TurnSteerResponse;
  "turn/interrupt": v2.TurnInterruptResponse;
  "fs/readFile": v2.FsReadFileResponse;
}

type TypedClientRequestMethod = Extract<ClientRequestMethod, keyof ClientResponseByMethod>;

export class AppServerClient {
  private session: { transport: AppServerTransport; initialized: boolean } | null = null;
  private readonly rpc: JsonRpcClient;
  constructor(private readonly options: AppServerClientOptions) {
    const { handlers, requestTimeoutMs = DEFAULT_REQUEST_TIMEOUT_MS } = options;
    this.rpc = new JsonRpcClient({
      requestTimeoutMs,
      send: (message) => {
        this.send(message);
      },
      onNotification: handlers.onNotification,
      onServerRequest: (request) => {
        const owner = this.session;
        const verifyOwner = () => {
          if (!owner || this.session !== owner) throw new Error("Codex app-server request belongs to a disconnected transport.");
        };
        handlers.onServerRequest(request, {
          respond: (result) => {
            verifyOwner();
            this.rpc.respond(request.id, result);
          },
          reject: (code, message) => {
            verifyOwner();
            this.rpc.reject(request.id, code, message);
          },
        });
      },
      onLog: handlers.onLog,
    });
  }

  async connect(): Promise<InitializeResponse> {
    if (this.session) {
      throw new Error("Codex app-server client is already connecting or connected.");
    }

    const { handlers, transportFactory, initializeParams } = this.options;
    let diagnostic: string | null = null;
    const current = () => this.session === session;
    const transportHandlers: AppServerTransportHandlers = {
      onLine: (line) => {
        if (!current()) return;
        this.rpc.handleLine(line);
      },
      onLog: (message) => {
        if (!current()) return;
        if (!session.initialized) diagnostic ??= startupDiagnostic(message);
        handlers.onLog(message);
      },
      onError: (error) => {
        if (!current()) return;
        this.retireTransport(error)?.stop();
        if (session.initialized) handlers.onExit(null, null);
      },
      onExit: (code, signal) => {
        if (!current()) return;
        this.retireTransport(
          session.initialized ? new Error(`Codex app-server exited: ${String(code ?? signal ?? "unknown")}`) : startupExitError(diagnostic),
        );
        if (session.initialized) handlers.onExit(code, signal);
      },
    };
    const transport: AppServerTransport =
      transportFactory?.(transportHandlers) ?? new StdioAppServerTransport(this.options, transportHandlers);
    const session = { transport, initialized: false };
    this.session = session;
    try {
      transport.start();
      const init = await this.request("initialize", initializeParams);
      if (!current()) throw new Error("Codex app-server disconnected during initialization.");
      this.rpc.notify({ method: "initialized" });
      session.initialized = true;
      return init;
    } catch (error) {
      if (current()) this.retireTransport(error instanceof Error ? error : new Error(String(error)))?.stop();
      throw startupError(error);
    }
  }

  disconnect(): void {
    this.retireTransport(new Error("Codex app-server disconnected."))?.stop();
  }

  isConnected(): boolean {
    return this.session?.initialized === true && this.session.transport.isRunning();
  }

  request<M extends TypedClientRequestMethod>(
    method: M,
    params: ClientRequestParams<M>,
    options: { timeoutMs?: number; onResponse?: (response: ClientResponseByMethod[M]) => void } = {},
  ): Promise<ClientResponseByMethod[M]> {
    return this.rpc.request<M, ClientResponseByMethod[M]>(method, params, options);
  }

  private send(message: RpcOutboundMessage): void {
    const transport = this.session?.transport;
    if (!transport?.isRunning()) {
      throw new Error("Codex app-server is not running.");
    }
    transport.send(message);
  }

  private retireTransport(error: Error): AppServerTransport | undefined {
    const transport = this.session?.transport;
    this.session = null;
    this.rpc.rejectAll(error);
    return transport;
  }
}

export interface AppServerClientAccess {
  withClient<T>(operation: (client: AppServerClient) => Promise<T>): Promise<T>;
}
