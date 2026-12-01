import { vi } from "vitest";
import * as client from "../../src/app-server/connection/client";
import type { RpcOutboundMessage } from "../../src/app-server/connection/rpc-messages";
import type { AppServerTransportHandlers } from "../../src/app-server/connection/transport";
import type { ClientRequest } from "../../src/generated/app-server/ClientRequest";
import { FakeTransport } from "../app-server/connection/fake-transport";

type ServeRequests = (options: client.AppServerClientOptions, transport: FakeTransport) => (request: ClientRequest) => unknown;

class RespondingTransport extends FakeTransport {
  private readonly respond: (request: ClientRequest) => unknown;

  constructor(handlers: AppServerTransportHandlers, options: client.AppServerClientOptions, serve: ServeRequests) {
    super(handlers);
    this.respond = serve(options, this);
  }

  override send(message: RpcOutboundMessage): void {
    super.send(message);
    if ("method" in message && "id" in message) void this.reply(message);
  }

  private async reply(request: ClientRequest): Promise<void> {
    try {
      const result = await this.respond(request);
      this.emitLine({ id: request.id, result });
    } catch (error) {
      this.emitLine({ id: request.id, error: { code: -32000, message: error instanceof Error ? error.message : String(error) } });
    }
  }
}

// Route the real client's requests to the in-memory server at the subprocess boundary.
export function installAppServerTransport(serve: ServeRequests): void {
  const ActualClient = client.AppServerClient;
  vi.spyOn(client, "AppServerClient").mockImplementation(
    class extends ActualClient {
      constructor(options: client.AppServerClientOptions) {
        super({ ...options, transportFactory: (handlers) => new RespondingTransport(handlers, options, serve) });
      }
    },
  );
}
