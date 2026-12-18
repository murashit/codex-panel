import { vi } from "vitest";
import type { AppServerClientHandlers, AppServerServerRequestResponder } from "../../../src/app-server/connection/client";
import { type EphemeralStructuredTurnClient, runEphemeralStructuredTurn } from "../../../src/app-server/services/ephemeral-structured-turn";
import type { ServerNotification } from "../../../src/generated/app-server/ServerNotification";
import type { ServerRequest } from "../../../src/generated/app-server/ServerRequest";
import { appServerCompletedTurnFixture as turn } from "../../support/app-server-records";
import { deferred } from "../../support/async";
import type { modelMetadataFixture } from "../../support/model-metadata";

function runOptions(): Parameters<typeof runEphemeralStructuredTurn>[1] {
  return {
    serviceName: "structured-test",
    developerInstructions: "Return JSON.",
    prompt: "Run.",
    outputSchema: { type: "object" },
    timeoutMs: 10_000,
    serverRequestRejectionMessage: "Structured test does not handle server requests.",
    runtimeSettings: { model: null, effort: null },
    exitedMessage: "Structured test app-server exited.",
    timedOutMessage: "Structured test timed out.",
  };
}

export function structuredTurnServer(onCreate?: () => void) {
  const started = deferred();
  const connect = vi.fn(async () => {});
  const disconnect = vi.fn();
  const rpc = {
    "model/list": vi.fn(async (): Promise<{ data: ReturnType<typeof modelMetadataFixture>[]; nextCursor: null }> => ({
      data: [],
      nextCursor: null,
    })),
    "thread/start": vi.fn(async (): Promise<{ thread: { id: string }; isolatedDynamicTools?: boolean }> => ({
      thread: { id: "thread" },
      isolatedDynamicTools: true,
    })),
    "turn/start": vi.fn(async () => ({ turn: turn([], { status: "inProgress" }) })),
  };
  let handlers: AppServerClientHandlers;
  const request = vi.fn((method: keyof typeof rpc, _params: unknown) => {
    if (method === "turn/start") started.resolve();
    return rpc[method]();
  });
  function runWithOptions(options: Parameters<typeof runEphemeralStructuredTurn>[1]) {
    return runEphemeralStructuredTurn({ codexPath: "/bin/codex", cwd: "/vault" }, options, (_launch, callbacks) => {
      handlers = callbacks;
      onCreate?.();
      return {
        connect,
        disconnect,
        request: (method, params) => (request as EphemeralStructuredTurnClient["request"])(method, params),
      };
    });
  }
  return {
    rpc,
    connect,
    disconnect,
    request,
    structuredTurnStarted: started.promise,
    runWithOptions,
    run: (options: Partial<Parameters<typeof runEphemeralStructuredTurn>[1]> = {}) => runWithOptions({ ...runOptions(), ...options }),
    emit(notification: ServerNotification) {
      handlers.onNotification(notification);
    },
    emitExit() {
      handlers.onExit(1, null);
    },
    serverRequest(request: ServerRequest, reject: AppServerServerRequestResponder["reject"]) {
      handlers.onServerRequest(request, { respond: vi.fn(), reject });
    },
  };
}
