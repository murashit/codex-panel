// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { onTestFinished } from "vitest";
import { CodexPanelSettingTab } from "../../../src/settings/host/tab.obsidian";
import { installObsidianDomShims } from "../../support/dom";
import { settingsTabHost } from "../test-support";
import { declarativeDefinitionByName, renderDeclarativeDefinition, setupTab } from "./tab.fixture";
import { definition } from "./tab.model";

installObsidianDomShims();

setupTab();

oracleProperty({
  ...definition,
  owns: ["src/settings/ui/secret-environment.obsidian.ts"],
  async driver(history, observe) {
    const stored = new Map<string, unknown>([["codex-panel:secret-environment", "corrupt"]]);
    const secrets = new Set(["first", "second"]);
    const app = {
      loadLocalStorage: (key: string) => stored.get(key),
      saveLocalStorage: (key: string, value: unknown) => stored.set(key, value),
      secretStorage: { listSecrets: () => [...secrets] },
    };
    const tab = new CodexPanelSettingTab(app as never, {} as never, settingsTabHost());
    onTestFinished(() => tab.hide());
    const name = "Secret environment variable mappings";
    const page = renderDeclarativeDefinition(declarativeDefinitionByName(tab.getSettingDefinitions(), name), name);
    const reset = page.querySelector("button");
    if (!reset) throw new Error("Missing reset action for corrupt mappings");
    reset.click();
    observe("reset", stored.get("codex-panel:secret-environment"));
    page.querySelector<HTMLButtonElement>('[aria-label="Add variable"]')?.click();
    const input = page.querySelector("input");
    if (!input) throw new Error("Missing variable name input");
    input.value = "TOKEN";
    input.dispatchEvent(new Event("change"));
    function selectSecret(id: string) {
      const select = page.querySelector("select");
      if (!select) throw new Error("Missing secret selector");
      select.value = id;
      select.dispatchEvent(new Event("change"));
    }
    const confirm = () => page.querySelector<HTMLButtonElement>('[aria-label="Link to Codex"]')?.click();
    const status = () => page.querySelector('[role="status"]:not([hidden])')?.textContent?.trim() ?? "";
    selectSecret("first");
    const beforeSave = status();
    if (history) secrets.delete("first");
    confirm();
    observe("first save", stored.get("codex-panel:secret-environment"));
    if (history) {
      const feedback = status();
      observe("failure shown", feedback.length > 0 && feedback !== beforeSave);
      selectSecret("second");
      confirm();
    }
    observe("saved", stored.get("codex-panel:secret-environment"));
  },
});
