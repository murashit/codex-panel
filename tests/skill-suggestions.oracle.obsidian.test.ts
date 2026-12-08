// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import { composerElement, connectedClient } from "./features/chat/host/view-connection-harness";
import { attachTestPanel, connectServer, setupPluginRuntimeIntegration, transport } from "./plugin-runtime.integration.fixture";
import { definition } from "./skill-suggestions.model";
import { changeInputValue, installObsidianDomShims } from "./support/dom";
import { leaf, pluginWithLeaves } from "./support/plugin-fixtures";

installObsidianDomShims();
setupPluginRuntimeIntegration();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/query/metadata-queries.ts#AppServerMetadataQueries.handleSkillsChanged",
    "src/features/chat/application/composer/suggestions.ts#activeSkillSuggestions",
    "src/features/chat/host/shell/display-resources.ts#observeSkillsResource",
  ],
  async driver(history, observe) {
    vi.useFakeTimers();
    const names = [history === "already matching" ? "oracle-first" : "unrelated"];
    const client = connectedClient({
      "skills/list": vi.fn(async () => ({
        data: [
          {
            cwd: "/vault",
            errors: [],
            skills: names.map((name) => ({
              name,
              description: "Writing assistant",
              scope: "repo",
              enabled: true,
              path: `/vault/skills/${name}`,
              pluginId: null,
            })),
          },
        ],
      })),
    });
    connectServer.mockReturnValue(client);
    const target = leaf();
    const plugin = await pluginWithLeaves([target]);
    const view = attachTestPanel(plugin, target);
    try {
      await view.onOpen();
      await view.surface.connect();
      const composer = composerElement(view);
      composer.focus();
      changeInputValue(composer, "Use $oracle");
      const choices = () => [...view.containerEl.querySelectorAll<HTMLElement>(".codex-panel__composer-suggestion")];
      const labels = () =>
        choices()
          .map((choice) => choice.querySelector(".codex-panel__suggestion-label")?.textContent)
          .sort();
      await vi.advanceTimersByTimeAsync(1);
      observe("before installation", labels());
      names.push("oracle-next");
      transport.emitLine({ method: "skills/changed", params: {} });
      await vi.advanceTimersByTimeAsync(1);
      observe("after notification", labels());
      const selected = choices().find((choice) => choice.querySelector(".codex-panel__suggestion-label")?.textContent === "$oracle-next");
      selected?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      await vi.advanceTimersByTimeAsync(1);
      observe("selected in composer", composer.value.trimEnd());
    } finally {
      await view.onClose();
      plugin.runtime.reset();
      vi.useRealTimers();
    }
  },
});
