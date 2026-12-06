import { beforeEach, vi } from "vitest";
import type { PanelThreadActivity } from "../src/domain/threads/activity";
import { CodexExecutionRuntime } from "../src/execution-runtime";
import { DEFAULT_SETTINGS } from "../src/settings/preferences";
import type { FakeTransport } from "./app-server/connection/fake-transport";
import { installAppServerTransport } from "./support/app-server-transport";

export const initialize = vi.fn();

export const rpcRequest = vi.fn();

export let transport: FakeTransport;

export function setupExecutionRuntime() {
  beforeEach(() => {
    installAppServerTransport((_options, nextTransport) => {
      transport = nextTransport;
      return (request) => (request.method === "initialize" ? initialize(request.params) : rpcRequest(request.method, request.params));
    });
    initialize.mockReset().mockResolvedValue({ codexHome: "/tmp/codex", platformFamily: "unix", platformOs: "macos", userAgent: "test" });
    rpcRequest.mockReset().mockImplementation((method: string) => {
      throw new Error(`Unexpected app-server request: ${method}`);
    });
  });
}

export function executionRuntime(
  onThreadFacts = vi.fn(),
  openPanelActivities = (): readonly PanelThreadActivity[] => [],
): CodexExecutionRuntime {
  return new CodexExecutionRuntime({
    app: { vault: { configDir: ".obsidian" } } as never,
    context: { codexPath: "codex", vaultPath: "/vault" },
    settings: () => ({ ...DEFAULT_SETTINGS }),
    workspace: { openPanelActivities } as never,
    onThreadFacts,
  });
}
