// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { CodexPanelSettingTab } from "../../src/settings/host/tab.obsidian";
import { installObsidianDomShims } from "../support/dom";
import { expectPresent } from "../support/expect-present";
import { definition } from "./helper-preferences.model";
import { flushPromises, model, settingsClient, settingsTabHost } from "./test-support";

installObsidianDomShims();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/settings/ui/panel-helpers.tsx", "src/settings/ui/controls.obsidian.tsx#ObsidianDropdown"],
  async driver(helper, observe) {
    const isNaming = helper === "Automatic thread naming";
    const catalog = [model("alternate", ["medium"]), ...(isNaming ? [] : [model("chosen", ["high"])])];
    const modelKey = isNaming ? "threadNamingModel" : "rewriteSelectionModel";
    const effortKey = isNaming ? "threadNamingEffort" : "rewriteSelectionEffort";
    const host = settingsTabHost({ client: settingsClient({ models: catalog }), settings: { [modelKey]: "chosen", [effortKey]: "high" } });
    const tab = new CodexPanelSettingTab({} as never, {} as never, host);
    const select = (idx: number) =>
      expectPresent(
        Array.from(tab.containerEl.querySelectorAll(".setting-item"))
          .find((item) => item.querySelector(".setting-item-name")?.textContent === helper)
          ?.querySelectorAll<HTMLSelectElement>('select:not([aria-hidden="true"])')[idx],
      );
    const hasAlternate = () => Array.from(select(0).options).some((o) => o.value === "alternate");
    try {
      document.body.append(tab.containerEl);
      tab.display();
      await flushPromises();
      observe("catalog available", [select(0).value === "chosen", select(1).value === "high", hasAlternate()]);
      select(0).focus();
      catalog.length = 0;
      expectPresent(tab.containerEl.querySelector<HTMLElement>('[aria-label="Refresh Codex details"]')).click();
      await flushPromises();
      observe("catalog replaced", [
        select(0).value === "chosen",
        select(1).value === "high",
        !hasAlternate(),
        select(0) === document.activeElement,
      ]);
      const effort = select(1);
      const defaultOption = expectPresent(Array.from(effort.options).find((o) => o.textContent === "Codex default"));
      effort.value = defaultOption.value;
      effort.dispatchEvent(new Event("change"));
      await flushPromises();
      tab.hide();
      tab.display();
      await flushPromises();
      observe("reopened defaults", [
        host.settings.peek()[effortKey] === null,
        select(1).selectedOptions[0]?.textContent === "Codex default",
        select(0).value === "chosen",
      ]);
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  },
});
