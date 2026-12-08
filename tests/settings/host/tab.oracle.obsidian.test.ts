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
  check: definition.check,
  owns: ["src/settings/ui/secret-environment.obsidian.ts"],
  async driver(history, observe) {
    const stored = new Map<string, unknown>([["codex-panel:secret-environment", "corrupt"]]);
    const existing = ["existing mapping", "cancel then unlink", "keychain unavailable", "name collision then retry"].includes(history);
    let keychainAvailable = true;
    if (existing)
      stored.set("codex-panel:secret-environment", [
        { name: "TOKEN", secretId: "first" },
        { name: "OTHER", secretId: "stable" },
      ]);
    const secrets = new Set(["first", "second", "stable"]);
    const app = {
      loadLocalStorage: (key: string) => stored.get(key),
      saveLocalStorage: (key: string, value: unknown) => stored.set(key, value),
      secretStorage: {
        listSecrets: () => {
          if (!keychainAvailable) throw new Error("Keychain locked");
          return [...secrets];
        },
      },
    };
    const tab = new CodexPanelSettingTab(app as never, {} as never, settingsTabHost());
    onTestFinished(() => tab.hide());
    const name = "Secret environment variable mappings";
    const page = renderDeclarativeDefinition(declarativeDefinitionByName(tab.getSettingDefinitions(), name), name);
    if (existing) {
      const row = Array.from(page.querySelectorAll(".setting-item")).find(
        (entry) => entry.querySelector(".setting-item-name")?.textContent === "TOKEN",
      );
      row?.querySelector<HTMLButtonElement>('[aria-label="Edit variable"]')?.click();
      selectSecret("second");
      if (history === "cancel then unlink") {
        page.querySelector<HTMLButtonElement>('[aria-label="Cancel"]')?.click();
        observe("cancel retained mappings", stored.get("codex-panel:secret-environment"));
        row?.querySelector<HTMLButtonElement>('[aria-label="Unlink variable"]')?.click();
        observe("unlink retained other mapping", stored.get("codex-panel:secret-environment"));
        return;
      }
      if (history === "name collision then retry") {
        const rename = (value: string) => {
          const name = page.querySelector<HTMLInputElement>('[aria-label="Environment variable name"]');
          if (!name) return;
          name.value = value;
          name.dispatchEvent(new Event("change"));
          page.querySelector<HTMLButtonElement>('[aria-label="Save changes"]')?.click();
        };
        rename("other");
        observe("duplicate name", {
          reported: !!page.querySelector('[role="status"]')?.textContent?.trim(),
          mappings: stored.get("codex-panel:secret-environment"),
        });
        rename("NEW_TOKEN");
        observe("corrected name", stored.get("codex-panel:secret-environment"));
        return;
      }
      if (history === "keychain unavailable") {
        keychainAvailable = false;
        page.querySelector<HTMLButtonElement>('[aria-label="Save changes"]')?.click();
        observe("verification failed", {
          reported: !!page.querySelector('[role="status"]')?.textContent?.trim(),
          mappings: stored.get("codex-panel:secret-environment"),
        });
        return;
      }
      page.querySelector<HTMLButtonElement>('[aria-label="Save changes"]')?.click();
      const mappings = stored.get("codex-panel:secret-environment");
      observe(
        "edited mappings",
        Array.isArray(mappings) ? [...mappings].sort((a, b) => String(a.name).localeCompare(String(b.name))) : mappings,
      );
      return;
    }
    const reset = page.querySelector("button");
    if (!reset) throw new Error("Missing reset action for corrupt mappings");
    reset.click();
    observe("reset", stored.get("codex-panel:secret-environment"));
    page.querySelector<HTMLButtonElement>('[aria-label="Add variable"]')?.click();
    const input = page.querySelector("input");
    if (!input) throw new Error("Missing variable name input");
    const nameVariable = () => {
      input.value = "TOKEN";
      input.dispatchEvent(new Event("change"));
    };
    function selectSecret(id: string) {
      const select = page.querySelector("select");
      if (!select) throw new Error("Missing secret selector");
      select.value = id;
      select.dispatchEvent(new Event("change"));
    }
    const confirm = () => page.querySelector<HTMLButtonElement>('[aria-label="Link to Codex"]')?.click();
    const status = () => page.querySelector('[role="status"]:not([hidden])')?.textContent?.trim() ?? "";
    const link = () => page.querySelector<HTMLButtonElement>('[aria-label="Link to Codex"]');
    if (history === "choose secret before naming") selectSecret("first");
    else nameVariable();
    observe("incomplete link", link()?.disabled);
    if (history === "choose secret before naming") nameVariable();
    else selectSecret("first");
    observe("complete link", link()?.disabled === false);
    const beforeSave = status();
    if (history === "removed") secrets.delete("first");
    confirm();
    observe("first save", stored.get("codex-panel:secret-environment"));
    if (history === "removed") {
      const feedback = status();
      observe("failure shown", feedback.length > 0 && feedback !== beforeSave);
      selectSecret("second");
      confirm();
    }
    observe("saved", stored.get("codex-panel:secret-environment"));
  },
});
