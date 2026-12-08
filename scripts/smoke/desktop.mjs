import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";

export const targets = async () => (await fetch(`${process.env.PANEL_CDP}/json/list`)).json();
export async function until(check) {
  for (let i = 0; i < 150; i++) {
    const value = await check();
    if (value) return value;
    await sleep(200);
  }
  throw Error(`Timed out: ${check}`);
}
export async function connect(target) {
  const socket = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((resolve, reject) => {
    socket.onopen = resolve;
    socket.onerror = reject;
  });
  let seq = 0;
  const pending = new Map();
  socket.onmessage = ({ data }) => {
    const reply = JSON.parse(data);
    const id = reply?.id;
    if (!Number.isSafeInteger(id) || id <= 0) return;
    const request = pending.get(id);
    if (!request) return;
    pending.delete(id);
    request.resolve(reply);
  };
  async function call(method, params) {
    const id = ++seq;
    const request = Promise.withResolvers();
    pending.set(id, request);
    socket.send(JSON.stringify({ id, method, params }));
    const result = await request.promise;
    if (result.error) throw Error(JSON.stringify(result.error));
    return result.result;
  }
  async function evaluate(expression) {
    const res = await call("Runtime.evaluate", { expression, awaitPromise: true, returnByValue: true });
    if (res.exceptionDetails) throw Error(res.exceptionDetails.exception?.description ?? res.exceptionDetails.text);
    return res.result.value;
  }
  async function click(point) {
    const [x, y] = point;
    await call("Input.dispatchMouseEvent", { type: "mousePressed", x, y, button: "left", clickCount: 1 });
    await call("Input.dispatchMouseEvent", { type: "mouseReleased", x, y, button: "left", clickCount: 1 });
  }
  return {
    call,
    evaluate,
    click,
    // Some Electron versions don't acknowledge this command before quitting.
    quitBrowser: () => socket.send(JSON.stringify({ id: ++seq, method: "Browser.close" })),
    close: () => socket.close(),
  };
}
export async function openPanelVault() {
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
  return { page, source };
}

const settingsPage = "(app.setting.activeTab?.containerEl)";
const smokeSecretValue = "dummy-secret-value-for-panel-desktop-smoke";
const mappingStorageKey = "codex-panel:secret-environment";
const nameField = 'input[aria-label="Environment variable name"]';
const secretField = 'select[aria-label="Existing Obsidian secret"]';
const mappings = '[role="region"][aria-label="Linked environment variables"]';
const clickSettingsButton = (evaluate, label) =>
  evaluate(`[...${settingsPage}.querySelectorAll("button")].find(el => el.ariaLabel === ${JSON.stringify(label)}).click()`);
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

async function verifyVaultComposer({ evaluate, call, click }) {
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
  for (const [key, indices] of [
    ["ArrowDown", [1, 2, 3, 4, 5, 6, 7]],
    ["ArrowUp", [6, 5, 4, 3, 2, 1, 0]],
  ]) {
    for (const index of indices) {
      await call("Input.dispatchKeyEvent", { type: "keyDown", key, code: key });
      await call("Input.dispatchKeyEvent", { type: "keyUp", key, code: key });
      await until(() => evaluate(`${rows}[${index}].ariaSelected === "true"`));
    }
    const index = indices.at(-1);
    await until(() =>
      evaluate(`(() => {
      const row = ${rows}[${index}].getBoundingClientRect(), bounds = ${list}.getBoundingClientRect();
      return row.top >= bounds.top - 1 && row.bottom <= bounds.bottom + 1;
    })()`),
    );
  }
  const option = await evaluate(`(() => {
    const row = ${rows}[1], rect = row.getBoundingClientRect();
    return { label: row.querySelector(".codex-panel__suggestion-label").textContent, center: [rect.x + rect.width / 2, rect.y + rect.height / 2] };
  })()`);
  await click(option.center);
  await until(async () => (await evaluate(`${composer}.value`)) === `${option.label} `);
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
  await evaluate(`${composer}.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }))`);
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

async function runProbe() {
  const { source } = await openPanelVault();
  const { evaluate } = source;
  try {
    if (process.argv[2] === "--after-restart") {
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
      const lastMapping = `${settingsPage}.querySelector(${JSON.stringify(mappings)}).lastElementChild`;
      const actionInRow = (label) => `${lastMapping}.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)})`;
      async function clickRowAction(label) {
        const button = actionInRow(label);
        const bounds = await until(() =>
          evaluate(`(() => {
          const button = ${button};
          button.scrollIntoView({block: "center", inline: "nearest", behavior: "instant"});
          const {x, y, width, height} = button.getBoundingClientRect();
          const center = [x + width / 2, y + height / 2];
          return button.contains(button.ownerDocument.elementFromPoint(...center)) && center;
        })()`),
        );
        // Obsidian can open its settings in a separate Electron window.
        for (const target of await targets()) {
          if (target.type !== "page") continue;
          const window = await connect(target);
          try {
            const hit = await window.evaluate(`document.elementFromPoint(...${JSON.stringify(bounds)})?.closest("button")?.ariaLabel`);
            if (hit !== label) continue;
            await window.click(bounds);
            return;
          } finally {
            window.close();
          }
        }
        throw Error(`Could not reach the settings button "${label}"`);
      }
      const originalName = await evaluate(`${lastMapping}.querySelector(".setting-item-name").textContent`);
      await clickRowAction("Edit variable");
      const editName = `${lastMapping}.querySelector(${JSON.stringify(nameField)})`;
      await until(() => evaluate(`${editName}?.ownerDocument.activeElement === ${editName}`));
      assert.equal(await evaluate(`${editName}.value`), originalName);
      assert.equal(await evaluate(`${lastMapping}.querySelector(${JSON.stringify(secretField)}).value`), "panel-smoke");
      await setInputValue(evaluate, editName, "UNSAVED_CHANGE");
      await clickRowAction("Cancel");
      await until(() => evaluate(`${lastMapping}.ownerDocument.activeElement === ${actionInRow("Edit variable")}`));
      assert.equal(await evaluate(`${lastMapping}.querySelector(".setting-item-name").textContent`), originalName);
      assert.equal(
        await evaluate(
          `app.loadLocalStorage(${JSON.stringify(mappingStorageKey)}).find(row => row.name === ${JSON.stringify(originalName)})?.name`,
        ),
        originalName,
      );
      assert.equal(
        await evaluate(`(() => {
          const list = ${settingsPage}.querySelector(${JSON.stringify(mappings)});
          const row = [...list.children].find(el => el.querySelector(".setting-item-name").textContent === "PANEL_SMOKE_KEY");
          row.querySelector('button[aria-label="Unlink variable"]').click();
          return app.loadLocalStorage(${JSON.stringify(mappingStorageKey)}).every(mapping => mapping.name !== "PANEL_SMOKE_KEY") &&
            app.secretStorage.getSecret("panel-smoke") === ${JSON.stringify(smokeSecretValue)};
        })()`),
        true,
        "Unlinking removes the mapping without deleting its Obsidian secret",
      );
      await clickRowAction("Edit variable");
      await setInputValue(evaluate, editName, "AAA_RENAMED");
      const topBeforeSave = await evaluate(`(() => {
        const list = ${settingsPage}.querySelector(${JSON.stringify(mappings)});
        const top = list.getBoundingClientRect().top;
        ${actionInRow("Save changes")}.click();
        return top;
      })()`);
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
      return;
    }
    assert.equal(await evaluate("app.commands.executeCommandById('codex-panel:open-panel')"), true);
    const rightPanel = ".mod-right-split .workspace-leaf-content[data-type='codex-panel-view']";
    const panelVisible = () => evaluate(`document.querySelector(${JSON.stringify(rightPanel)})?.getBoundingClientRect().width > 0`);
    await until(panelVisible);
    await evaluate("app.workspace.getLeavesOfType('codex-panel-view')[0].detach()");
    await until(() => evaluate(`!document.querySelector(${JSON.stringify(rightPanel)})`));
    assert.equal(
      await evaluate(`(() => {
      const ribbon = [...document.querySelectorAll(".workspace-ribbon .clickable-icon")]
        .find(el => el.getAttribute("aria-label")?.endsWith("Open panel"));
      ribbon?.click();
      return !!ribbon;
    })()`),
      true,
    );
    await until(panelVisible);
    let clicked = false;
    await until(async () => {
      await evaluate("document.querySelector('[aria-label=\"Show status\"]')?.click()");
      if (await evaluate("[...document.querySelectorAll('.codex-panel__status-panel-item')].some(el=>el.textContent.trim()==='Reconnect')"))
        return true;
      if (!clicked)
        clicked = await evaluate(
          "(()=>{const el=[...document.querySelectorAll('.codex-panel__status-panel-item')].find(el=>el.textContent.trim()==='Connect');el?.click();return !!el})()",
        );
      return false;
    });
    console.log("Codex Panel connected in the test vault.");
    await verifyVaultComposer(source);
    const input = 'document.querySelector(".codex-panel__composer-input")';
    const stream = 'document.querySelector(".codex-panel__thread-stream")';
    await evaluate("const originalPanel = app.workspace.getLeavesOfType('codex-panel-view')[0]");
    await setInputValue(evaluate, input, "Desktop smoke conversation");
    await evaluate('document.querySelector(".codex-panel__send").click()');
    const originalThread = await until(() => evaluate("originalPanel.getViewState().state.threadId"));
    await evaluate(`document.querySelector('.codex-panel__send[aria-label="Interrupt"]')?.click()`);
    await until(() => evaluate(`!document.querySelector('.codex-panel__send[aria-label="Interrupt"]')`));
    await setInputValue(evaluate, input, "/help");
    await until(() => evaluate(`!!document.querySelector('.codex-panel__send[aria-label="Send"]:enabled')`));
    await evaluate('document.querySelector(".codex-panel__send").click()');
    await until(() => evaluate(`${stream}.textContent.includes("Available slash commands")`));
    assert.equal(await evaluate("app.commands.executeCommandById('codex-panel:open-new-panel')"), true);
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
    const previousTop = await evaluate(`${stream}.scrollTop`);
    await source.call("Input.dispatchKeyEvent", { type: "keyDown", key: "ArrowUp", code: "ArrowUp" });
    await source.call("Input.dispatchKeyEvent", { type: "keyUp", key: "ArrowUp", code: "ArrowUp" });
    await until(() => evaluate(`${stream}.scrollTop < ${previousTop}`));
    const mirror = ".codex-panel-textarea-height-mirror";
    await evaluate("const popout = app.workspace.moveLeafToPopout(app.workspace.getLeavesOfType('codex-panel-view')[0])");
    await until(() => evaluate('!!popout.doc.querySelector(".codex-panel__composer-input")'));
    await evaluate(`popout.doc.querySelector('[aria-label="Show status"]')?.click()`);
    const statusOpen = () => evaluate('!!popout.doc.querySelector(".codex-panel__status-panel-item")');
    await until(statusOpen);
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
    assert.equal(await evaluate("app.commands.executeCommandById('codex-panel:new-chat')"), true);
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
    assert.equal(await evaluate("app.commands.executeCommandById('codex-panel:open-panel')"), true);
    await until(() => evaluate(`!!${input}`));
    const mainHeight = await evaluate(`${input}.clientHeight`);
    await setInputValue(evaluate, input, "Main window\nstill accepts\na multiline draft.");
    await until(() => evaluate(`${input}.clientHeight > ${mainHeight}`));
    await evaluate("app.plugins.disablePlugin('codex-panel')");
    assert.equal(await evaluate(`!!document.querySelector("${mirror}")`), false);
    console.log("The main composer expanded after closing the popout, and unloading released the sizing elements.");
    await evaluate("app.plugins.enablePlugin('codex-panel')");

    await evaluate(`app.secretStorage.setSecret("panel-smoke", ${JSON.stringify(smokeSecretValue)})`);
    await openSecretSettings(evaluate);
    assert.equal(await evaluate(`!!${settingsPage}.querySelector(${JSON.stringify(nameField)})`), false, "The editor is closed by default");
    await clickSettingsButton(evaluate, "Add variable");
    const setField = (selector, value, event) =>
      setInputValue(evaluate, `${settingsPage}.querySelector(${JSON.stringify(selector)})`, value, event);
    const confirmDisabled = (label) =>
      evaluate(`${settingsPage}.querySelector(${JSON.stringify(`button[aria-label="${label}"]`)}).disabled`);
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
    await clickSettingsButton(evaluate, "Link to Codex");
    await until(() => evaluate(`!!${settingsPage}.querySelector(${JSON.stringify(mappings)})`));
    await clickSettingsButton(evaluate, "Edit variable");
    await setField(secretField, "", "change");
    assert.equal(await confirmDisabled("Save changes"), true, "Editing also requires a selected secret");
    await setField(secretField, "panel-smoke", "change");
    await setField(nameField, "PANEL_SMOKE_KEY", "input");
    await clickSettingsButton(evaluate, "Save changes");
    await verifySecretMapping(evaluate);
    assert.equal(
      await evaluate(
        `${settingsPage}.ownerDocument.activeElement?.closest(".setting-item")?.querySelector(".setting-item-name")?.textContent`,
      ),
      "PANEL_SMOKE_KEY",
      "Saving returns focus to the renamed row",
    );
    console.log("Incomplete mappings are rejected and a saved edit returns focus to its row.");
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
