// @vitest-environment jsdom
import { expect, it } from "vitest";
import { CodexPanelSettingTab } from "../../src/settings/host/tab.obsidian";
import { installObsidianDomShims } from "../support/dom";
import { expectPresent } from "../support/expect-present";
import { flushPromises, model, settingsClient, settingsTabHost } from "./test-support";

installObsidianDomShims();

it.each(["Automatic thread naming", "Selection rewrite"])(
  "%s keeps the saved model and focus through a catalog refresh, then clears only the effort on reset",
  async (helper) => {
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
      expect(select(0).value).toBe("chosen");
      expect(select(1).value).toBe("high");
      expect(hasAlternate()).toBe(true);
      select(0).focus();
      catalog.length = 0;
      expectPresent(tab.containerEl.querySelector<HTMLElement>('[aria-label="Refresh Codex details"]')).click();
      await flushPromises();
      expect(select(0).value).toBe("chosen");
      expect(select(1).value).toBe("high");
      expect(hasAlternate()).toBe(false);
      expect(select(0).ariaLabel).toBe(`${helper} model`);
      expect(select(1).ariaLabel).toBe(`${helper} reasoning effort`);
      expect(document.activeElement).toBe(select(0));
      const effort = select(1);
      const defaultOption = expectPresent(Array.from(effort.options).find((o) => o.textContent === "Codex default"));
      effort.value = defaultOption.value;
      effort.dispatchEvent(new Event("change"));
      await flushPromises();
      tab.hide();
      tab.display();
      await flushPromises();
      expect(host.settings.peek()[effortKey]).toBeNull();
      expect(select(1).selectedOptions[0]?.textContent).toBe("Codex default");
      expect(host.settings.peek()[modelKey]).toBe("chosen");
      expect(select(0).value).toBe("chosen");
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  },
);
