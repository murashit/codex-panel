import { vi } from "vitest";
import type CodexPanelPlugin from "../../src/main";
import { WorkspacePanelCoordinator } from "../../src/workspace/panel-coordinator";

export function panels(plugin: CodexPanelPlugin, lifetime = new AbortController()) {
  const coordinator = new WorkspacePanelCoordinator({
    app: plugin.app,
    notifyPanelActivityChanged: vi.fn(),
    workspaceSignal: () => lifetime.signal,
  });
  return Object.assign(coordinator, coordinator.forRuntime(lifetime.signal));
}
