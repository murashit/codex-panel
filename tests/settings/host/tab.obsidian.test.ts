// @vitest-environment jsdom

import { Setting, type SettingDefinition, type SettingDefinitionItem } from "obsidian";
import { act } from "preact/test-utils";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { modelMetadataFromCatalogModels } from "../../../src/app-server/protocol/catalog";
import { CodexPanelSettingTab } from "../../../src/settings/host/tab.obsidian";
import { DEFAULT_SETTINGS } from "../../../src/settings/preferences";
import { notices } from "../../mocks/obsidian";
import { deferred } from "../../support/async";
import { installObsidianDomShims } from "../../support/dom";
import {
  expectRequestTimes,
  flushPromises,
  hook,
  model,
  panelThread,
  requestMethods,
  type SettingsTabHostOptions,
  settingsClient,
  settingsContextClientMock,
  settingsTabHost,
  useContextClients,
} from "../test-support";

installObsidianDomShims();

describe("settings tab", () => {
  beforeEach(() => {
    settingsContextClientMock.mockReset();
    notices.length = 0;
  });

  it("publishes searchable native preferences through their declared control keys without loading dynamic data", async () => {
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    const tab = newSettingsTab({ saveSettings });
    const definitions = tab.getSettingDefinitions();

    const changes = [
      ["Show chat toolbar", "showToolbar", false],
      ["Temporary by default", "newConversationsEphemeral", true],
      ["Send shortcut", "sendShortcut", "mod-enter"],
      ["Scroll conversation from composer line edges", "scrollThreadFromComposerEdges", true],
      ["Reference active file on send", "referenceActiveNoteOnSend", true],
      ["Save note by default", "archiveExportEnabled", true],
    ] as const;
    for (const [name, key, value] of changes) {
      const definition = declarativeDefinitionByName(definitions, name);
      if (!definition?.control) throw new Error(`Missing declarative ${name} control`);
      for (const eligible of [definition.searchable, definition.visible]) {
        expect(typeof eligible === "function" ? eligible() : eligible).not.toBe(false);
      }
      expect(definition.control.key).toBe(key);

      await tab.setControlValue(definition.control.key, value);

      expect(tab.getControlValue(definition.control.key)).toBe(value);
      expect(saveSettings).toHaveBeenLastCalledWith(expect.objectContaining({ [key]: value }));
    }

    expect(saveSettings).toHaveBeenCalledTimes(changes.length);
    expect(settingsContextClientMock).not.toHaveBeenCalled();
  });

  it("publishes model and effort changes from a representative declarative helper renderer", async () => {
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    useContextClients(settingsClient());
    const tab = newSettingsTab({
      saveSettings,
      modelsSnapshot: modelMetadataFromCatalogModels([model("gpt-5.5", false, false, ["extreme"])]),
    });
    const helper = declarativeDefinitionByName(tab.getSettingDefinitions(), "Automatic thread naming");
    const container = renderDeclarativeDefinition(helper, "Automatic thread naming");

    const modelSelect = container.querySelectorAll("select")[0];
    if (!modelSelect) throw new Error("Missing declarative helper model dropdown");
    modelSelect.value = "gpt-5.5";
    modelSelect.dispatchEvent(new Event("change"));
    await flushPromises();

    const effortSelect = container.querySelectorAll("select")[1];
    if (!effortSelect) throw new Error("Missing declarative helper effort dropdown");
    effortSelect.value = "extreme";
    effortSelect.dispatchEvent(new Event("change"));
    await flushPromises();

    expect(saveSettings).toHaveBeenNthCalledWith(1, expect.objectContaining({ threadNamingModel: "gpt-5.5" }));
    expect(saveSettings).toHaveBeenNthCalledWith(2, expect.objectContaining({ threadNamingEffort: "extreme" }));
  });

  it.each([
    {
      name: "Attachment folder",
      key: "attachmentFolder",
      inputValue: "  Attachments/Chat  ",
      value: "Attachments/Chat",
    },
    {
      name: "Saved note tags",
      key: "archiveExportTags",
      inputValue: "  codex, research  ",
      value: "codex, research",
    },
    {
      name: "Saved note filename",
      key: "archiveExportFilenameTemplate",
      inputValue: "  {{date}} {{title}}.md  ",
      value: "{{date}} {{title}}.md",
    },
    {
      name: "Saved note folder",
      key: "archiveExportFolderTemplate",
      inputValue: "   ",
      value: DEFAULT_SETTINGS.archiveExportFolderTemplate,
    },
  ])("normalizes and publishes the declarative $name field", async ({ name, key, inputValue, value }) => {
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    useContextClients(settingsClient());
    const tab = newSettingsTab({ saveSettings });
    const definition = declarativeDefinitionByName(tab.getSettingDefinitions(), name);
    const container = renderDeclarativeDefinition(definition, name);
    const input = container.querySelector("input");
    if (!input) throw new Error(`Missing declarative ${name} input`);

    input.value = inputValue;
    const composingEnter = new KeyboardEvent("keydown", { key: "Enter", isComposing: true, cancelable: true });
    input.dispatchEvent(composingEnter);
    await flushPromises();

    expect(composingEnter.defaultPrevented).toBe(false);
    expect(saveSettings).not.toHaveBeenCalled();
    expect(input.value).toBe(inputValue);
    input.dispatchEvent(new Event("blur"));
    await flushPromises();

    expect(saveSettings).toHaveBeenCalledWith(expect.objectContaining({ [key]: value }));
    expect(input.value).toBe(value);
  });

  it("restores a thread through the declarative archived threads callback", async () => {
    const client = settingsClient();
    useContextClients(client);
    const tab = newSettingsTab({
      archivedSnapshot: [panelThread({ id: "thread-archived", preview: "Archived thread", archived: true })],
    });
    const archived = declarativeDefinitionByName(tab.getSettingDefinitions(), "Archived threads content");
    const container = renderDeclarativeDefinition(archived, "Archived threads content");
    const restore = container.querySelector<HTMLElement>('[aria-label="Restore thread"]');
    if (!restore) throw new Error("Missing declarative archived-thread restore action");

    restore.click();
    await flushPromises();

    expect(client.request).toHaveBeenCalledWith("thread/unarchive", { threadId: "thread-archived" });
  });

  it("auto-loads dynamic sections once and keeps one global refresh button", async () => {
    const client = settingsClient();
    const fetchModels = vi.fn().mockResolvedValue(modelMetadataFromCatalogModels([model("gpt-5.5")]));
    useContextClients(client);
    const tab = newSettingsTab({ fetchModels });

    tab.display();
    await flushPromises();

    expect(settingsContextClientMock).toHaveBeenCalledTimes(1);
    expect(fetchModels).toHaveBeenCalledTimes(1);
    expectRequestTimes(client, "hooks/list", 1);

    tab.display();
    await flushPromises();

    expect(settingsContextClientMock).toHaveBeenCalledTimes(1);
    expect(buttonLabels(tab)).toContain("Refresh Codex details");
    expect(settingElement(tab, "Codex hooks")).not.toBeNull();
    expect(settingElement(tab, "Archived threads")).not.toBeNull();
  });

  it("finishes a pending settings save without remounting a hidden tab", async () => {
    useContextClients(settingsClient());
    const save = deferred<void>();
    const saveSettings = vi.fn(() => save.promise);
    const tab = newSettingsTab({ saveSettings });

    tab.display();
    const toggle = toolbarVisibilityToggle(tab);
    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    await Promise.resolve();

    tab.hide();
    expect(tab.containerEl.children).toHaveLength(0);

    save.resolve(undefined);
    await flushPromises();

    expect(saveSettings).toHaveBeenCalledOnce();
    expect(tab.containerEl.children).toHaveLength(0);
  });

  it("binds the replacement executable data source when a hidden tab is shown again", async () => {
    const save = deferred<void>();
    const fetchModels = vi.fn().mockResolvedValue(modelMetadataFromCatalogModels([model("replacement")]));
    useContextClients(settingsClient(), settingsClient());
    const host = settingsTabHost({
      saveSettings: vi.fn(() => save.promise),
      replacementResources: settingsTabHost({ fetchModels }).resources,
    });
    const tab = new CodexPanelSettingTab({} as never, {} as never, host);

    tab.display();
    const codexInput = inputForSetting(tab, "Codex executable");
    if (!codexInput) throw new Error("Missing Codex executable input");
    codexInput.value = "/opt/codex-next";
    codexInput.dispatchEvent(new FocusEvent("blur"));
    await Promise.resolve();
    tab.hide();

    save.resolve(undefined);
    await flushPromises();
    expect(fetchModels).not.toHaveBeenCalled();
    tab.display();
    await flushPromises();

    expect(host.settings.value.codexPath).toBe("/opt/codex-next");
    expect(selectOptions(tab, "Selection rewrite")).toContain("replacement");
  });

  it("keeps the latest native control value while an earlier save is pending", async () => {
    useContextClients(settingsClient());
    const firstSave = deferred<void>();
    const saveSettings = vi.fn().mockReturnValueOnce(firstSave.promise).mockResolvedValueOnce(undefined);
    const tab = newSettingsTab({ saveSettings });

    tab.display();
    const toggle = toolbarVisibilityToggle(tab);

    toggle.checked = false;
    toggle.dispatchEvent(new Event("change"));
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await Promise.resolve();

    expect(toggle.checked).toBe(true);
    expect(saveSettings).toHaveBeenCalledOnce();

    firstSave.resolve(undefined);
    await flushPromises();

    expect(inputForSetting(tab, "Show chat toolbar")?.checked).toBe(true);
    expect(saveSettings).toHaveBeenCalledTimes(2);
  });

  it("rolls back only the failed mutation after an earlier queued save succeeds", async () => {
    useContextClients(settingsClient());
    const saveSettings = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error("disk full"));
    const tab = newSettingsTab({ saveSettings });

    tab.display();
    const shortcut = selectForSetting(tab, "Send shortcut");
    const toggle = inputForSetting(tab, "Reference active file on send");
    if (!shortcut || !toggle) throw new Error("Missing settings controls");

    shortcut.value = "mod-enter";
    shortcut.dispatchEvent(new Event("change"));
    toggle.checked = true;
    toggle.dispatchEvent(new Event("change"));
    await flushPromises();

    expect(selectForSetting(tab, "Send shortcut")?.value).toBe("mod-enter");
    expect(inputForSetting(tab, "Reference active file on send")?.checked).toBe(false);
    expect(notices).toContain("Could not apply Codex Panel settings: disk full");
  });

  it.each([
    { name: "Show chat toolbar", index: 0, original: true, edited: false },
    { name: "Send shortcut", index: 0, original: "enter", edited: "mod-enter" },
    { name: "Selection rewrite", index: 0, original: "gpt-5.4", edited: "gpt-5.5" },
    { name: "Selection rewrite", index: 1, original: "medium", edited: "high" },
    { name: "Codex executable", index: 0, original: DEFAULT_SETTINGS.codexPath, edited: "/retry/codex" },
  ])("restores $name control $index after a failed save and allows retry", async ({ name, index, original, edited }) => {
    useContextClients(settingsClient());
    const saveSettings = vi.fn().mockRejectedValueOnce(new Error("disk full")).mockResolvedValueOnce(undefined);
    const tab = newSettingsTab({
      saveSettings,
      modelsSnapshot: modelMetadataFromCatalogModels([model("gpt-5.4", false, false, ["medium", "high"]), model("gpt-5.5")]),
      settings: {
        threadNamingModel: "gpt-5.4",
        threadNamingEffort: "medium",
        rewriteSelectionModel: "gpt-5.4",
        rewriteSelectionEffort: "medium",
      },
    });
    const control = () => {
      const element = settingElement(tab, name)?.querySelectorAll<HTMLInputElement | HTMLSelectElement>("input, select")[index];
      if (!element) throw new Error(`Missing ${name} control`);
      return element;
    };
    const selectValue = () => {
      const element = control();
      if (typeof edited === "boolean" && element instanceof HTMLInputElement) element.checked = edited;
      else element.value = String(edited);
      element.dispatchEvent(new Event(name === "Codex executable" ? "blur" : "change"));
    };
    const displayedValue = () => {
      const element = control();
      return typeof original === "boolean" && element instanceof HTMLInputElement ? element.checked : element.value;
    };
    tab.display();
    try {
      await flushPromises();
      expect(displayedValue()).toBe(original);
      selectValue();
      await flushPromises();

      expect(displayedValue()).toBe(original);
      expect(notices).toContain("Could not apply Codex Panel settings: disk full");

      selectValue();
      await flushPromises();

      expect(displayedValue()).toBe(edited);
      expect(saveSettings).toHaveBeenCalledTimes(2);
    } finally {
      tab.hide();
    }
  });

  it("keeps a pending preference edit while model metadata finishes loading", async () => {
    useContextClients(settingsClient());
    const models = deferred<ReturnType<typeof modelMetadataFromCatalogModels>>();
    const save = deferred<void>();
    const fetchModels = vi.fn(() => models.promise);
    const saveSettings = vi.fn(() => save.promise);
    const tab = newSettingsTab({ fetchModels, saveSettings });
    tab.display();
    try {
      await flushPromises();
      expect(fetchModels).toHaveBeenCalledOnce();
      const toggle = inputForSetting(tab, "Show chat toolbar");
      if (!toggle) throw new Error("Missing toolbar toggle");
      toggle.checked = false;
      toggle.dispatchEvent(new Event("change"));
      await flushPromises();
      expect(saveSettings).toHaveBeenCalledOnce();

      models.resolve(modelMetadataFromCatalogModels([model("gpt-5.5")]));
      await flushPromises();

      expect(toolbarVisibilityToggle(tab).checked).toBe(false);
      expect(tab.getControlValue("showToolbar")).toBe(true);

      save.resolve(undefined);
      await flushPromises();

      expect(toolbarVisibilityToggle(tab).checked).toBe(false);
      expect(tab.getControlValue("showToolbar")).toBe(false);
    } finally {
      save.resolve(undefined);
      models.resolve([]);
      await flushPromises();
      tab.hide();
    }
  });

  it("refreshes models, hooks, and archived threads from the global refresh button", async () => {
    const firstClient = settingsClient({ models: [model("gpt-5.4")] });
    const secondClient = settingsClient({ models: [model("gpt-5.5")] });
    useContextClients(firstClient, secondClient);
    const fetchModels = vi.fn().mockResolvedValue(modelMetadataFromCatalogModels([model("gpt-5.4")]));
    const refreshModels = vi.fn().mockResolvedValue(modelMetadataFromCatalogModels([model("gpt-5.5")]));
    const refreshArchived = vi
      .fn()
      .mockResolvedValueOnce([panelThread({ id: "thread-old", preview: "Old", archived: true })])
      .mockResolvedValueOnce([panelThread({ id: "thread-new", preview: "New", archived: true })]);
    const tab = newSettingsTab({
      modelsSnapshot: modelMetadataFromCatalogModels([model("gpt-cached")]),
      fetchModels,
      refreshModels,
      refreshArchived,
    });

    tab.display();
    expect(tab.containerEl.textContent).toContain("gpt-cached");
    await flushPromises();
    expect(tab.containerEl.textContent).toContain("gpt-5.4");
    clickButtonByLabel(tab, "Refresh Codex details");
    await flushPromises();

    expect(settingsContextClientMock).toHaveBeenCalledTimes(2);
    expect(fetchModels).toHaveBeenCalledOnce();
    expect(refreshModels).toHaveBeenCalledOnce();
    expect(refreshArchived).toHaveBeenCalledTimes(2);
    expect(tab.containerEl.textContent).toContain("gpt-5.5");
    expect(tab.containerEl.textContent).toContain("New");
    expect(tab.containerEl.textContent).not.toContain("Old");
  });

  it("loads replacement dynamic sections automatically when the Codex executable changes", async () => {
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    const oldClient = settingsClient({
      models: [model("gpt-old")],
      hooks: [hook({ key: "hook-old", command: "old hook", currentHash: "oldhash" })],
    });
    const newClient = settingsClient({
      models: [model("gpt-new")],
      hooks: [hook({ key: "hook-new", command: "new hook", currentHash: "newhash" })],
    });
    useContextClients(oldClient, newClient);
    const fetchModels = vi.fn().mockResolvedValue(modelMetadataFromCatalogModels([model("gpt-old")]));
    const replacementModels = deferred<ReturnType<typeof modelMetadataFromCatalogModels>>();
    const refreshArchived = vi
      .fn()
      .mockResolvedValueOnce([panelThread({ id: "thread-old", preview: "Old archived", archived: true })])
      .mockResolvedValueOnce([panelThread({ id: "thread-new", preview: "New archived", archived: true })]);
    const replacementResources = settingsTabHost({ fetchModels: () => replacementModels.promise, refreshArchived }).resources;
    const tab = newSettingsTab({ saveSettings, fetchModels, refreshArchived, replacementResources });

    tab.display();
    await flushPromises();

    expect(tab.containerEl.textContent).toContain("gpt-old");
    expect(tab.containerEl.textContent).toContain("Old archived");

    const codexInput = inputForSetting(tab, "Codex executable");
    if (!codexInput) throw new Error("Missing Codex executable input");
    codexInput.value = "  /opt/codex  ";
    codexInput.dispatchEvent(new InputEvent("input", { bubbles: true }));
    await flushPromises();

    expect(saveSettings).not.toHaveBeenCalled();

    codexInput.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
    expect(codexInput.value).toBe("/opt/codex");
    codexInput.dispatchEvent(new FocusEvent("blur"));
    await flushPromises();

    expect(saveSettings).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ codexPath: "/opt/codex" }));
    expect(settingsContextClientMock).toHaveBeenCalledTimes(2);
    expect(tab.containerEl.textContent).not.toContain("gpt-old");
    expect(tab.containerEl.textContent).not.toContain("Old archived");

    replacementModels.resolve(modelMetadataFromCatalogModels([model("gpt-new")]));
    await flushPromises();

    expect(settingsContextClientMock).toHaveBeenCalledTimes(2);
    expect(tab.containerEl.textContent).toContain("gpt-new");
    expect(tab.containerEl.textContent).toContain("New archived");
  });

  it("validates a queued helper save with the last visible model efforts, then reads the updated catalog on reopen", async () => {
    useContextClients(settingsClient());
    const save = deferred<void>();
    const host = settingsTabHost({
      saveSettings: vi.fn().mockReturnValueOnce(save.promise),
      settings: { threadNamingEffort: "extreme" },
      modelsSnapshot: modelMetadataFromCatalogModels([model("custom")]),
      refreshModels: vi
        .fn()
        .mockResolvedValueOnce(modelMetadataFromCatalogModels([model("custom", false, false, ["extreme"])]))
        .mockResolvedValueOnce(modelMetadataFromCatalogModels([model("custom", false, false, ["low"])])),
    });
    const tab = new CodexPanelSettingTab({} as never, {} as never, host);
    tab.display();
    await flushPromises();
    const first = tab.setControlValue("showToolbar", false);
    const select = selectForSetting(tab, "Automatic thread naming");
    if (!select) throw new Error("Missing model control");
    select.value = "custom";
    select.dispatchEvent(new Event("change"));
    await host.resources.queries.refreshModels();
    tab.hide();
    await host.resources.queries.refreshModels();
    save.resolve(undefined);
    await first;
    await flushPromises();

    expect(host.settings.value).toMatchObject({ threadNamingModel: "custom", threadNamingEffort: "extreme" });
    tab.display();
    expect(selectOptions(tab, "Automatic thread naming", 1)).toContain("low");
    tab.hide();
  });

  it("replaces stale cached model options with an empty successful refresh while preserving saved values", async () => {
    const fetchModels = vi.fn().mockResolvedValue([]);
    const client = settingsClient({ models: [] });
    useContextClients(client);
    const tab = newSettingsTab({
      modelsSnapshot: modelMetadataFromCatalogModels([model("gpt-cached")]),
      fetchModels,
      settings: {
        threadNamingModel: "gpt-saved",
        rewriteSelectionModel: "gpt-cached",
        rewriteSelectionEffort: "medium",
      },
    });

    tab.display();

    expect(selectOptions(tab, "Automatic thread naming")).toEqual(["Codex default", "gpt-saved (saved)", "gpt-cached"]);
    expect(selectOptions(tab, "Selection rewrite")).toEqual(["Codex default", "gpt-cached"]);
    expect(selectForSetting(tab, "Automatic thread naming")?.value).toBe("gpt-saved");
    expect(selectForSetting(tab, "Selection rewrite")?.value).toBe("gpt-cached");
    expect(selectForSetting(tab, "Selection rewrite", 1)?.value).toBe("medium");
    const rewriteModel = selectForSetting(tab, "Selection rewrite");
    if (!rewriteModel) throw new Error("Missing selection rewrite model dropdown");
    document.body.append(tab.containerEl);
    try {
      rewriteModel.focus();
      await flushPromises();

      expect(fetchModels).toHaveBeenCalledOnce();
      expect(selectOptions(tab, "Automatic thread naming")).toEqual(["Codex default", "gpt-saved (saved)"]);
      expect(selectOptions(tab, "Selection rewrite")).toEqual(["Codex default", "gpt-cached (saved)"]);
      expect(selectForSetting(tab, "Automatic thread naming")?.value).toBe("gpt-saved");
      expect(selectForSetting(tab, "Selection rewrite")?.value).toBe("gpt-cached");
      expect(selectForSetting(tab, "Selection rewrite", 1)?.value).toBe("medium");
      expect(selectForSetting(tab, "Selection rewrite")).toBe(rewriteModel);
      expect(document.activeElement).toBe(rewriteModel);
    } finally {
      tab.hide();
      tab.containerEl.remove();
    }
  });

  it("uses model-provided reasoning efforts in helper settings while preserving saved unknown values", async () => {
    useContextClients(settingsClient());
    const tab = newSettingsTab({
      modelsSnapshot: modelMetadataFromCatalogModels([model("gpt-5.5", false, false, ["extreme"])]),
      settings: {
        threadNamingModel: "gpt-5.5",
        threadNamingEffort: "saved-custom-effort",
        rewriteSelectionModel: "gpt-5.5",
        rewriteSelectionEffort: "extreme",
      },
    });

    tab.display();

    expect(selectOptions(tab, "Automatic thread naming", 1)).toEqual(["Codex default", "saved-custom-effort (saved)", "extreme"]);
    expect(selectOptions(tab, "Selection rewrite", 1)).toEqual(["Codex default", "extreme"]);
  });

  it("keeps successful sections when one dynamic sections request fails", async () => {
    const client = settingsClient({
      models: [model("gpt-5.4")],
      hooksError: new Error("hooks unavailable"),
    });
    useContextClients(client);
    const tab = newSettingsTab({ archivedThreads: [panelThread({ preview: "Archived thread", archived: true })] });

    tab.display();
    await flushPromises();

    expect(tab.containerEl.textContent).toContain("Could not load hooks: hooks unavailable");
    expect(tab.containerEl.textContent).toContain("Archived thread");
    expect(notices).toEqual(["Could not refresh all Codex details."]);
  });

  it("keeps last-known hooks and archived threads visible when refresh fails", async () => {
    const firstClient = settingsClient({
      hooks: [hook({ key: "hook-cached", command: "cached hook", trustStatus: "trusted" })],
    });
    const secondClient = settingsClient({ hooksError: new Error("hooks unavailable") });
    useContextClients(firstClient, secondClient);
    const refreshArchived = vi
      .fn()
      .mockResolvedValueOnce([panelThread({ id: "thread-cached", preview: "Cached archived thread", archived: true })])
      .mockRejectedValueOnce(new Error("archive unavailable"));
    const tab = newSettingsTab({ refreshArchived });

    tab.display();
    await flushPromises();
    clickButtonByLabel(tab, "Refresh Codex details");
    await flushPromises();

    expect(tab.containerEl.textContent).toContain("cached hook");
    expect(tab.containerEl.textContent).toContain("Cached archived thread");
    expect(tab.containerEl.textContent).toContain("Could not load hooks: hooks unavailable");
    expect(tab.containerEl.textContent).toContain("Could not load archived threads: archive unavailable");
  });

  it("renders archived threads and hooks as dynamic setting rows", async () => {
    const client = settingsClient({
      hooks: [
        {
          key: "hook-1",
          eventName: "postToolUse",
          handlerType: "prompt",
          matcher: "apply_patch",
          statusMessage: null,
          sourcePath: "/vault/.codex/hooks.json",
          currentHash: "abc123",
          trustStatus: "untrusted",
          enabled: true,
          isManaged: false,
        },
      ],
    });
    useContextClients(client);
    const tab = newSettingsTab({ archivedThreads: [panelThread({ id: "thread-archived", preview: "Archived thread", archived: true })] });

    tab.display();
    await flushPromises();

    const hookNames = tab.containerEl.querySelectorAll(".codex-panel-settings__hook-row .setting-item-name");
    expect(Array.from(hookNames, (name) => name.textContent)).toEqual(["apply_patch"]);
    expect(tab.containerEl.querySelectorAll(".codex-panel-settings__archived-list .codex-panel-settings__archived-row")).toHaveLength(1);
    expect(tab.containerEl.querySelector(".codex-panel-settings__hook-list")?.textContent).not.toContain("abc123");
    expect(tab.containerEl.querySelector(".codex-panel-settings__hook-list")?.textContent).toContain("untrusted · inactive");
    expect(tab.containerEl.querySelector(".codex-panel-settings__archived-list")?.textContent).toContain("Archived thread");
    expect(buttonTexts(tab)).toContain("Trust");
    expect(buttonLabels(tab)).toContain("Restore thread");
    expect(buttonLabels(tab)).toContain("Delete thread");
  });

  it("confirms archived thread deletion inline and cancels from outside clicks", async () => {
    const client = settingsClient();
    useContextClients(client);
    const tab = newSettingsTab({ archivedThreads: [panelThread({ id: "thread-archived", preview: "Archived thread", archived: true })] });

    tab.display();
    await flushPromises();

    const description = vi.spyOn(Setting.prototype, "setDesc");
    clickButtonByLabel(tab, "Delete thread");

    expect(description).not.toHaveBeenCalled();
    description.mockRestore();
    expect(tab.containerEl.querySelector(".codex-panel-settings__archived-row--delete-confirming")).not.toBeNull();

    act(() => {
      tab.containerEl.dispatchEvent(new MouseEvent("pointerdown", { bubbles: true }));
    });

    expect(tab.containerEl.querySelector(".codex-panel-settings__archived-row--delete-confirming")).toBeNull();
    expect(requestMethods(client)).not.toContain("thread/delete");
  });

  it("preserves an in-progress Codex executable edit while dynamic sections update", async () => {
    const saveSettings = vi.fn().mockResolvedValue(undefined);
    const client = settingsClient();
    useContextClients(client);
    const tab = newSettingsTab({
      saveSettings,
      archivedThreads: [panelThread({ id: "thread-archived", preview: "Archived thread", archived: true })],
    });

    tab.display();
    document.body.appendChild(tab.containerEl);
    await flushPromises();

    const codexInput = inputForSetting(tab, "Codex executable");
    const archiveToggle = inputForSetting(tab, "Save note by default");
    if (!codexInput || !archiveToggle) throw new Error("Missing settings controls");

    codexInput.focus();
    codexInput.value = "/opt/codex-draft";
    codexInput.setSelectionRange(5, 10);
    const expectExecutableDraftPreserved = () => {
      const currentInput = inputForSetting(tab, "Codex executable");
      expect(currentInput?.value).toBe("/opt/codex-draft");
      expect(document.activeElement).toBe(currentInput);
      expect([currentInput?.selectionStart, currentInput?.selectionEnd]).toEqual([5, 10]);
    };

    archiveToggle.checked = true;
    archiveToggle.dispatchEvent(new Event("change"));
    await flushPromises();

    expect(saveSettings).toHaveBeenCalledOnce();
    expectExecutableDraftPreserved();

    clickButtonByLabel(tab, "Delete thread");

    expectExecutableDraftPreserved();
    expect(tab.containerEl.querySelector(".codex-panel-settings__archived-row--delete-confirming")).not.toBeNull();
    tab.containerEl.remove();
  });

  it("retries a rejected hook toggle and refreshes its controls after enabling and disabling", async () => {
    const hooks = [hook({ enabled: false })];
    const client = settingsClient({ hooks });
    useContextClients(client);
    const tab = newSettingsTab();
    tab.display();
    await flushPromises();
    const write = client.requestHandlers["config/batchWrite"];
    if (!write) throw new Error("Missing hook write handler");
    const hookButton = () => {
      const button = tab.containerEl.querySelector<HTMLButtonElement>(".codex-panel-settings__hook-row button");
      if (!button) throw new Error("Missing hook toggle");
      return button;
    };
    write.mockRejectedValueOnce(new Error("config is read-only"));

    hookButton().click();
    await flushPromises();

    expect(notices).toEqual(["Could not update hook: config is read-only"]);
    expect(hookButton().textContent).toBe("Enable");
    expect(hookButton().disabled).toBe(false);

    hooks[0] = hook({ enabled: true });
    hookButton().click();
    await flushPromises();

    expect(write.mock.calls[1]?.[0]).toMatchObject({ edits: [{ value: { "hook-key": { enabled: true } } }] });
    expect(hookButton().textContent).toBe("Disable");
    expect(tab.containerEl.querySelector(".codex-panel-settings__hook-row")?.textContent).toContain("trusted · enabled");

    hooks[0] = hook({ enabled: false });
    hookButton().click();
    await flushPromises();

    expect(write.mock.calls[2]?.[0]).toMatchObject({ edits: [{ value: { "hook-key": { enabled: false } } }] });
    expect(hookButton().textContent).toBe("Enable");
    expect(tab.containerEl.querySelector(".codex-panel-settings__hook-row")?.textContent).toContain("trusted · disabled");
    tab.hide();
  });

  it("shows a hook refresh failure without reporting a successful trust operation as failed", async () => {
    const client = settingsClient({ hooks: [hook({ trustStatus: "untrusted" })] });
    useContextClients(client);
    const tab = newSettingsTab();
    tab.display();
    await flushPromises();
    client.requestHandlers["hooks/list"]?.mockRejectedValue(new Error("catalog unavailable"));
    const trust = Array.from(tab.containerEl.querySelectorAll("button")).find((button) => button.textContent === "Trust");
    if (!trust) throw new Error("Missing trust button");

    trust.click();
    await flushPromises();

    expect(requestMethods(client)).toContain("config/batchWrite");
    expect(tab.containerEl.textContent).toContain("Could not load hooks: catalog unavailable");
    expect(tab.containerEl.querySelector(".codex-panel-settings__hook-row")).not.toBeNull();
    expect(notices).toEqual([]);
  });

  it("notifies a rejected deletion once with its reason, preserves the list, and permits retry", async () => {
    const client = settingsClient();
    useContextClients(client);
    const deletion = client.requestHandlers["thread/delete"];
    deletion?.mockRejectedValueOnce(new Error("cannot delete thread thread-archived: forked history still references it"));
    const tab = newSettingsTab({ archivedThreads: [panelThread({ id: "thread-archived", preview: "Archived thread", archived: true })] });
    tab.display();
    await flushPromises();
    const list = tab.containerEl.querySelector(".codex-panel-settings__archived-list");
    const originalText = list?.textContent;

    clickButtonByLabel(tab, "Delete thread");
    clickButtonByLabel(tab, "Delete thread");
    await flushPromises();

    expect(notices).toEqual(["Could not delete archived thread: Another forked thread still references this thread's history."]);
    expect(tab.containerEl.querySelector(".codex-panel-settings__archived-list")).toBe(list);
    expect(list?.textContent).toBe(originalText);
    expect(tab.containerEl.textContent).not.toContain("Could not delete");
    expect(buttonByLabel(tab, "Delete thread").ariaDisabled).not.toBe("true");

    clickButtonByLabel(tab, "Delete thread");
    clickButtonByLabel(tab, "Delete thread");
    await flushPromises();
    expect(deletion).toHaveBeenCalledTimes(2);
    expect(notices).toHaveLength(1);
  });

  it("permanently deletes an archived thread from the confirmed settings row", async () => {
    const client = settingsClient();
    useContextClients(client);
    const deleteRequest = deferred<undefined>();
    client.requestHandlers["thread/delete"]?.mockReturnValue(deleteRequest.promise);
    const host = settingsTabHost({
      refreshArchived: vi
        .fn()
        .mockResolvedValueOnce([panelThread({ id: "thread-archived", archived: true })])
        .mockResolvedValue([]),
    });
    const tab = new CodexPanelSettingTab({} as never, {} as never, host);

    tab.display();
    await flushPromises();

    clickButtonByLabel(tab, "Delete thread");
    pointerDownButtonByLabel(tab, "Delete thread");
    clickButtonByLabel(tab, "Delete thread");
    await flushPromises();

    expect(client.request).toHaveBeenCalledWith("thread/delete", { threadId: "thread-archived" });
    expect(tab.containerEl.querySelector(".codex-panel-settings__archived-list")).not.toBeNull();
    expect(buttonByLabel(tab, "Delete thread").ariaDisabled).toBe("true");

    deleteRequest.resolve(undefined);
    await host.resources.threadCatalog.refreshArchivedThreads();
    await flushPromises();

    expect(tab.containerEl.querySelector(".codex-panel-settings__archived-list .codex-panel-settings__status-row")).not.toBeNull();
    expect(tab.containerEl.querySelectorAll(".codex-panel-settings__archived-list .codex-panel-settings__archived-row")).toHaveLength(0);
  });
});

function newSettingsTab(options: SettingsTabHostOptions = {}): CodexPanelSettingTab {
  return new CodexPanelSettingTab({} as never, {} as never, settingsTabHost(options));
}

function declarativeDefinitionByName(definitions: SettingDefinitionItem[], name: string): SettingDefinition | undefined {
  for (const definition of definitions) {
    if ("type" in definition) {
      const nested = declarativeDefinitionByName(definition.items ?? [], name);
      if (nested) return nested;
    } else if (definition.name === name) {
      return definition;
    }
  }
  return undefined;
}

function renderDeclarativeDefinition(definition: SettingDefinition | undefined, name: string): HTMLDivElement {
  if (!definition?.render) throw new Error(`Missing declarative ${name} renderer`);
  const container = document.createElement("div");
  definition.render(new Setting(container), {} as never);
  return container;
}

function buttonTexts(tab: CodexPanelSettingTab): string[] {
  return Array.from(tab.containerEl.querySelectorAll("button")).map((element) => element.textContent);
}

function buttonLabels(tab: CodexPanelSettingTab): string[] {
  return Array.from(tab.containerEl.querySelectorAll<HTMLElement>("button, [aria-label]")).map((element) => element.ariaLabel ?? "");
}

function clickButtonByLabel(tab: CodexPanelSettingTab, label: string): void {
  act(() => buttonByLabel(tab, label).click());
}

function pointerDownButtonByLabel(tab: CodexPanelSettingTab, label: string): void {
  buttonByLabel(tab, label).dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
}

function buttonByLabel(tab: CodexPanelSettingTab, label: string): HTMLElement {
  const button = Array.from(tab.containerEl.querySelectorAll<HTMLElement>("button, [aria-label]")).find(
    (element) => element.ariaLabel === label,
  );
  if (!button) throw new Error(`Could not find button: ${label}`);
  return button;
}

function inputForSetting(tab: CodexPanelSettingTab, name: string): HTMLInputElement | null {
  return settingElement(tab, name)?.querySelector("input") ?? null;
}

function settingElement(tab: CodexPanelSettingTab, name: string): Element | null {
  return (
    Array.from(tab.containerEl.querySelectorAll(".setting-item")).find(
      (element) => element.querySelector(".setting-item-name")?.textContent === name,
    ) ?? null
  );
}

function selectForSetting(tab: CodexPanelSettingTab, name: string, index = 0): HTMLSelectElement | null {
  return settingElement(tab, name)?.querySelectorAll<HTMLSelectElement>("select")[index] ?? null;
}

function selectOptions(tab: CodexPanelSettingTab, name: string, index = 0): string[] {
  const select = settingElement(tab, name)?.querySelectorAll<HTMLSelectElement>("select")[index] ?? null;
  if (!select) throw new Error(`Missing select: ${name}`);
  return Array.from(select.options).map((option) => option.textContent);
}

function toolbarVisibilityToggle(tab: CodexPanelSettingTab): HTMLInputElement {
  const input = inputForSetting(tab, "Show chat toolbar");
  if (!input) throw new Error("Missing toolbar visibility toggle");
  return input;
}
