// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { CodexPanelSettingTab } from "../../src/settings/host/tab.obsidian";
import { installObsidianDomShims } from "../support/dom";
import { definition } from "./archived-thread-identity.model";
import { appServerThread, flushPromises, settingsClient, settingsTabHost } from "./test-support";

installObsidianDomShims();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/settings/ui/archived-threads.tsx#ArchivedThreadList", "src/settings/ui/archived-threads.tsx#ArchivedThreadRow"],
  async driver({ action, reverse }, observe) {
    const chosen = "019cffff-3429-72bd-b8cb-78f48efaa9ab";
    const neighbor = "019cffff-0701-7a8b-84ab-271da04b8cbd";
    const records = [chosen, neighbor].map((id) => appServerThread(id, "Release notes"));
    const client = settingsClient({ threads: reverse ? records.reverse() : records });
    const tab = new CodexPanelSettingTab({} as never, {} as never, settingsTabHost({ client }));
    const requests = () =>
      client.request.mock.calls.flatMap(([method, params]) => {
        if (method !== "thread/unarchive" && method !== "thread/delete") return [];
        const id = (params as { threadId: string }).threadId;
        return [[method === "thread/unarchive" ? "restore" : "delete", id === chosen ? "chosen" : id]];
      });
    // Use the visible identifier, not array order, private row state, or an exact abbreviation.
    const target = () => {
      const rows = Array.from(tab.containerEl.querySelectorAll(".setting-item")).filter((row) => !row.querySelector(".setting-item"));
      const matches = rows.filter((row) => {
        const text = row.textContent ?? "";
        // A visually marked suffix is meaningful even when that short fragment occurs
        // elsewhere in the neighbor's ID (e.g. "…b" vs "…d").
        const suffixes = text.toLowerCase().match(/(?<=…|\.\.\.)[a-f0-9-]+\b/g) ?? [];
        return (
          suffixes.some((suffix) => chosen.endsWith(suffix) && !neighbor.endsWith(suffix)) ||
          (text.match(/\b[0-9a-f]+(?:-[0-9a-f]+)*\b/gi) ?? []).some((part) => {
            const id = part.toLowerCase();
            return chosen.includes(id) && !neighbor.includes(id);
          })
        );
      });
      return matches.length === 1 ? matches[0] : undefined;
    };
    try {
      tab.display();
      await flushPromises();
      observe("identifiable row", !!target());
      const controls = (row?: Element) => Array.from(row?.querySelectorAll<HTMLElement>("button,[aria-label]") ?? []);
      const name = (control: HTMLElement) => control.getAttribute("aria-label") || control.textContent || "";
      const click = () =>
        controls(target())
          .find((control) => (action === "restore" ? /restore/i : /delet|confirm/i).test(name(control)))
          ?.click();
      const presentation = (row?: Element) => row && [row.textContent, ...controls(row).map(name)].join("\n");
      const before = presentation(target());
      click();
      await flushPromises();
      if (action === "delete") {
        observe("confirmation", {
          identifiable: !!target() && presentation(target()) !== before,
          requests: requests(),
        });
        click();
        await flushPromises();
      }
      observe("action", requests());
    } finally {
      tab.hide();
    }
  },
});
