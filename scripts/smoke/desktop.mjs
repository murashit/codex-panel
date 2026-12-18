import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { connect, targets, until, press, diagnose } from "./desktop-driver.mjs";
import { checkNavigation, checkRewrite, audit, focused, command, reportCoverage } from "./desktop-ui.mjs";
async function openPanelVault() {
  const page = await until(async () => (await targets()).find((t) => t.type === "page" && t.url.startsWith("app://obsidian.md/")));
  const source = await connect(page);
  await until(() => source.evaluate("window.app?.workspace?.layoutReady"));
  assert.equal(await source.evaluate("app.vault.adapter.getBasePath()"), process.env.PANEL_VAULT);
  let accepted = false;
  await until(async () => {
    if (await source.evaluate('Boolean(app.commands.commands["codex-panel:open-panel"])')) return true;
    if (!accepted || !process.env.PANEL_COVERAGE_FILE) {
      accepted = await source.evaluate(`(() => {
        const trust = [...document.querySelectorAll("button")].find(el => el.textContent.trim() === "Trust author and enable plugins");
        trust?.click();
        return Boolean(trust);
      })()`);
    }
    return false;
  });
  const theme = process.env.PANEL_MODE === "light" ? "theme-light" : "theme-dark";
  await until(() =>
    source.evaluate(
      `document.body.classList.contains("${theme}") && [...document.querySelectorAll("style")].some(el=>el.sheet?.cssRules.length && el.textContent.includes("Minimal Theme for Obsidian")) === ${process.env.PANEL_THEME === "Minimal"}`,
    ),
  );
  console.log("Appearance", theme, process.env.PANEL_THEME ?? "default");
  return source;
}

const settingsPage = "(app.setting.activeTab?.containerEl)";
const smokeSecretValue = "dummy-secret-value-for-panel-desktop-smoke";
const mappingStorageKey = "codex-panel:secret-environment";
const nameField = 'input[aria-label="Environment variable name"]';
const secretField = 'select[aria-label="Existing Obsidian secret"]';
const mappings = '[role="region"][aria-label="Linked environment variables"]';
const clickSettingsButton = (source, label) => press(source, `${settingsPage}.querySelector('button[aria-label="${label}"]')`);
async function openSecretSettings(evaluate) {
  await evaluate("void app.setting.open()");
  await until(() =>
    evaluate(`(() => {
      if (app.setting.activeTab?.id !== "codex-panel") app.setting.openTabById("codex-panel");
      return [...${settingsPage}?.querySelectorAll("button") ?? []].some(el => el.ariaLabel === "Add variable");
    })()`),
  );
}

async function verifySecretMapping(evaluate) {
  await until(() =>
    evaluate(`[...${settingsPage}.querySelectorAll(".setting-item")].some(el =>
      el.querySelector(".setting-item-name")?.textContent === "PANEL_SMOKE_KEY" &&
      el.querySelector(".setting-item-description")?.textContent === "panel-smoke")`),
  );
  assert.equal(
    await evaluate(`(async () => {
      const value = app.secretStorage.getSecret("panel-smoke");
      const data = JSON.stringify(await app.plugins.plugins["codex-panel"].loadData());
      return value === ${JSON.stringify(smokeSecretValue)} &&
        !data.includes("PANEL_SMOKE_KEY") && !data.includes("panel-smoke") && !data.includes(value);
    })()`),
    true,
    "Obsidian retained the secret and Panel kept both the mapping and its value out of plugin data",
  );
}

function setInputValue(evaluate, target, value, event = "input") {
  return evaluate(`(() => {
    const field = ${target};
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new field.ownerDocument.defaultView.Event(${JSON.stringify(event)}, { bubbles: true }));
  })()`);
}

async function verifyVaultComposer(source) {
  const { evaluate, key: sendKey } = source;
  await evaluate(`(async () => {
    await app.vault.create("Tag sample.md", "---\\ntags: [panel-front]\\n---\\n#panel-project/codex");
    await app.vault.create("Tag variant.md", "#PANEL-PROJECT/codex " + Array.from({length: 8}, (_, i) => "#scroll-" + i).join(" "));
  })()`);
  await until(() =>
    evaluate(`["Tag sample.md", "Tag variant.md"].every(path =>
    app.metadataCache.getFileCache(app.vault.getFileByPath(path))?.tags?.length)`),
  );
  const composer = 'document.querySelector(".codex-panel__composer-input")';
  await evaluate(`${composer}.focus()`);
  await setInputValue(evaluate, composer, "#panel-");
  const tags = await until(() =>
    evaluate(`(() => {
    const labels = [...document.querySelectorAll(".codex-panel__suggestion-label")].map(el => el.textContent.toLowerCase());
    return labels.includes("#panel-front") && labels.includes("#panel-project/codex") && labels.sort();
  })()`),
  );
  assert.deepEqual(tags, ["#panel-front", "#panel-project/codex"]);
  await setInputValue(evaluate, composer, "#scroll-");
  const list = 'document.querySelector(".codex-panel__composer-suggestions")';
  const rows = `${list}.querySelectorAll('[role="option"]')`;
  await until(() => evaluate(`${rows}.length === 8 && ${rows}[7].getBoundingClientRect().bottom > ${list}.getBoundingClientRect().bottom`));
  await audit(source, "Composer suggestions", list, true);
  for (const [key, indices] of [
    ["ArrowDown", [1, 2, 3, 4, 5, 6, 7]],
    ["ArrowUp", [6, 5, 4, 3, 2, 1, 0]],
  ]) {
    for (const index of indices) {
      await sendKey(key);
      await until(() =>
        evaluate(`${rows}[${index}].ariaSelected === "true" && ${composer}.getAttribute("aria-activedescendant") === ${rows}[${index}].id`),
      );
    }
    await focused(source, ".codex-panel__composer-input");
    const index = indices.at(-1);
    await until(() =>
      evaluate(`(() => {
      const row = ${rows}[${index}].getBoundingClientRect(), bounds = ${list}.getBoundingClientRect();
      return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1;
    })()`),
    );
  }
  const option = await evaluate(`${rows}[1].querySelector(".codex-panel__suggestion-label").textContent`);
  await press(source, `${rows}[1]`);
  await until(async () => (await evaluate(`${composer}.value`)) === `${option} `);
  const selectedText = await evaluate(`(async () => {
    const leaf = app.workspace.getLeaf("tab");
    await leaf.openFile(app.vault.getFileByPath("Tag sample.md"));
    const editor = leaf.view.editor;
    app.workspace.setActiveLeaf(leaf, {focus:true});
    editor.focus();
    editor.setSelection({ line: 3, ch: 1 }, { line: 3, ch: 6 });
    return editor.getSelection();
  })()`);
  assert.equal(selectedText, "panel");
  await until(() => evaluate('app.workspace.getActiveFile()?.name === "Tag sample.md"'));
  await checkRewrite(source);
  await evaluate(`${composer}.focus()`);
  await setInputValue(evaluate, composer, "@selection");
  const selection = await until(() =>
    evaluate(`[...document.querySelectorAll(".codex-panel__composer-suggestion")]
    .find(el => el.textContent.includes("Selection · Tag sample"))?.textContent`),
  );
  assert.ok(selection.includes("panel"), selection);
  await source.key("Enter");
  assert.equal(await evaluate(`${composer}.value`), '[[Tag sample]] "panel"');
  await setInputValue(evaluate, composer, "");
  await evaluate(`(() => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array([1])], "Paper.pdf"));
    transfer.items.add(new File([new Uint8Array([0, 127, 128, 255])], "Paper.pdf"));
    transfer.items.add(new File([new Uint8Array([137, 80, 78, 71])], "a".repeat(140) + ".png"));
    transfer.items.add(new File([new Uint8Array([2])], "", { type: "image/png" }));
    ${composer}.dispatchEvent(new ClipboardEvent("paste", { clipboardData: transfer, bubbles: true, cancelable: true }));
  })()`);
  const links = await until(async () => {
    const draft = await evaluate(`${composer}.value`);
    const matches = [...draft.matchAll(/(!?)\[\[([^\]]+)\]\]/g)];
    return matches.length === 4 && matches.map(([, embed, path]) => ({ embed, path }));
  });
  assert.equal(new Set(links.map((link) => link.path)).size, 4, "Every pasted file has its own destination");
  assert.deepEqual(
    links.map((link) => link.embed),
    ["", "", "!", "!"],
  );
  assert.ok(links.every(({ path }) => path.startsWith("Codex Attachments/")));
  assert.ok(links.filter(({ embed }) => embed).every(({ path }) => path.toLowerCase().endsWith(".png")));
  const contents = [];
  for (const { path } of links) {
    const bytes = await evaluate(`(async () => [...new Uint8Array(await app.vault.readBinary(
      app.vault.getFileByPath(${JSON.stringify(path)})))])()`);
    contents.push(bytes);
  }
  assert.deepEqual(contents, [[1], [0, 127, 128, 255], [137, 80, 78, 71], [2]], "Draft links resolve to the original files in paste order");
  await setInputValue(evaluate, composer, "");
}

async function checkRestoredSettings(source) {
  const { evaluate } = source;
  await openSecretSettings(evaluate);
  await verifySecretMapping(evaluate);
  console.log("Secret mapping persisted across an Obsidian restart.");
  await evaluate(`(() => {
        const key = ${JSON.stringify(mappingStorageKey)};
        const rows = app.loadLocalStorage(key);
        app.saveLocalStorage(key, [...rows, ...Array.from({length: 15}, (_, i) => ({
          name: "EXAMPLE_VARIABLE_" + i,
          secretId: "panel-smoke",
        }))]);
        app.setting.close();
      })()`);
  await openSecretSettings(evaluate);
  assert.equal(
    await evaluate(`(() => {
          const page = ${settingsPage};
          const list = page.querySelector(${JSON.stringify(mappings)});
          const add = [...page.querySelectorAll("button")].find(el => el.ariaLabel === "Add variable");
          const addTop = add.getBoundingClientRect().top;
          list.focus({ preventScroll: true });
          list.scrollTop = list.scrollHeight;
          const overflow = list.ownerDocument.defaultView.getComputedStyle(list).overflowY;
          return list.ownerDocument.activeElement === list && /^(auto|scroll)$/.test(overflow) && list.scrollTop > 0 &&
            add.getBoundingClientRect().top === addTop;
        })()`),
    true,
    "The focusable mappings list scrolls separately without hiding the add action",
  );
  await audit(source, "Settings", settingsPage);
  const lastMapping = `${settingsPage}.querySelector(${JSON.stringify(mappings)}).lastElementChild`;
  const actionInRow = (label) => `${lastMapping}.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)})`;
  const clickRowActionInSettingsWindow = (label) => press(source, actionInRow(label));
  const originalName = await evaluate(`${lastMapping}.querySelector(".setting-item-name").textContent`);
  await clickRowActionInSettingsWindow("Edit variable");
  const editName = `${lastMapping}.querySelector(${JSON.stringify(nameField)})`;
  await until(() => evaluate(`${editName}?.ownerDocument.activeElement === ${editName}`));
  assert.equal(await evaluate(`${editName}.value`), originalName);
  assert.equal(await evaluate(`${lastMapping}.querySelector(${JSON.stringify(secretField)}).value`), "panel-smoke");
  await setInputValue(evaluate, editName, "UNSAVED_CHANGE");
  await clickRowActionInSettingsWindow("Cancel");
  await until(() => evaluate(`${lastMapping}.ownerDocument.activeElement === ${actionInRow("Edit variable")}`));
  assert.equal(await evaluate(`${lastMapping}.querySelector(".setting-item-name").textContent`), originalName);
  assert.equal(
    await evaluate(
      `app.loadLocalStorage(${JSON.stringify(mappingStorageKey)}).find(row => row.name === ${JSON.stringify(originalName)})?.name`,
    ),
    originalName,
  );
  await press(
    source,
    `[...${settingsPage}.querySelector(${JSON.stringify(mappings)}).children].find(el => el.querySelector(".setting-item-name").textContent === "PANEL_SMOKE_KEY").querySelector('button[aria-label="Unlink variable"]')`,
  );
  assert.ok(
    await evaluate(`app.loadLocalStorage(${JSON.stringify(mappingStorageKey)}).every(mapping => mapping.name !== "PANEL_SMOKE_KEY") &&
            app.secretStorage.getSecret("panel-smoke") === ${JSON.stringify(smokeSecretValue)}`),
    "Unlinking preserves the secret",
  );
  await clickRowActionInSettingsWindow("Edit variable");
  await setInputValue(evaluate, editName, "AAA_RENAMED");
  const topBeforeSave = await evaluate(`${settingsPage}.querySelector(${JSON.stringify(mappings)}).getBoundingClientRect().top`);
  await clickRowActionInSettingsWindow("Save changes");
  const renamedFocus = await evaluate(`(() => {
        const list = ${settingsPage}.querySelector(${JSON.stringify(mappings)});
        const focus = list.ownerDocument.activeElement;
        const row = focus?.closest(".setting-item");
        const bounds = list.getBoundingClientRect();
        const rect = focus?.getBoundingClientRect();
        return { name: row?.querySelector(".setting-item-name")?.textContent, action: focus?.ariaLabel,
          visible: !!rect && rect.top >= bounds.top && rect.bottom <= bounds.bottom,
          pageStayedPut: Math.abs(bounds.top - ${topBeforeSave}) <= 1 };
      })()`);
  assert.deepEqual(
    renamedFocus,
    { name: "AAA_RENAMED", action: "Edit variable", visible: true, pageStayedPut: true },
    "After re-sorting a long list, keyboard focus remains on the renamed mapping where the user can see it",
  );
}

async function checkSettings(source) {
  const { evaluate } = source;
  await evaluate(`app.secretStorage.setSecret("panel-smoke", ${JSON.stringify(smokeSecretValue)})`);
  await openSecretSettings(evaluate);
  assert.equal(await evaluate(`!!${settingsPage}.querySelector(${JSON.stringify(nameField)})`), false, "The editor is closed by default");
  await clickSettingsButton(source, "Add variable");
  const setField = (selector, value, event) =>
    setInputValue(evaluate, `${settingsPage}.querySelector(${JSON.stringify(selector)})`, value, event);
  const confirmDisabled = (label) => evaluate(`${settingsPage}.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)}).disabled`);
  assert.equal(await confirmDisabled("Link to Codex"), true, "An empty mapping cannot be submitted");
  await setField(secretField, "panel-smoke", "change");
  assert.equal(await confirmDisabled("Link to Codex"), true, "A variable name is required");
  await setField(nameField, "PANEL_SMOKE_DRAFT", "input");
  assert.equal(await confirmDisabled("Link to Codex"), false, "Complete mappings can be submitted");
  await setField(secretField, "", "change");
  assert.equal(await confirmDisabled("Link to Codex"), true, "Clearing the secret disables confirmation");
  assert.equal(
    await evaluate(`${settingsPage}.querySelector(".codex-panel-settings__secret-editor [role=status]").textContent`),
    "",
    "The unselected secret does not produce an error",
  );
  assert.deepEqual(
    await evaluate(`[...${settingsPage}.querySelector(${JSON.stringify(secretField)}).options].map(option => option.value)`),
    ["", "panel-smoke"],
    "The editor offers only IDs already present in Keychain",
  );
  await setField(secretField, "panel-smoke", "change");
  assert.equal(
    await evaluate(`(app.loadLocalStorage(${JSON.stringify(mappingStorageKey)})?.length ?? 0) === 0`),
    true,
    "Choosing a secret does not expose it yet",
  );
  await clickSettingsButton(source, "Link to Codex");
  await until(() => evaluate(`!!${settingsPage}.querySelector(${JSON.stringify(mappings)})`));
  await clickSettingsButton(source, "Edit variable");
  await setField(secretField, "", "change");
  assert.equal(await confirmDisabled("Save changes"), true, "Editing also requires a selected secret");
  await setField(secretField, "panel-smoke", "change");
  await setField(nameField, "PANEL_SMOKE_KEY", "input");
  await clickSettingsButton(source, "Save changes");
  await verifySecretMapping(evaluate);
  assert.equal(
    await evaluate(
      `${settingsPage}.ownerDocument.activeElement?.closest(".setting-item")?.querySelector(".setting-item-name")?.textContent`,
    ),
    "PANEL_SMOKE_KEY",
    "Saving returns focus to the renamed row",
  );
  console.log("Incomplete mappings are rejected and a saved edit returns focus to its row.");
}

async function connectPanel(source) {
  const { evaluate } = source;
  await command(source, "open-panel");
  const rightPanel = ".mod-right-split .workspace-leaf-content[data-type='codex-panel-view']";
  const ready = () => focused(source, rightPanel + " .codex-panel__composer-input");
  await ready();
  await evaluate("app.workspace.getLeavesOfType('codex-panel-view')[0].detach()");
  await until(() => evaluate(`!document.querySelector(${JSON.stringify(rightPanel)})`));
  await press(
    source,
    `[...document.querySelectorAll(".workspace-ribbon .clickable-icon")].find(el => el.getAttribute("aria-label")?.endsWith("Open panel"))`,
  );
  await ready();
  await press(source, `document.querySelector('[aria-label="Show status"]')`);
  await until(() =>
    evaluate(`[...document.querySelectorAll(".codex-panel__status-panel-item")].some(el => el.textContent.trim() === "Reconnect")`),
  );
  await press(source, `document.querySelector('[aria-label="Hide status"]')`);
  console.log("Codex Panel connected in the test vault.");
}

const input = 'document.querySelector(".codex-panel__composer-input")';
const stream = 'document.querySelector(".codex-panel__thread-stream")';
async function checkConversation(source) {
  const { evaluate } = source;
  await evaluate("const originalPanel = app.workspace.getLeavesOfType('codex-panel-view')[0]");
  await setInputValue(evaluate, input, "Desktop smoke conversation");
  await press(source, 'document.querySelector(".codex-panel__send")');
  const originalThread = await until(() => evaluate("originalPanel.getViewState().state.threadId"));
  await evaluate(`document.querySelector('.codex-panel__send[aria-label="Interrupt"]')?.click()`);
  await until(() => evaluate(`!document.querySelector('.codex-panel__send[aria-label="Interrupt"]')`));
  await setInputValue(evaluate, input, "/help");
  await until(() => evaluate(`!!document.querySelector('.codex-panel__send[aria-label="Send"]:enabled')`));
  await press(source, 'document.querySelector(".codex-panel__send")');
  await until(() => evaluate(`${stream}.textContent.includes("Available slash commands")`));
  await command(source, "open-new-panel");
  await until(() =>
    evaluate(`(() => {
        const leaves = app.workspace.getLeavesOfType("codex-panel-view");
        return leaves.length === 2 && leaves.find(leaf => leaf !== originalPanel).view.containerEl.contains(document.activeElement);
      })()`),
  );
  await evaluate("app.workspace.getLeavesOfType('codex-panel-view').find(leaf => leaf !== originalPanel).detach()");
  await evaluate("app.workspace.setActiveLeaf(originalPanel, {focus: true})");
  assert.equal(await evaluate("originalPanel.getViewState().state.threadId"), originalThread);
  await evaluate(`for (const detail of ${stream}.querySelectorAll("details")) detail.open = true`);
  await until(() => evaluate(`${stream}.scrollHeight > ${stream}.clientHeight + 50`));
  await evaluate(`${input}.focus(); ${stream}.scrollTop = ${stream}.scrollHeight`);
  const previousTop = await until(() => evaluate(`${stream}.scrollTop`));
  await source.key("ArrowUp");
  await until(() => evaluate(`${stream}.scrollTop < ${previousTop}`));
  await audit(source, "Transcript", stream);
  return originalThread;
}

async function checkPopout(source, originalThread) {
  const { evaluate } = source;
  const mirror = ".codex-panel-textarea-height-mirror";
  await evaluate("const popout = app.workspace.moveLeafToPopout(app.workspace.getLeavesOfType('codex-panel-view')[0])");
  await until(() => evaluate('!!popout.doc.querySelector(".codex-panel__composer-input")'));
  await press(source, `popout.doc.querySelector('[aria-label="Show status"]')`);
  const statusOpen = () => evaluate('!!popout.doc.querySelector(".codex-panel__status-panel-item")');
  await until(statusOpen);
  await audit(source, "Popout status", 'popout.doc.querySelector(".codex-panel__toolbar")', true);
  await evaluate('document.body.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }))');
  assert.ok(await statusOpen(), "Pointer events in the original window leave the popout menu open");
  await evaluate('popout.doc.body.dispatchEvent(new popout.win.PointerEvent("pointerdown", { bubbles: true }))');
  await until(async () => !(await statusOpen()));
  const setDraft = (text) => setInputValue(evaluate, 'popout.doc.querySelector(".codex-panel__composer-input")', text);
  const composerSize = () =>
    evaluate(`(() => {
      const composer = popout.doc.querySelector(".codex-panel__composer-input");
      return { height: composer.clientHeight, scrollHeight: composer.scrollHeight, overflow: popout.win.getComputedStyle(composer).overflowY };
    })()`);
  const emptyHeight = (await composerSize()).height;
  await setDraft("one\ntwo\nthree\nfour");
  const expanded = await until(async () => {
    const size = await composerSize();
    return size.height > emptyHeight && size.overflow === "hidden" && size;
  });
  await setDraft("wrapped word ".repeat(400).trimEnd());
  await until(async () => {
    const size = await composerSize();
    return size.height > expanded.height && size.height < size.scrollHeight && size.overflow === "auto";
  });
  const transcript = 'popout.doc.querySelector(".codex-panel__thread-stream")';
  const handledKeys = await evaluate(`(() => {
      const composer = popout.doc.querySelector(".codex-panel__composer-input");
      composer.focus();
      const length = composer.value.length;
      return [1, Math.floor(length / 2), length].map(offset => {
        composer.setSelectionRange(offset, offset);
        return ["ArrowUp", "ArrowDown"].map(key => {
          const event = new popout.win.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
          composer.dispatchEvent(event);
          return event.defaultPrevented;
        });
      });
    })()`);
  assert.deepEqual(
    handledKeys,
    [
      [true, false],
      [false, false],
      [false, true],
    ],
    "The composer consumes only outward arrows on the first and last visual rows",
  );
  await setDraft("");
  await until(async () => {
    const size = await composerSize();
    return size.height > 0 && size.height < expanded.height && size.overflow === "hidden";
  });
  await evaluate(
    "const popoutPanel = app.workspace.getLeavesOfType('codex-panel-view').find(leaf => leaf.view.containerEl.ownerDocument === popout.doc)",
  );
  assert.equal(await evaluate("popoutPanel.getViewState().state.threadId"), originalThread);
  await command(source, "new-chat");
  await until(() =>
    evaluate(
      `app.workspace.getLeavesOfType('codex-panel-view').length === 1 && !popoutPanel.getViewState().state.threadId && !${transcript}.textContent.includes("Available slash commands")`,
    ),
  );
  await evaluate("const closingWindow = popout.win");
  assert.equal(
    await evaluate(`new Promise(resolve => {
      const doc = popout.doc;
      const closed = app.workspace.on("window-close", (_, win) => {
        if (win.document !== doc) return;
        app.workspace.offref(closed);
        resolve(doc.querySelector("${mirror}") === null);
      });
      popout.win.close();
    })`),
    true,
    "Closed popout released its mirror",
  );
  await until(() => evaluate("closingWindow.closed"));
  await command(source, "open-panel");
  await until(() => evaluate(`!!${input}`));
  const mainHeight = await evaluate(`${input}.clientHeight`);
  await setInputValue(evaluate, input, "Main window\nstill accepts\na multiline draft.");
  await until(() => evaluate(`${input}.clientHeight > ${mainHeight}`));
  await evaluate("app.plugins.disablePlugin('codex-panel')");
  assert.equal(await evaluate(`!!document.querySelector("${mirror}")`), false);
  console.log("The main composer expanded after closing the popout, and unloading released the sizing elements.");
  await evaluate("app.plugins.enablePlugin('codex-panel')");
}

async function runProbe() {
  const source = await openPanelVault();
  const { evaluate } = source;
  const scenario = process.env.PANEL_SCENARIO ?? "all";
  try {
    if (process.argv[2] === "--after-restart") {
      await checkRestoredSettings(source);
      return;
    }
    if (scenario !== "settings") {
      await connectPanel(source);
      await verifyVaultComposer(source);
      if (scenario === "composer") return;
      const thread = await checkConversation(source);
      if (scenario !== "popout") await checkNavigation(source);
      if (scenario === "navigation") return;
      await checkPopout(source, thread);
      if (scenario === "popout") return;
      await reportCoverage(source);
    }
    await checkSettings(source);
  } catch (error) {
    await diagnose(source);
    throw error;
  } finally {
    try {
      console.log("UI input gaps", JSON.stringify(await evaluate("[...(globalThis.panelInputGaps ?? [])]")));
      if (process.env.PANEL_COVERAGE_FILE) {
        const coverage = await evaluate("globalThis.__panelCoverage");
        assert.ok(coverage && Object.keys(coverage).length, "Missing instrumented Panel coverage");
        await writeFile(
          process.env.PANEL_COVERAGE_FILE + (process.argv.includes("--after-restart") ? "-restart.json" : ".json"),
          JSON.stringify(coverage),
        );
      }
    } finally {
      source.close();
    }
  }
}

if (import.meta.main) await runProbe();
