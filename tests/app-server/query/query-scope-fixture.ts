import { onTestFinished, vi } from "vitest";
import type { AppServerClient, ClientResponseByMethod } from "../../../src/app-server/connection/client";
import type { ClientRequestParams } from "../../../src/app-server/connection/rpc-messages";
import { AppServerQueryScope } from "../../../src/app-server/query/query-scope";
import { deferred } from "../../support/async";

export type QueryHandlers = { [M in keyof ClientResponseByMethod]?: (params: ClientRequestParams<M>) => Promise<unknown> };

export function queryScopeWithHandlers(handlers: QueryHandlers) {
  const client = {
    async request<M extends keyof ClientResponseByMethod>(method: M, params: ClientRequestParams<M>) {
      const handler = handlers[method];
      if (!handler) throw new Error(`Unexpected app-server request: ${method}`);
      return handler(params);
    },
  };
  const scope = new AppServerQueryScope(
    { codexPath: "codex", vaultPath: "/vault" },
    { withClient: (operation) => operation(client as AppServerClient) },
  );
  onTestFinished(() => scope.dispose());
  return scope;
}

export type Reply<T> = T | (() => Promise<T>) | Error;

export function replies<T extends Record<string, unknown> | readonly unknown[]>(...responses: Reply<T>[]) {
  const handler = vi.fn<(...params: unknown[]) => Promise<T>>();
  for (const response of responses) {
    if (response instanceof Error) handler.mockRejectedValueOnce(response);
    else if (typeof response === "function") handler.mockImplementationOnce(response);
    else handler.mockImplementationOnce(() => Promise.resolve(response));
  }
  return handler;
}

export function pendingReply<T>(value: T) {
  const { promise, resolve, reject } = deferred<T>();
  return Object.assign(
    vi.fn(() => promise),
    { release: () => resolve(value), reject },
  );
}
