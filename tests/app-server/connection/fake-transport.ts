import { AppServerClient, type AppServerClientHandlers } from "../../../src/app-server/connection/client";
import type { RpcOutboundMessage } from "../../../src/app-server/connection/rpc-messages";
import type { AppServerTransport, AppServerTransportHandlers } from "../../../src/app-server/connection/transport";
import type { ClientRequest } from "../../../src/generated/app-server/ClientRequest";
import type { InitializeParams } from "../../../src/generated/app-server/InitializeParams";
import type { InitializeResponse } from "../../../src/generated/app-server/InitializeResponse";

export const TEST_INITIALIZE_PARAMS: InitializeParams = {
  clientInfo: {
    name: "test_client",
    title: "Test Client",
    version: "0.0.0",
  },
  capabilities: {
    experimentalApi: false,
    requestAttestation: false,
  },
};

export class FakeTransport implements AppServerTransport {
  readonly sent: RpcOutboundMessage[] = [];
  running = false;
  sendError: Error | null = null;

  constructor(private readonly handlers: AppServerTransportHandlers) {}

  start(): void {
    this.running = true;
  }

  send(message: RpcOutboundMessage): void {
    if (this.sendError) throw this.sendError;
    this.sent.push(message);
  }

  lastRequest(method: ClientRequest["method"]): ClientRequest {
    const message = this.sent.at(-1);
    if (!message || !("method" in message && "id" in message && message.method === method)) {
      throw new Error(`Expected the latest outbound request to be ${method}.`);
    }
    return message;
  }

  stop(): void {
    this.running = false;
  }

  isRunning(): boolean {
    return this.running;
  }

  emitLine(message: unknown): void {
    this.handlers.onLine(JSON.stringify(message));
  }

  emitRawLine(line: string): void {
    this.handlers.onLine(line);
  }

  emitLog(message: string): void {
    this.handlers.onLog(message);
  }

  emitExit(code: number | null = 0, signal: NodeJS.Signals | null = null): void {
    this.running = false;
    this.handlers.onExit(code, signal);
  }

  emitError(error: Error): void {
    this.handlers.onError(error);
  }
}

// A process can exit even when its event handler fails. Let the caller observe whether
// pending requests settle, the panel reports the cause, and another process can connect.
export function deliverProcessExit(transport: FakeTransport | undefined, code = 0): void {
  try {
    transport?.emitExit(code);
  } catch {
    // No further delivery from the terminated process.
  }
}

export function clientFixture(handlers: Partial<AppServerClientHandlers> = {}) {
  let transport: FakeTransport;
  const client = new AppServerClient({
    codexPath: "/bin/codex",
    cwd: "/vault",
    initializeParams: TEST_INITIALIZE_PARAMS,
    requestTimeoutMs: 500,
    handlers: {
      onLog: () => undefined,
      onExit: () => undefined,
      onNotification: () => undefined,
      onServerRequest: () => undefined,
      ...handlers,
    },
    transportFactory: (callbacks) => (transport = new FakeTransport(callbacks)),
  });
  return {
    client,
    get transport() {
      return transport;
    },
  };
}

export async function connectedClient(
  handlerOverrides: Partial<AppServerClientHandlers> = {},
): Promise<{ client: AppServerClient; transport: FakeTransport }> {
  const fixture = clientFixture(handlerOverrides);
  const connecting = fixture.client.connect();
  fixture.transport.emitLine({
    id: 1,
    result: { codexHome: "/tmp/codex", userAgent: "test", platformFamily: "unix", platformOs: "linux" } satisfies InitializeResponse,
  });
  await connecting;
  return { client: fixture.client, transport: fixture.transport };
}
