// @vitest-environment jsdom
/**
 * Each settings section retains its latest successful result and reports its own errors until recovery.
 *
 * ```ts
 * resources.refresh() // → a successful retry clears the section's error
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { CodexPanelSettingTab } from "../../../src/settings/host/tab.obsidian";
import { installObsidianDomShims } from "../../support/dom";
import { expectPresent } from "../../support/expect-present";
import { appServerThread, flushPromises, hook, model, settingsClient, settingsTabHost } from "../test-support";
import { definition } from "./details-refresh.model";

installObsidianDomShims();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/settings/host/tab-resources.ts#SettingsTabResources.refresh",
    "src/settings/ui/codex-hooks.tsx#CodexHooksContent",
    "src/settings/ui/archived-threads.tsx#ArchivedThreadsContent",
  ],
  async driver(failed, observe) {
    const models = [model("first-model")];
    const hooks = [hook({ statusMessage: "first hook" })];
    const threads = [appServerThread("first", "first archive")];
    const client = settingsClient({ models, hooks, threads });
    const tab = new CodexPanelSettingTab({} as never, {} as never, settingsTabHost({ client }));
    const text = () => tab.containerEl.textContent ?? "";
    const section = (first: boolean, next: boolean, key: string) => ({ first, next, error: text().includes(`${key} unavailable`) });
    const visible = () => {
      const modelOptions = Array.from(
        tab.containerEl.querySelectorAll('select:not([aria-hidden="true"]) option'),
        (option) => option.textContent,
      );
      return {
        models: section(modelOptions.includes("first-model"), modelOptions.includes("next-model"), "models"),
        hooks: section(text().includes("first hook"), text().includes("next hook"), "hooks"),
        archive: section(text().includes("first archive"), text().includes("next archive"), "archive"),
      };
    };
    const refresh = async () => {
      expectPresent(tab.containerEl.querySelector<HTMLElement>('[aria-label="Refresh Codex details"]')).click();
      await flushPromises();
    };
    try {
      tab.display();
      await flushPromises();
      observe("opened", visible());
      models[0] = model("next-model");
      hooks[0] = hook({ statusMessage: "next hook" });
      threads[0] = appServerThread("next", "next archive");
      const method = { models: "model/list", hooks: "hooks/list", archive: "thread/list" } as const;
      for (const key of failed) client.requestHandlers[method[key]].mockRejectedValueOnce(new Error(`${key} unavailable`));
      await refresh();
      observe("partial refresh", visible());
      await refresh();
      observe("retry", visible());
    } finally {
      tab.hide();
    }
  },
});
