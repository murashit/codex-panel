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

    observe("reset control", reset?.textContent);
    reset?.click();
    observe("reset", stored.get("codex-panel:secret-environment"));
    page.querySelector<HTMLButtonElement>('[aria-label="Add variable"]')?.click();
    const input = page.querySelector("input");
    const select = page.querySelector("select");
    const confirm = page.querySelector<HTMLButtonElement>('[aria-label="Link to Codex"]');
    if (!input || !select || !confirm) throw new Error("Missing secret mapping editor");
    input.value = "TOKEN";
    input.dispatchEvent(new Event("change"));
    select.value = "first";
    select.dispatchEvent(new Event("change"));

    if (history) secrets.delete("first");
    confirm.click();
    observe("first save", [
      stored.get("codex-panel:secret-environment"),
      page.querySelector('[role="status"]')?.textContent?.includes("no longer") ?? false,
    ]);
    if (history) {
      select.value = "second";
      select.dispatchEvent(new Event("change"));
      confirm.click();
    }
    observe("saved", stored.get("codex-panel:secret-environment"));
  },
});
