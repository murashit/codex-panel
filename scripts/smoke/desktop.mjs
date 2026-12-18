import assert from "node:assert/strict";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect, targets, until, press, hover, inspect, diagnose } from "./desktop-driver.mjs";
import { checkNavigation, checkRewrite, checkReadingSelection, audit, focused, command, query, noteFocused } from "./desktop-ui.mjs";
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
const nameField = 'input[aria-label="Environment variable name"]';
const secretField = 'select[aria-label="Existing Obsidian secret"]';
const setting = (selector) => `${settingsPage}.querySelector(${JSON.stringify(selector)})`;
const mappings = setting('[aria-label="Linked environment variables"]');
const button = (label) => `button[aria-label="${label}"]`;
async function openSettings(evaluate) {
  await evaluate("void app.setting.open()");
  await until(
    () =>
      evaluate(`(() => {
      if (app.setting.activeTab?.id !== "codex-panel") app.setting.openTabById("codex-panel");
      return !!${settingsPage}?.querySelector('button[aria-label="Add variable"]');
    })()`),
    "Panel settings tab",
  );
}

async function verifySecretMapping(evaluate) {
  await until(
    () => evaluate(`${mappings}?.querySelector(".setting-item-name")?.textContent === "PANEL_SMOKE_KEY"`),
    "Saved mapping is visible",
  );
  const actual = await evaluate(`(async () => ({
    secret: app.secretStorage.getSecret("panel-smoke"),
    mappings: app.loadLocalStorage("codex-panel:secret-environment"),
    pluginData: JSON.stringify(await app.plugins.plugins["codex-panel"].loadData()),
  }))()`);
  assert.equal(actual.secret, smokeSecretValue);
  assert.deepEqual(actual.mappings, [{ name: "PANEL_SMOKE_KEY", secretId: "panel-smoke" }]);
  for (const value of ["PANEL_SMOKE_KEY", "panel-smoke", smokeSecretValue]) assert.ok(!actual.pluginData.includes(value));
}

function setInputValue(evaluate, target, value, event = "input") {
  return evaluate(`(() => {
    const field = ${target};
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new field.ownerDocument.defaultView.Event(${JSON.stringify(event)}, { bubbles: true }));
  })()`);
}

async function seedTagNotes(evaluate) {
  await evaluate(`(async () => {
    await app.vault.create("Tag sample.md", "---\\ntags: [panel-front]\\n---\\n#panel-project/codex");
    await app.vault.create("Tag variant.md", "#PANEL-PROJECT/codex " + Array.from({length: 8}, (_, i) => "#scroll-" + i).join(" "));
  })()`);
  await until(() =>
    evaluate(`["Tag sample.md", "Tag variant.md"].every(path =>
    app.metadataCache.getFileCache(app.vault.getFileByPath(path))?.tags?.length)`),
  );
}

async function verifyVaultComposer(source) {
  const { evaluate, key: sendKey } = source;
  const composer = input;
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
  for (const [key, index] of [
    ["ArrowDown", 7],
    ["ArrowUp", 0],
  ]) {
    for (let step = 0; step < 7; step++) await sendKey(key);
    await until(
      () =>
        evaluate(`(() => {
        const option = ${rows}[${index}], rect = option.getBoundingClientRect(), bounds = ${list}.getBoundingClientRect();
        return option.ariaSelected === "true" && ${composer}.getAttribute("aria-activedescendant") === option.id
          && rect.top >= bounds.top - 1 && rect.bottom <= bounds.bottom + 1;
      })()`),
      "Selected suggestion scrolls into view after " + key,
    );
    await focused(source, ".codex-panel__composer-input");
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
  assert.ok(links.filter(({ embed }) => embed).every(({ path }) => path.toLowerCase().endsWith(".png")));
  const directory = join(process.env.PANEL_VAULT, "Codex Attachments");
  const files = await readdir(directory);
  const contents = await Promise.all(
    links.map(async ({ path }) => {
      const filename = files.find((name) => path === "Codex Attachments/" + name);
      assert.ok(filename, "Draft link points to a saved attachment: " + path);
      return [...(await readFile(join(directory, filename)))];
    }),
  );
  assert.deepEqual(contents, [[1], [0, 127, 128, 255], [137, 80, 78, 71], [2]], "Draft links resolve to the original files in paste order");
  await setInputValue(evaluate, composer, "");
}

async function checkSettings(source) {
  const { evaluate } = source;
  await evaluate(`app.secretStorage.setSecret("panel-smoke", ${JSON.stringify(smokeSecretValue)})`);
  await openSettings(evaluate);
  await press(source, setting(button("Add variable")));
  const link = setting(button("Link to Codex"));
  assert.ok(await evaluate(`${link}.disabled`));
  await setInputValue(evaluate, setting(nameField), "PANEL_SMOKE_KEY");
  assert.ok(await evaluate(`${link}.disabled`), "A variable name alone cannot be linked");
  await setInputValue(evaluate, setting(secretField), "panel-smoke", "change");
  await press(source, setting(button("Link to Codex") + ":enabled"));
  await verifySecretMapping(evaluate);
}

async function checkRestoredSettings(source) {
  const { evaluate } = source;
  await openSettings(evaluate);
  await verifySecretMapping(evaluate);
  console.log("Secret mapping persisted across an Obsidian restart.");
  await evaluate(`(() => {
    const key = "codex-panel:secret-environment";
    const rows = app.loadLocalStorage(key);
    app.saveLocalStorage(key, [...rows, ...Array.from({length: 15}, (_, i) => ({name: "EXAMPLE_VARIABLE_" + i, secretId: "panel-smoke"}))]);
    app.setting.close();
  })()`);
  await openSettings(evaluate);
  await audit(source, "Settings", settingsPage);
  const listTop = () => evaluate(`${mappings}.getBoundingClientRect().top`);
  const top = await listTop();
  await evaluate(`${mappings}.focus({ preventScroll: true }); ${mappings}.scrollTop = ${mappings}.scrollHeight`);
  assert.ok(await evaluate(`${mappings}.scrollTop > 0 && ${mappings}.ownerDocument.activeElement === ${mappings}`));
  assert.equal(await listTop(), top, "Scrolling the mapping list leaves its page in place");

  const linked = `[...${mappings}.children].find(row => row.querySelector(".setting-item-name").textContent === "PANEL_SMOKE_KEY")`;
  await press(source, `${linked}?.querySelector('button[aria-label="Unlink variable"]')`);
  const remaining = await evaluate('app.loadLocalStorage("codex-panel:secret-environment")');
  assert.ok(remaining.every((mapping) => mapping.name !== "PANEL_SMOKE_KEY"));
  assert.equal(await evaluate('app.secretStorage.getSecret("panel-smoke")'), smokeSecretValue, "Unlinking preserves the secret");

  const last = `${mappings}.lastElementChild`;
  const lastButton = (label) => `${last}.querySelector(${JSON.stringify(button(label))})`;
  const edit = `${last}.querySelector(${JSON.stringify(nameField)})`;
  await press(source, lastButton("Edit variable"));
  const original = await evaluate(`${edit}.value`);
  await setInputValue(evaluate, edit, "UNSAVED_CHANGE");
  await press(source, lastButton("Cancel"));
  await until(
    () => evaluate(`${last}.ownerDocument.activeElement === ${lastButton("Edit variable")}`),
    "Cancel returns focus to Edit variable",
  );
  await press(source, lastButton("Edit variable"));
  assert.equal(await evaluate(`${edit}.value`), original, "Cancel discards the draft");
  await setInputValue(evaluate, edit, "AAA_RENAMED");
  const beforeSave = await listTop();
  await press(source, lastButton("Save changes"));
  await until(
    () =>
      evaluate(`(() => {
    const list = ${mappings};
    const edit = list.ownerDocument.activeElement;
    const row = edit?.closest(".setting-item");
    const rect = edit.getBoundingClientRect(), bounds = list.getBoundingClientRect();
    return edit.ariaLabel === "Edit variable" && row?.querySelector(".setting-item-name").textContent === "AAA_RENAMED"
      && rect.top >= bounds.top && rect.bottom <= bounds.bottom;
  })()`),
    "Renaming returns focus to the visible, re-sorted row",
  );
  assert.ok(Math.abs((await listTop()) - beforeSave) <= 1, "Renaming keeps the settings page in place");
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

const input = query(".codex-panel__composer-input");
const sendButton = 'button.codex-panel__send[aria-label="Send"]:enabled';
const starter = "Desktop smoke conversation";
const fixtureAnswer = "The desktop fixture is ready.";

async function send(source, message) {
  await press(source, input);
  await source.call("Input.insertText", { text: message });
  await press(source, query(sendButton));
}
const stream = 'document.querySelector(".codex-panel__thread-stream")';
async function startConversation(source) {
  const { evaluate } = source;
  await evaluate("const originalPanel = app.workspace.getLeavesOfType('codex-panel-view')[0]");
  await send(source, starter);
  const originalThread = await until(() => evaluate("originalPanel.getViewState().state.threadId"), "First conversation ID");
  await until(() => evaluate(`${stream}.textContent.includes(${JSON.stringify(fixtureAnswer)})`), "Completed desktop reply");
  return originalThread;
}

async function checkConversation(source, originalThread) {
  const { evaluate } = source;
  await send(source, "Desktop smoke interrupt this response");
  const interrupt = '.codex-panel__send[aria-label="Interrupt"]:enabled';
  await press(source, query(interrupt));
  await until(() => evaluate(`!${query(interrupt)}`), "Interrupted turn releases composer");
  await send(source, "/help");
  await until(() => evaluate(`${stream}.textContent.includes("Available slash commands")`), "Local command after interrupt");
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
  await until(() => evaluate(`${stream}.scrollHeight > ${stream}.clientHeight + 50`), "Scrollable conversation");
  await evaluate(`${input}.focus(); ${stream}.scrollTop = ${stream}.scrollHeight`);
  const previousTop = await until(() => evaluate(`${stream}.scrollTop`));
  await source.key("ArrowUp");
  await until(() => evaluate(`${stream}.scrollTop < ${previousTop}`), "ArrowUp scrolls the conversation from the composer");
  await audit(source, "Transcript", stream);
}

async function checkArchive(source, originalThread) {
  const { evaluate } = source;
  const row = query(".codex-panel-threads .codex-panel-threads__row-main");
  const header = ".codex-panel__conversation-header";
  await command(source, "open-threads-view");
  await until(() => evaluate(`!!${row}`), "Conversation appears in the active list before archiving");
  await hover(source, query(header));
  await press(source, query(header + ' button[aria-label="Archive thread"]'));
  await press(source, query(header + ' button[aria-label="Save and archive thread"]'));
  await until(() => evaluate("!originalPanel.getViewState().state.threadId"), "Archived conversation closes");
  await command(source, "open-threads-view");
  await until(
    () => evaluate(`${query(".codex-panel-threads__empty")}?.textContent === "No threads"`),
    "Archived conversation leaves the active list",
  );

  const archiveFolder = join(process.env.PANEL_VAULT, "Codex Archives");
  const files = await readdir(archiveFolder);
  assert.equal(files.length, 1);
  const archivePath = join(archiveFolder, files[0]);
  const saved = await readFile(archivePath, "utf8");
  const messages = saved.split(/\r?\n/).filter((line) => line === starter || line === fixtureAnswer);
  assert.deepEqual(messages, [starter, fixtureAnswer], "Saved Markdown contains the prompt and reply once, in order");

  await openSettings(evaluate);
  const restore = `${settingsPage}.querySelector('.codex-panel-settings__archived-row [aria-label="Restore thread"]:not(:disabled)')`;
  await press(source, restore);
  await until(
    () => evaluate(`!${settingsPage}.querySelector(".codex-panel-settings__archived-row")`),
    "Restored conversation leaves the archived list",
  );
  await evaluate("app.setting.close()");

  await command(source, "open-threads-view");
  await press(source, row);
  const currentThread = () => evaluate("originalPanel.getViewState().state.threadId");
  const restoredThread = await until(currentThread, "Restored conversation opens");
  assert.equal(restoredThread, originalThread, "Restore opens the original conversation ID");
  await until(() => evaluate(`${stream}.textContent.includes(${JSON.stringify(fixtureAnswer)})`), "Restored conversation history");
  await send(source, "Desktop smoke continuation");
  await until(() => evaluate(`${stream}.textContent.includes("Continued the restored conversation.")`), "Reply after restoration");
  assert.equal(await currentThread(), originalThread, "Continuation stays on the restored conversation");
  assert.deepEqual(await readdir(archiveFolder), files, "Continuing keeps exactly one archive");
  assert.equal(await readFile(archivePath, "utf8"), saved, "Continuing leaves the saved archive unchanged");
  console.log("Verified saved transcript, restored ID and history, and continuation.");
  await checkReplyActions(source);
}

async function checkReplyActions(source) {
  const { evaluate } = source;
  await evaluate('(async () => { await app.vault.create("Reply target.md", "Opened from a Codex reply."); })()');
  const reply = '.codex-panel__stream-item--assistant:has(a[data-href="Reply target"])';
  const link = query(reply + " a.internal-link");
  await hover(source, link);
  await press(source, query(reply + ' button[aria-label="Copy message"]'));
  await until(
    () => evaluate('[...document.querySelectorAll(".notice")].some(notice => notice.textContent === "Copied message.")'),
    "Reply reaches the clipboard",
  );
  await press(source, input);
  await source.key("v", { control: true });
  const markdown = "Continued the restored conversation.\n\n[[Reply target|Open the reply note]]";
  await until(async () => (await evaluate(`${input}.value`)) === markdown, "Pasting the copied reply reproduces its source Markdown");
  await setInputValue(evaluate, input, "");
  await press(source, link);
  await noteFocused(source, "Reply target.md");
  console.log("Verified copying reply Markdown and opening its wikilink.");
}

async function checkPopout(source, originalThread) {
  const { evaluate } = source;
  const mirror = ".codex-panel-textarea-height-mirror";
  await evaluate("const popout = app.workspace.moveLeafToPopout(app.workspace.getLeavesOfType('codex-panel-view')[0])");
  await press(source, `popout.doc.querySelector('[aria-label="Show status"]')`);
  const statusOpen = () => evaluate('!!popout.doc.querySelector(".codex-panel__status-panel-item")');
  await until(statusOpen);
  await audit(source, "Popout status", 'popout.doc.querySelector(".codex-panel__toolbar")', true);
  await evaluate('app.workspace.revealLeaf(app.workspace.getLeavesOfType("file-explorer")[0])');
  await press(source, query('.nav-file-title[data-path="Tag sample.md"]'));
  await noteFocused(source, "Tag sample.md");
  assert.ok(await statusOpen(), "Pointer events in the original window leave the popout menu open");
  await press(source, 'popout.doc.querySelector(".codex-panel__composer-input")');
  await until(async () => !(await statusOpen()));
  const popoutInput = 'popout.doc.querySelector(".codex-panel__composer-input")';
  const transcript = 'popout.doc.querySelector(".codex-panel__thread-stream")';
  const setDraft = (text) => setInputValue(evaluate, popoutInput, text);
  const composerSize = () =>
    evaluate(`(() => {
      const composer = popout.doc.querySelector(".codex-panel__composer-input");
      return { height: composer.clientHeight, scrollHeight: composer.scrollHeight, overflow: popout.win.getComputedStyle(composer).overflowY };
    })()`);
  const emptyHeight = (await composerSize()).height;
  await setDraft("wrapped word ".repeat(400).trimEnd());
  await until(async () => {
    const size = await composerSize();
    return size.height > emptyHeight && size.scrollHeight > size.height && size.overflow === "auto";
  }, "Long popout draft expands and scrolls");
  await inspect(source, popoutInput, async ({ evaluate, key }, field) => {
    const middle = await evaluate(`(() => {
      const input = ${field};
      const middle = Math.floor(input.value.length / 2);
      input.focus();
      input.setSelectionRange(middle, middle);
      return middle;
    })()`);
    await key("ArrowDown");
    await until(async () => (await evaluate(`${field}.selectionStart`)) > middle, "ArrowDown moves the caret within the wrapped draft");
  });
  console.log("Verified ArrowDown moves the caret within the wrapped popout draft.");
  await setDraft("");
  await until(async () => {
    const size = await composerSize();
    return size.height === emptyHeight && size.overflow === "hidden";
  });
  await evaluate(
    "const popoutPanel = app.workspace.getLeavesOfType('codex-panel-view').find(leaf => leaf.view.containerEl.ownerDocument === popout.doc)",
  );
  assert.equal(await evaluate("popoutPanel.getViewState().state.threadId"), originalThread);
  await until(() => evaluate(`${transcript}.textContent.includes(${JSON.stringify(fixtureAnswer)})`), "Conversation appears in the popout");
  await command(source, "new-chat");
  await until(() =>
    evaluate(
      `app.workspace.getLeavesOfType('codex-panel-view').length === 1 && !popoutPanel.getViewState().state.threadId && !${transcript}.textContent.includes(${JSON.stringify(fixtureAnswer)})`,
    ),
  );
  await evaluate("const closedDoc = popout.doc, closingWindow = popout.win; closingWindow.close()");
  await until(
    () => evaluate(`closingWindow.closed && !closedDoc.querySelector(${JSON.stringify(mirror)})`),
    "Closing the popout releases its mirror",
  );
  await command(source, "open-panel");
  await until(() => evaluate(`!!${input}`));
  const mainHeight = await evaluate(`${input}.clientHeight`);
  await setInputValue(evaluate, input, "Main window\nstill accepts\na multiline draft.");
  await until(() => evaluate(`${input}.clientHeight > ${mainHeight}`));
  await evaluate("app.plugins.disablePlugin('codex-panel')");
  await until(() => evaluate(`!${query(mirror)}`), "Plugin unload removes the height mirror");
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
      if (scenario !== "archive") await seedTagNotes(evaluate);
      if (scenario === "all" || scenario === "composer") {
        await verifyVaultComposer(source);
        await checkReadingSelection(source);
        await setInputValue(evaluate, input, "");
        await checkRewrite(source);
      }
      if (scenario === "composer") return;

      const thread = await startConversation(source);
      if (scenario === "archive") return await checkArchive(source, thread);
      await checkConversation(source, thread);
      if (scenario !== "popout") await checkNavigation(source);
      if (scenario === "navigation") return;
      if (scenario === "all") await checkArchive(source, thread);
      await checkPopout(source, thread);
      if (scenario === "popout") return;
    }
    await checkSettings(source);
  } catch (error) {
    await diagnose(source);
    throw error;
  } finally {
    try {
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
