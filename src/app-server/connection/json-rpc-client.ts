/* eslint-disable obsidianmd/prefer-window-timers -- RPC deadlines belong to the shared connection, which also runs in Node. */
import { errorMessage } from "../../domain/text/error-message";
import type { RequestId } from "../../generated/app-server/RequestId";
import type {
  ClientRequestMethod,
  ClientRequestParams,
  PendingRequest,
  RpcError,
  RpcInboundMessage,
  RpcOutboundMessage,
  ServerNotification,
  ServerRequest,
} from "./rpc-messages";

const MAX_SUPPRESSED_ORPHAN_RESPONSES = 256;

interface RpcResponseMessage {
  id: RequestId;
  result?: unknown;
  error?: RpcError;
}

interface JsonRpcClientHandlers {
  onNotification: (notification: ServerNotification) => void;
  onServerRequest: (request: ServerRequest) => void;
  onLog: (message: string) => void;
}

export interface JsonRpcClientOptions extends JsonRpcClientHandlers {
  requestTimeoutMs: number;
  send(message: RpcOutboundMessage): void;
}

export class AppServerRpcError extends Error {
  readonly code?: number;
  readonly data?: unknown;
  readonly method: ClientRequestMethod;

  constructor(method: ClientRequestMethod, error: RpcError) {
    super(error.message || "Codex app-server request failed.");
    this.name = "AppServerRpcError";
    if (error.code !== undefined) this.code = error.code;
    this.data = error.data;
    this.method = method;
  }
}

export class AppServerRequestTimeoutError extends Error {
  constructor(method: ClientRequestMethod) {
    super(`Codex app-server request timed out: ${method}`);
    this.name = "AppServerRequestTimeoutError";
  }
}

export class JsonRpcClient {
  private nextId = 1;
  private readonly pending = new Map<RequestId, PendingRequest>();
  private readonly suppressedOrphanResponses = new Set<RequestId>();

  constructor(private readonly options: JsonRpcClientOptions) {}

  request<M extends ClientRequestMethod, R>(
    method: M,
    params: ClientRequestParams<M>,
    requestOptions: { timeoutMs?: number; onResponse?: (response: R) => void } = {},
  ): Promise<R> {
    const id = this.nextId++;
    const promise = new Promise<R>((resolve, reject) => {
      const timeout = setTimeout(() => {
        this.pending.delete(id);
        this.suppressOrphanResponse(id);
        reject(new AppServerRequestTimeoutError(method));
      }, requestOptions.timeoutMs ?? this.options.requestTimeoutMs);
      this.pending.set(id, {
        method,
        resolve: (value) => {
          try {
            // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- Request IDs correlate this response to the caller's generated method contract; payloads come from the supported app-server process.
            const response = value as R;
            // Snapshot owners must adopt responses before later lines in the same stdout batch.
            requestOptions.onResponse?.(response);
            resolve(response);
          } catch (error) {
            reject(error instanceof Error ? error : new Error(String(error)));
          }
        },
        reject,
        timeout,
      });
    });

    try {
      // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- M determines ClientRequestParams<M>; constructing the union member loses that generic correlation in TypeScript.
      this.options.send({ id, method, params } as RpcOutboundMessage);
    } catch (error) {
      const pending = this.pending.get(id);
      if (pending) {
        clearTimeout(pending.timeout);
        this.pending.delete(id);
      }
      throw error;
    }

    return promise;
  }

  notify(message: RpcOutboundMessage): void {
    this.options.send(message);
  }

  respond(requestId: RequestId, result: unknown): void {
    this.options.send({ id: requestId, result });
  }

  reject(requestId: RequestId, code: number, message: string): void {
    this.options.send({ id: requestId, error: { code, message } });
  }

  handleLine(line: string): void {
    if (line.trim().length === 0) return;

    let parsed: unknown;
    try {
      parsed = JSON.parse(line) as unknown;
    } catch {
      this.options.onLog(`Invalid app-server JSON: ${line}`);
      return;
    }

    const invalidParamsRequest = invalidKnownParamsRequest(parsed);
    if (invalidParamsRequest) {
      this.options.onLog(`Invalid app-server params: ${invalidParamsRequest.method}`);
      this.reject(invalidParamsRequest.id, -32602, "Invalid params.");
      return;
    }

    const message = rpcInboundMessage(parsed);
    if (!message) {
      this.options.onLog(`Invalid app-server JSON-RPC message: ${line}`);
      return;
    }

    if ("id" in message && "method" in message) {
      try {
        this.options.onServerRequest(message);
      } catch (error) {
        this.options.onLog(`App-server request handler failed: ${errorMessage(error)}`);
        this.reject(message.id, -32603, "Codex Panel failed to handle the app-server request.");
      }
      return;
    }

    if ("id" in message) {
      this.handleResponse(message);
      return;
    }

    if ("method" in message) {
      try {
        this.options.onNotification(message);
      } catch (error) {
        this.options.onLog(`App-server notification handler failed: ${errorMessage(error)}`);
      }
    }
  }

  rejectAll(error: Error): void {
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout);
      pending.reject(error);
    }
    this.pending.clear();
    this.suppressedOrphanResponses.clear();
  }

  private handleResponse(message: RpcResponseMessage): void {
    const pending = this.pending.get(message.id);
    if (!pending) {
      if (this.suppressedOrphanResponses.delete(message.id)) return;
      this.options.onLog(`Orphan app-server response: ${JSON.stringify(message)}`);
      return;
    }
    clearTimeout(pending.timeout);
    this.pending.delete(message.id);
    if ("error" in message) {
      if (!isRpcError(message.error)) {
        pending.reject(new Error(`Codex app-server returned an invalid error response for ${pending.method}.`));
        return;
      }
      pending.reject(new AppServerRpcError(pending.method, message.error));
    } else {
      pending.resolve(message.result);
    }
  }

  private suppressOrphanResponse(id: RequestId): void {
    this.suppressedOrphanResponses.add(id);
    while (this.suppressedOrphanResponses.size > MAX_SUPPRESSED_ORPHAN_RESPONSES) {
      for (const oldest of this.suppressedOrphanResponses) {
        this.suppressedOrphanResponses.delete(oldest);
        break;
      }
    }
  }
}

/* eslint-disable @typescript-eslint/no-unsafe-type-assertion -- This validates the JSON-RPC envelope, not complete payloads. The supported app-server process supplies payloads under the generated protocol contract; adapters interpret their fields. */
function rpcInboundMessage(value: unknown): RpcInboundMessage | null {
  if (!isRecord(value)) return null;
  const hasId = Object.hasOwn(value, "id");
  const hasMethod = Object.hasOwn(value, "method");
  if (hasId && !isRequestId(value["id"])) return null;
  if (hasMethod && (typeof value["method"] !== "string" || value["method"].length === 0 || !isRecord(value["params"]))) return null;
  if (hasId && hasMethod) return value as unknown as ServerRequest;
  if (hasId) {
    const hasResult = Object.hasOwn(value, "result");
    const hasError = Object.hasOwn(value, "error");
    return hasResult !== hasError ? (value as unknown as RpcInboundMessage) : null;
  }
  return hasMethod ? (value as unknown as ServerNotification) : null;
}
/* eslint-enable @typescript-eslint/no-unsafe-type-assertion -- Check assertions outside the protocol payload boundary. */

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isRequestId(value: unknown): value is RequestId {
  return typeof value === "string" || (typeof value === "number" && Number.isFinite(value));
}

function invalidKnownParamsRequest(value: unknown): { id: RequestId; method: string } | null {
  if (!isRecord(value) || !Object.hasOwn(value, "id") || typeof value["method"] !== "string") return null;
  const method = value["method"];
  const id = value["id"];
  const params = value["params"];
  const invalid = isRequestId(id) ? { id, method } : null;
  if (method === "mcpServer/elicitation/request") {
    return isRecord(params) && hasRequiredMcpElicitationParams(params) ? null : invalid;
  }
  const required = requiredStringFields(method);
  if (!required) return null;
  if (!isRecord(params)) return invalid;
  return required.every((field) => typeof params[field] === "string") ? null : invalid;
}

function hasRequiredMcpElicitationParams(params: Record<string, unknown>): boolean {
  if (
    typeof params["threadId"] !== "string" ||
    (params["turnId"] !== null && typeof params["turnId"] !== "string") ||
    (params["environmentId"] !== null && typeof params["environmentId"] !== "string") ||
    typeof params["serverName"] !== "string" ||
    !Object.hasOwn(params, "_meta") ||
    typeof params["message"] !== "string"
  ) {
    return false;
  }

  switch (params["mode"]) {
    case "form": {
      const schema = params["requestedSchema"];
      return isRecord(schema) && schema["type"] === "object" && isRecord(schema["properties"]);
    }
    case "openai/form":
    case "openaiForm":
      return Object.hasOwn(params, "requestedSchema");
    case "url":
      return typeof params["url"] === "string" && typeof params["elicitationId"] === "string";
    default:
      return false;
  }
}

function requiredStringFields(method: string): readonly string[] | null {
  switch (method) {
    case "item/commandExecution/requestApproval":
    case "item/fileChange/requestApproval":
    case "item/tool/requestUserInput":
      return ["threadId", "turnId", "itemId"];
    case "applyPatchApproval":
    case "execCommandApproval":
      return ["conversationId", "callId"];
    default:
      return null;
  }
}

function isRpcError(value: unknown): value is RpcError {
  return value !== null && typeof value === "object" && "message" in value && typeof value.message === "string";
}

/* eslint-enable obsidianmd/prefer-window-timers -- End of the window-independent RPC client. */
