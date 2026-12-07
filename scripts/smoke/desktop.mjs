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
const mappings = ".codex-panel-settings__secret-list";
const addRow = ".codex-panel-settings__secret-editor .setting-item";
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
  const draft = await until(() => evaluate(`${composer}.value.includes("![[Codex Attachments/codex-panel-") && ${composer}.value`));
  const generated = /!\[\[(Codex Attachments\/codex-panel-\d{8}-\d{6}\.png)\]\]/.exec(draft);
  assert.ok(generated, draft);
  const expected = [
    ["", "Codex Attachments/Paper.pdf", [1]],
    ["", "Codex Attachments/Paper 2.pdf", [0, 127, 128, 255]],
    ["!", `Codex Attachments/${"a".repeat(116)}.png`, [137, 80, 78, 71]],
    ["!", generated[1], [2]],
  ];
  assert.deepEqual(
    draft.match(/!?\[\[[^\]]+\]\]/g),
    expected.map(([prefix, path]) => `${prefix}[[${path}]]`),
  );
  for (const [, path, bytes] of expected) {
    assert.deepEqual(
      await evaluate(`(async () => [...new Uint8Array(await app.vault.readBinary(
      app.vault.getFileByPath(${JSON.stringify(path)})))])()`),
      bytes,
      path,
    );
  }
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
      const actionGeometry = await evaluate(`(() => {
        const page = ${settingsPage};
        const controls = [...page.querySelectorAll("button")];
        const [refresh, add, edit, unlink] = [
          /^(Refresh|Refreshing) Codex details$/,
          /^Add variable$/,
          /^Edit variable$/,
          /^Unlink variable$/,
        ].map(label => controls.find(control => label.test(control.ariaLabel)).getBoundingClientRect());
        return {
          sizes: [refresh, add, edit, unlink].map(({ width, height }) => [width, height]),
          aligned: Math.abs(add.right - unlink.right) < 1,
        };
      })()`);
      const [refreshSize, ...secretSizes] = actionGeometry.sizes;
      for (const size of secretSizes) assert.deepEqual(size, refreshSize, "Settings action buttons share the reload button size");
      assert.equal(actionGeometry.aligned, true, "The add and unlink actions share the same right edge");
      console.log(`Settings action button size: ${refreshSize.join(" × ")} CSS px`);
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
      const inlineEdit = await evaluate(`(async () => {
        const page = ${settingsPage};
        const list = page.querySelector(${JSON.stringify(mappings)});
        const row = list.lastElementChild;
        const edit = row.querySelector('button[aria-label="Edit variable"]');
        const snapshot = () => ({
          scroll: list.scrollTop,
          rows: [...list.children].map(child => {
            const { top, height } = child.getBoundingClientRect();
            return [top, height];
          }),
        });
        const bounds = (selector) => {
          const { left, top, width, height } = row.querySelector(selector).getBoundingClientRect();
          return [left, top, width, height];
        };
        const add = page.querySelector('button[aria-label="Add variable"]');
        add.click();
        const divider = (element, pseudo) => {
          const { content, borderTopWidth, borderTopColor, left, right } = getComputedStyle(element, pseudo);
          return [content, borderTopWidth, borderTopColor, left, right];
        };
        const addDivider = divider(page.querySelector(${JSON.stringify(addRow)}), "::after");
        const rowDivider = divider(list.children[1], "::before");
        const addInputLeft = page.querySelector(${JSON.stringify(nameField)}).getBoundingClientRect().left;
        const addSelectLeft = page.querySelector(${JSON.stringify(secretField)}).getBoundingClientRect().left;
        page.querySelector('button[aria-label="Cancel"]').click();
        const before = snapshot();
        const normalButtons = [bounds('button[aria-label="Edit variable"]'), bounds('button[aria-label="Unlink variable"]')];
        const nameLeft = row.querySelector(".setting-item-name").getBoundingClientRect().left;
        edit.click();
        await new Promise(resolve => row.ownerDocument.defaultView.requestAnimationFrame(resolve));
        const input = row.querySelector(${JSON.stringify(nameField)});
        const select = row.querySelector(${JSON.stringify(secretField)});
        const editing = snapshot();
        const editingButtons = [bounds('button[aria-label="Cancel"]'), bounds('button[aria-label="Save changes"]')];
        const inputBox = input.getBoundingClientRect(), selectBox = select.getBoundingClientRect();
        const opensInRow = row.ownerDocument.activeElement === input &&
          !page.querySelector(".codex-panel-settings__secret-editor input");
        const alignedFields = Math.abs(nameLeft - inputBox.left) < 1 &&
          inputBox.right < selectBox.left && Math.abs(inputBox.top - selectBox.top) < 1;
        const oldSecretSelected = select.value === "panel-smoke";
        row.querySelector('button[aria-label="Cancel"]').click();
        return { before, editing, cancelled: snapshot(), normalButtons, editingButtons, opensInRow, addDivider, rowDivider,
          alignedFields, oldSecretSelected, focusRestored: row.ownerDocument.activeElement === edit,
          addFieldPositions: [addInputLeft, addSelectLeft], editFieldPositions: [inputBox.left, selectBox.left] };
      })()`);
      assert.deepEqual(inlineEdit.editing, inlineEdit.before, "Opening edit preserves row positions and list scroll");
      assert.deepEqual(inlineEdit.cancelled, inlineEdit.before, "Cancel preserves row positions and list scroll");
      assert.deepEqual(inlineEdit.editingButtons, inlineEdit.normalButtons, "The two inline actions occupy the original button boxes");
      assert.equal(inlineEdit.opensInRow && inlineEdit.focusRestored, true, "Editing and cancelling keep focus in the original row");
      assert.equal(inlineEdit.alignedFields, true, "The input starts at the variable name and the dropdown sits beside it");
      assert.equal(inlineEdit.oldSecretSelected, true, "Existing mappings preselect their linked secret");
      assert.notEqual(inlineEdit.addDivider[0], "none", "Adding above linked variables shows a divider");
      assert.deepEqual(inlineEdit.addDivider, inlineEdit.rowDivider, "The add divider matches the native list divider");
      assert.deepEqual(inlineEdit.addFieldPositions, inlineEdit.editFieldPositions, "Add and edit align both fields horizontally");
      console.log(`Add and edit share input and dropdown positions: ${inlineEdit.editFieldPositions.join(", ")} CSS px.`);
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
    await until(() => evaluate(`!!document.querySelector("${mirror}")`));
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
    assert.equal(await evaluate(`!!popout.doc.querySelector("${mirror}")`), true, "Popout composer created its mirror");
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
    assert.equal(await evaluate(`!!document.querySelector("${mirror}")`), true, "Main window retained its mirror");
    await evaluate("app.plugins.disablePlugin('codex-panel')");
    assert.equal(await evaluate(`!!document.querySelector("${mirror}")`), false);
    console.log("Closing the popout and unloading the plugin released their textarea mirrors.");
    await evaluate("app.plugins.enablePlugin('codex-panel')");

    await evaluate(`app.secretStorage.setSecret("panel-smoke", ${JSON.stringify(smokeSecretValue)})`);
    await openSecretSettings(evaluate);
    assert.equal(await evaluate(`!!${settingsPage}.querySelector(${JSON.stringify(nameField)})`), false, "The editor is closed by default");
    await clickSettingsButton(evaluate, "Add variable");
    assert.equal(
      await evaluate(`getComputedStyle(${settingsPage}.querySelector(${JSON.stringify(addRow)}), "::after").content`),
      "none",
      "Adding the first variable does not show a divider",
    );
    assert.deepEqual(
      await evaluate(`(() => {
        const page = ${settingsPage};
        const name = page.querySelector(${JSON.stringify(nameField)});
        const secret = page.querySelector(${JSON.stringify(secretField)});
        const tooltipSetting = control => getComputedStyle(control).getPropertyValue("--no-tooltip").trim();
        return [name.placeholder, secret.value, secret.selectedOptions[0].textContent, tooltipSetting(name), tooltipSetting(secret)];
      })()`),
      ["VARIABLE_NAME", "", "-", "true", "true"],
      "The inputs keep accessible names without hover tooltips, and an unselected secret displays a dash",
    );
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
    assert.deepEqual(
      await evaluate(`(() => {
        const list = ${settingsPage}.querySelector(${JSON.stringify(mappings)});
        const tooltipSetting = element => element.ownerDocument.defaultView.getComputedStyle(element).getPropertyValue("--no-tooltip").trim();
        return [tooltipSetting(list), ...[...list.querySelectorAll("button")].map(button => [button.ariaLabel, tooltipSetting(button)])];
      })()`),
      ["true", ["Edit variable", "false"], ["Unlink variable", "false"]],
      "Only the action icons have tooltips, using their action names without the variable name",
    );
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
    console.log("Only action icons show tooltips, and incomplete mappings cannot be applied.");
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
