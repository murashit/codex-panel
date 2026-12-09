import { CodexPanelSettingTab } from "../../src/settings/host/tab.obsidian";
import { notices } from "../mocks/obsidian";
import { deferred } from "../support/async";
import { expectPresent } from "../support/expect-present";
import { flushPromises, settingsTabHost } from "./test-support";

export async function retryFailedEdit(observe: (checkpoint: string, value: unknown) => void) {
  const entered = deferred<void>();
  const fail = deferred<void>();
  let rejectNext = true;
  const reason = "settings disk full";
  const storage = settingsTabHost({
    settings: { showToolbar: true, referenceActiveNoteOnSend: false, archiveExportTags: "before" },
    saveSettings: async () => {
      if (!rejectNext) return;
      rejectNext = false;
      entered.resolve();
      await fail.promise;
      throw new Error(reason);
    },
  });
  const tab = new CodexPanelSettingTab({} as never, {} as never, {
    ...storage,
    reloadSettings: async () => {
      storage.settings.value = { ...storage.settings.peek(), archiveExportTags: "external" };
      return null;
    },
  });
  const toggle = (label: string) => {
    const row = [...tab.containerEl.querySelectorAll(".setting-item")].find(
      (el) => el.querySelector(".setting-item-name")?.textContent === label,
    );
    return expectPresent(row?.querySelector<HTMLInputElement>("input"));
  };
  const toolbar = "Show chat toolbar";
  const reference = "Reference active file on send";
  const edit = (label: string, value: boolean) => {
    const field = toggle(label);
    field.checked = value;
    field.dispatchEvent(new Event("change"));
  };
  const visibleAndStored = () => {
    const { showToolbar, referenceActiveNoteOnSend, archiveExportTags } = storage.settings.peek();
    return [toggle(toolbar).checked, toggle(reference).checked, showToolbar, referenceActiveNoteOnSend, archiveExportTags];
  };
  const start = notices.length;
  try {
    tab.display();
    await tab.reloadSettings();
    await flushPromises();
    edit(toolbar, false);
    await entered.promise;
    edit(reference, true);
    fail.resolve();
    await flushPromises();
    observe("failed edit and queued neighbor", {
      fields: visibleAndStored(),
      reported: notices.slice(start).some((message) => message.includes(reason)),
    });
    edit(toolbar, false);
    await flushPromises();
    observe("successful retry", visibleAndStored());
  } finally {
    tab.hide();
  }
}
