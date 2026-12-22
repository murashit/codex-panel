// @vitest-environment jsdom
/**
 * A focused field keeps its edited draft through external updates. A closed field cannot commit later
 * edits.
 *
 * ```ts
 * field.blur() // → an untouched preference keeps the external value
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { render } from "preact";
import { act } from "preact/test-utils";
import { CodexPanelSettingTab } from "../../src/settings/host/tab.obsidian";
import { ObsidianCommitTextInput } from "../../src/settings/ui/controls.obsidian";
import { deferred } from "../support/async";
import { changeInputValue, installObsidianDomShims } from "../support/dom";
import { expectPresent } from "../support/expect-present";
import { definition, textPreferences } from "./controls.model";
import { flushPromises, settingsTabHost } from "./test-support";

installObsidianDomShims();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/settings/ui/controls.obsidian.tsx#ObsidianCommitTextInput",
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.commitTextDefinition",
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.setPreference",
    "src/settings/host/tab.obsidian.tsx#CodexPanelSettingTab.queueSettingsUpdate",
  ],
  async driver(history, observe) {
    const host = document.body.appendChild(document.createElement("div"));
    if (
      history === "accept external value with Enter" ||
      history === "leave after reload" ||
      history === "leave untouched during reload" ||
      history === "choose original while save is queued"
    ) {
      const storage = settingsTabHost({ settings: { codexPath: "original" } });
      const entered = deferred(),
        finish = deferred();
      const tab = new CodexPanelSettingTab({} as never, {} as never, {
        ...storage,
        reloadSettings: async () => {
          entered.resolve();
          await finish.promise;
          storage.settings.value = { ...storage.settings.peek(), codexPath: "external" };
          return null;
        },
      });
      host.append(tab.containerEl);
      tab.display();
      const field = () => expectPresent(tab.containerEl.querySelector<HTMLInputElement>('input[placeholder="codex"]'));
      try {
        const input = field();
        input.focus();
        const reloading = tab.reloadSettings();
        await entered.promise;
        if (history === "choose original while save is queued") {
          changeInputValue(input, "next");
          input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
          input.blur();
          observe("while saving", input.value);
          input.focus();
          changeInputValue(input, "original");
        }
        if (history !== "leave after reload" && history !== "accept external value with Enter") input.blur();
        finish.resolve();
        await reloading;
        await flushPromises();
        if (history === "leave after reload") input.blur();
        if (history === "accept external value with Enter") input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
        await flushPromises();
        observe("after external reload", [storage.settings.peek().codexPath, field().value]);
      } finally {
        tab.hide();
        host.remove();
      }
      return;
    }
    const preference = textPreferences.find(({ label }) => label === history);
    if (preference) {
      const storage = settingsTabHost();
      const tab = new CodexPanelSettingTab({} as never, {} as never, {
        ...storage,
        reloadSettings: async () => {
          storage.settings.value = { ...storage.settings.peek(), [preference.key]: "external value", showToolbar: false };
          return null;
        },
      });
      host.append(tab.containerEl);
      const field = () => {
        const row = [...tab.containerEl.querySelectorAll(".setting-item")].find(
          (item) => item.querySelector(".setting-item-name")?.textContent === preference.label,
        );
        return expectPresent(row?.querySelector("input"));
      };
      try {
        tab.display();
        const input = field();
        input.focus();
        changeInputValue(input, `  ${preference.value}  `);
        await tab.reloadSettings();
        await flushPromises();
        observe("focused draft", field() === document.activeElement ? field().value : null);
        field().blur();
        await flushPromises();
        observe("saved field", [storage.settings.peek()[preference.key], storage.settings.peek().showToolbar === false]);
        tab.hide();
        tab.display();
        observe("reopened field", field().value);
      } finally {
        tab.hide();
        host.remove();
      }
      return;
    }
    const committed: string[] = [];
    const show = (value: string) =>
      act(() =>
        render(
          <ObsidianCommitTextInput value={value} placeholder="Path" normalizeValue={(s) => s.trim()} onCommit={(s) => committed.push(s)} />,
          host,
        ),
      );
    try {
      await show("old");
      const input = expectPresent(host.querySelector("input"));
      input.focus();
      input.value = " draft ";
      await show("external");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true }));
      observe("editing", [input.value, [...committed]]);
      if (history === "blur") input.blur();
      else input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      observe("commit", [input.value, [...committed]]);
      if (history === "blur") {
        await show("external after commit");
        observe("unfocused input", input.value);
      }
      await act(() => render(null, host));
      input.value = "retired";
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      input.dispatchEvent(new Event("blur"));
      observe("retired", committed);
    } finally {
      await act(() => render(null, host));
      host.remove();
    }
  },
});
