import { beforeEach, onTestFinished, vi } from "vitest";
import type { ClientRequestParams } from "../src/app-server/connection/rpc-messages";
import type { CodexChatHost } from "../src/features/chat/host/contracts";
import { CodexChatView } from "../src/features/chat/host/view.obsidian";
import type CodexPanelPlugin from "../src/main";
import type { FakeTransport } from "./app-server/connection/fake-transport";
import { connectedClient, resumedThread } from "./features/chat/host/view-connection-harness";
import { installAppServerTransport } from "./support/app-server-transport";
import { attachChatHost, chatView, type TestLeaf } from "./support/plugin-fixtures";

export const connectServer = vi.fn();

export function threadCatalog(plugin: CodexPanelPlugin) {
  return currentChatHost(plugin).threadCatalog;
}

export let transport: FakeTransport;

export function currentChatHost(plugin: CodexPanelPlugin): CodexChatHost {
  return attachChatHost(plugin.runtime);
}

export function setupPluginRuntimeIntegration() {
  beforeEach(() => {
    vi.useRealTimers();
    connectServer.mockReset().mockImplementation(() => connectedClient());
    installAppServerTransport(({ codexPath, cwd }, nextTransport) => {
      transport = nextTransport;
      let server: ReturnType<typeof connectedClient>;
      return async (request) => {
        if (request.method === "initialize") {
          server = await connectServer(codexPath, cwd);
          return { codexHome: "/tmp/codex", platformFamily: "unix", platformOs: "macos", userAgent: "test" };
        }
        return server.request(request.method, request.params);
      };
    });
  });
}

export function resumeThreadId(params: unknown): string {
  return (params as ClientRequestParams<"thread/resume">).threadId;
}

export function resumeRequestedThread(respond = (id: string) => Promise.resolve(resumedThread(id))) {
  return vi.fn((params: unknown) => respond(resumeThreadId(params)));
}

export function attachTestPanel(plugin: CodexPanelPlugin, target: TestLeaf) {
  const view = chatView(CodexChatView, target, plugin.runtime);
  target.view = view;
  onTestFinished(async () => {
    await view.onClose();
    plugin.runtime.reset();
  });
  return view;
}
