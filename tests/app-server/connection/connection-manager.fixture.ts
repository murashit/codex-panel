import { AppServerClient } from "../../../src/app-server/connection/client";
import type { ConnectionManager } from "../../../src/app-server/connection/connection-manager";
import { FakeTransport, TEST_INITIALIZE_PARAMS } from "./fake-transport";

type AppServerClientFactory = NonNullable<ConstructorParameters<typeof ConnectionManager>[2]>;

export function testClientFactory(options: {
  requestTimeoutMs?: number;
  onTransport: (transport: FakeTransport) => void;
}): AppServerClientFactory {
  return (launch, handlers) =>
    new AppServerClient({
      ...launch,
      handlers,
      initializeParams: TEST_INITIALIZE_PARAMS,
      requestTimeoutMs: options.requestTimeoutMs ?? 500,
      transportFactory: (transportHandlers) => {
        const transport = new FakeTransport(transportHandlers);
        options.onTransport(transport);
        return transport;
      },
    });
}
