import type { ClientNotification } from "../../generated/app-server/ClientNotification";
import type { ClientRequest } from "../../generated/app-server/ClientRequest";
import type { RequestId } from "../../generated/app-server/RequestId";
import type { ServerNotification } from "../../generated/app-server/ServerNotification";
import type { ServerRequest } from "../../generated/app-server/ServerRequest";

export type { RequestId, ServerNotification, ServerRequest };

export type ClientRequestMethod = ClientRequest["method"];
type ProtocolRequestParams<M extends ClientRequestMethod> = Extract<ClientRequest, { method: M }>["params"];

// The session owns its working directory. A new turn must not override it.
export type ClientRequestParams<M extends ClientRequestMethod> = M extends "turn/start"
  ? ProtocolRequestParams<M> & { cwd?: never }
  : ProtocolRequestParams<M>;

export interface RpcError {
  code?: number;
  message: string;
  data?: unknown;
}

export type RpcOutboundMessage =
  | ClientRequest
  | ClientNotification
  | { id: RequestId; result: unknown }
  | { id: RequestId; error: RpcError };

export type RpcInboundMessage = ServerNotification | ServerRequest | { id: RequestId; result?: unknown; error?: RpcError };

export interface PendingRequest {
  method: ClientRequestMethod;
  reject: (reason: Error) => void;
  resolve: (value: unknown) => void;
  timeout: ReturnType<typeof setTimeout>;
}
