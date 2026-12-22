// @vitest-environment jsdom
/**
 * A secret mapping stores a validated ID. Renaming the variable keeps its selection, and broken mappings
 * can be repaired.
 *
 * ```ts
 * saveButton.click() // → a secret removed before commit cannot be linked
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { onTestFinished } from "vitest";
import { CodexPanelSettingTab } from "../../../src/settings/host/tab.obsidian";
import { installObsidianDomShims } from "../../support/dom";
import { settingsTabHost } from "../test-support";
import {
  declarativeDefinitionByName,
  exerciseCompetingRows,
  exerciseEmptyKeychain,
  renderDeclarativeDefinition,
  setupTab,
} from "./tab.fixture";
import { definition } from "./tab.model";

installObsidianDomShims();

setupTab();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/settings/ui/secret-environment.obsidian.ts"],
  async driver(history, observe) {
    const stored = new Map<string, unknown>([["codex-panel:secret-environment", "corrupt"]]);
    const renameMapped = history === "rename preserving secret" || history === "replace a missing saved secret";
    const existing =
      renameMapped ||
      history === "another row during an edit" ||
      ["existing mapping", "cancel then unlink", "keychain unavailable", "name collision then retry"].includes(history);
    let keychainAvailable = true;
    if (existing)
      stored.set("codex-panel:secret-environment", [
        { name: "TOKEN", secretId: "first" },
        { name: "OTHER", secretId: "stable" },
      ]);
    const empty = history === "empty keychain then retry";
    if (empty) stored.set("codex-panel:secret-environment", []);
    const secrets = new Set(empty ? [] : ["first", "second", "stable"]);
    if (history === "replace a missing saved secret") secrets.delete("first");
    const mappings = () => {
      const value = stored.get("codex-panel:secret-environment");
      return Array.isArray(value) ? [...value].sort((a, b) => String(a.name).localeCompare(String(b.name))) : value;
    };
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
    if (history === "another row during an edit") {
      exerciseCompetingRows(page, mappings, observe);
      return;
    }
    if (empty) {
      exerciseEmptyKeychain(page, () => secrets.add("second"), mappings, observe);
      return;
    }
    if (existing) {
      const row = Array.from(page.querySelectorAll(".setting-item")).find(
        (entry) => entry.querySelector(".setting-item-name")?.textContent === "TOKEN",
      );
      row?.querySelector<HTMLButtonElement>('[aria-label="Edit variable"]')?.click();
      if (renameMapped) {
        const field = page.querySelector<HTMLInputElement>('[aria-label="Environment variable name"]');
        const selector = page.querySelector<HTMLSelectElement>('[aria-label="Existing Obsidian secret"]');
        const save = () => page.querySelector<HTMLButtonElement>('[aria-label="Save changes"]')?.click();
        if (!field || !selector) throw new Error("Missing mapping editor");
        field.value = "RENAMED";
        field.dispatchEvent(new Event("change"));
        save();
        observe("rename without reselecting a secret", mappings());
        if (history === "replace a missing saved secret") {
          observe("can choose a replacement", !selector.disabled);
          selectSecret("second");
          save();
          observe("rename after explicit selection", mappings());
        }
        return;
      }
      selectSecret("second");
      if (history === "cancel then unlink") {
        page.querySelector<HTMLButtonElement>('[aria-label="Cancel"]')?.click();
        observe("cancel retained mappings", mappings());
        row?.querySelector<HTMLButtonElement>('[aria-label="Unlink variable"]')?.click();
        observe("unlink retained other mapping", mappings());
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
          mappings: mappings(),
        });
        rename("NEW_TOKEN");
        observe("corrected name", mappings());
        return;
      }
      if (history === "keychain unavailable") {
        keychainAvailable = false;
        page.querySelector<HTMLButtonElement>('[aria-label="Save changes"]')?.click();
        observe("verification failed", {
          reported: !!page.querySelector('[role="status"]')?.textContent?.trim(),
          mappings: mappings(),
        });
        return;
      }
      page.querySelector<HTMLButtonElement>('[aria-label="Save changes"]')?.click();
      observe("edited mappings", mappings());
      return;
    }
    const reset = page.querySelector("button");
    if (!reset) throw new Error("Missing reset action for corrupt mappings");
    reset.click();
    observe("reset", mappings());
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
    observe("first save", mappings());
    if (history === "removed") {
      const feedback = status();
      observe("failure shown", feedback.length > 0 && feedback !== beforeSave);
      selectSecret("second");
      confirm();
    }
    observe("saved", mappings());
  },
});
