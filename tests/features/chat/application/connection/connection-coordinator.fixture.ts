import { vi } from "vitest";
import {
  type ChatConnectionCoordinatorHost,
  createChatConnectionCoordinator,
} from "../../../../../src/features/chat/application/connection/connection-coordinator";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";

export type ChatConnectionPort = ChatConnectionCoordinatorHost["connection"];

export function createCoordinatorHarness({ connected = false, canConnect = true } = {}) {
  const sessionActor = createChatSessionActor();
  let isConnected = connected;
  const connect = vi.fn().mockImplementation(async () => {
    isConnected = true;
    return { codexHome: "/codex", platformFamily: "unix", platformOs: "macos", userAgent: "test" };
  });
  const connection: ChatConnectionPort = {
    connect,
    isConnected: () => isConnected,
  };
  const ensureAppServerMetadata = vi.fn().mockResolvedValue(null);
  const refreshAppServerMetadata = vi.fn().mockResolvedValue(null);
  const refreshToolInventory = vi.fn().mockResolvedValue(undefined);
  const host: ChatConnectionCoordinatorHost = {
    sessionActor,
    connection,
    canConnect: () => canConnect,
    ensureAppServerMetadata,
    refreshAppServerMetadata,
    refreshToolInventory,
    ensureSharedThreads: vi.fn().mockResolvedValue(undefined),
    refreshSharedThreads: vi.fn().mockResolvedValue(undefined),
    refreshTabHeader: vi.fn(),
    setStatus: vi.fn(),
    addSystemMessage: vi.fn(),
    isStaleConnectionError: () => false,
    notifyConnectionFailed: vi.fn(),
  };
  return {
    connect,
    coordinator: createChatConnectionCoordinator(host),
    host,
    ensureAppServerMetadata,
    refreshAppServerMetadata,
    refreshToolInventory,
    setConnected: (value: boolean) => {
      isConnected = value;
    },
    sessionActor,
  };
}
