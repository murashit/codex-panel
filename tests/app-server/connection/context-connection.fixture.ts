import { vi } from "vitest";
import {
  AppServerContextConnection,
  type AppServerContextConnectionHandlers,
  type AppServerContextConnectionLeaseHandlers,
} from "../../../src/app-server/connection/context-connection";
import { installAppServerTransport } from "../../support/app-server-transport";
import { type FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

export function contextFixture(
  handlers: Partial<AppServerContextConnectionHandlers> = {},
  options: { initialize?: Promise<void>; failCleanup?: boolean } = {},
) {
  let transport: FakeTransport;
  installAppServerTransport((_options, next) => {
    transport = next;
    return async (request) => {
      switch (request.method) {
        case "initialize":
          await options.initialize;
          return { codexHome: "/tmp/codex", platformFamily: "unix", platformOs: "linux", userAgent: "test" };
        case "thread/resume":
          return {};
        case "thread/unsubscribe":
          if (options.failCleanup) throw new Error("unsubscribe failed");
          return { status: "unsubscribed" };
        default:
          throw new Error(`Unexpected request: ${request.method}`);
      }
    };
  });
  const connection = new AppServerContextConnection({ codexPath: "codex", cwd: "/vault" }, TEST_INITIALIZE_PARAMS, {
    onNotification: () => false,
    onExit: () => undefined,
    onSubscriptionError: () => undefined,
    ...handlers,
  });
  return {
    connection,
    get transport() {
      return transport;
    },
  };
}

export function answerRequest(answer: string): AppServerContextConnectionLeaseHandlers["onServerRequest"] {
  return (_request, responder) => {
    responder.respond({ answers: { note: { answers: [answer] } } });
    return true;
  };
}

export function leaseHandlers(overrides: Partial<AppServerContextConnectionLeaseHandlers> = {}) {
  return {
    onNotification: vi.fn(overrides.onNotification),
    onServerRequest: vi.fn(overrides.onServerRequest ?? (() => false)),
    onLog: vi.fn(overrides.onLog),
    onExit: vi.fn(overrides.onExit),
  };
}
