import type { InitializeParams } from "../../generated/app-server/InitializeParams";
import type { InitializeResponse } from "../../generated/app-server/InitializeResponse";
import type { ServerNotification } from "../../generated/app-server/ServerNotification";
import type { ServerRequest } from "../../generated/app-server/ServerRequest";
import type { ConfigReadResponse } from "../../generated/app-server/v2/ConfigReadResponse";
import type { ConfigRequirementsReadResponse } from "../../generated/app-server/v2/ConfigRequirementsReadResponse";
import type { ConfigWriteResponse } from "../../generated/app-server/v2/ConfigWriteResponse";
import type { FsReadFileResponse } from "../../generated/app-server/v2/FsReadFileResponse";
import type { GetAccountRateLimitsResponse } from "../../generated/app-server/v2/GetAccountRateLimitsResponse";
import type { HooksListResponse } from "../../generated/app-server/v2/HooksListResponse";
import type { ListMcpServerStatusResponse } from "../../generated/app-server/v2/ListMcpServerStatusResponse";
import type { ModelListResponse } from "../../generated/app-server/v2/ModelListResponse";
import type { PermissionProfileListResponse } from "../../generated/app-server/v2/PermissionProfileListResponse";
import type { PluginInstalledResponse } from "../../generated/app-server/v2/PluginInstalledResponse";
import type { SkillsListResponse } from "../../generated/app-server/v2/SkillsListResponse";
import type { ThreadArchiveResponse } from "../../generated/app-server/v2/ThreadArchiveResponse";
import type { ThreadCompactStartResponse } from "../../generated/app-server/v2/ThreadCompactStartResponse";
import type { ThreadDeleteResponse } from "../../generated/app-server/v2/ThreadDeleteResponse";
import type { ThreadForkResponse } from "../../generated/app-server/v2/ThreadForkResponse";
import type { ThreadGoalClearResponse } from "../../generated/app-server/v2/ThreadGoalClearResponse";
import type { ThreadGoalGetResponse } from "../../generated/app-server/v2/ThreadGoalGetResponse";
import type { ThreadGoalSetResponse } from "../../generated/app-server/v2/ThreadGoalSetResponse";
import type { ThreadInjectItemsResponse } from "../../generated/app-server/v2/ThreadInjectItemsResponse";
import type { ThreadItemsListResponse } from "../../generated/app-server/v2/ThreadItemsListResponse";
import type { ThreadListResponse } from "../../generated/app-server/v2/ThreadListResponse";
import type { ThreadReadResponse } from "../../generated/app-server/v2/ThreadReadResponse";
import type { ThreadReadStateUpdateResponse } from "../../generated/app-server/v2/ThreadReadStateUpdateResponse";
import type { ThreadResumeResponse } from "../../generated/app-server/v2/ThreadResumeResponse";
import type { ThreadSectionMoveResponse } from "../../generated/app-server/v2/ThreadSectionMoveResponse";
import type { ThreadSetNameResponse } from "../../generated/app-server/v2/ThreadSetNameResponse";
import type { ThreadSettingsUpdateResponse } from "../../generated/app-server/v2/ThreadSettingsUpdateResponse";
import type { ThreadStartResponse } from "../../generated/app-server/v2/ThreadStartResponse";
import type { ThreadTurnsListResponse } from "../../generated/app-server/v2/ThreadTurnsListResponse";
import type { ThreadUnarchiveResponse } from "../../generated/app-server/v2/ThreadUnarchiveResponse";
import type { ThreadUnsubscribeResponse } from "../../generated/app-server/v2/ThreadUnsubscribeResponse";
import type { TurnInterruptResponse } from "../../generated/app-server/v2/TurnInterruptResponse";
import type { TurnStartResponse } from "../../generated/app-server/v2/TurnStartResponse";
import type { TurnSteerResponse } from "../../generated/app-server/v2/TurnSteerResponse";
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
  "config/batchWrite": ConfigWriteResponse;
  "config/read": ConfigReadResponse;
  "configRequirements/read": ConfigRequirementsReadResponse;
  "hooks/list": HooksListResponse;
  "thread/start": ThreadStartResponse;
  "thread/resume": ThreadResumeResponse;
  "thread/fork": ThreadForkResponse;
  "thread/goal/get": ThreadGoalGetResponse;
  "thread/goal/set": ThreadGoalSetResponse;
  "thread/goal/clear": ThreadGoalClearResponse;
  "thread/inject_items": ThreadInjectItemsResponse;
  "thread/list": ThreadListResponse;
  "thread/section/move": ThreadSectionMoveResponse;
  "thread/read": ThreadReadResponse;
  "thread/readState/update": ThreadReadStateUpdateResponse;
  "thread/archive": ThreadArchiveResponse;
  "thread/delete": ThreadDeleteResponse;
  "thread/unsubscribe": ThreadUnsubscribeResponse;
  "thread/unarchive": ThreadUnarchiveResponse;
  "thread/name/set": ThreadSetNameResponse;
  "thread/settings/update": ThreadSettingsUpdateResponse;
  "thread/turns/list": ThreadTurnsListResponse;
  "thread/items/list": ThreadItemsListResponse;
  "skills/list": SkillsListResponse;
  "plugin/installed": PluginInstalledResponse;
  "model/list": ModelListResponse;
  "permissionProfile/list": PermissionProfileListResponse;
  "account/rateLimits/read": GetAccountRateLimitsResponse;
  "mcpServerStatus/list": ListMcpServerStatusResponse;
  "thread/compact/start": ThreadCompactStartResponse;
  "turn/start": TurnStartResponse;
  "turn/steer": TurnSteerResponse;
  "turn/interrupt": TurnInterruptResponse;
  "fs/readFile": FsReadFileResponse;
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
