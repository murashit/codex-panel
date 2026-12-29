import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { press, until, inspect } from "./desktop-driver.mjs";

export const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const composer = ".codex-panel__composer-input";
const sidebar = ".codex-panel-threads";
const toolbar = ".codex-panel__toolbar";
const title = ".codex-panel-threads__row-main[aria-current]";

export async function focused(page, selector) {
  await until(() => page.evaluate(`document.activeElement?.matches(${JSON.stringify(selector)})`), "Focus " + selector);
  assert.ok(
    await page.evaluate(`(() => {
    const el = document.activeElement, {x,y,width,height} = el.getBoundingClientRect();
    return width > 0 && height > 0 && el.contains(document.elementFromPoint(x+width/2,y+height/2));
  })()`),
    "Focus is obscured: " + selector,
  );
}

export async function command(page, name) {
  const id = "codex-panel:" + name;
  assert.ok(await page.evaluate(`app.commands.executeCommandById(${JSON.stringify(id)})`), id);
}

export async function audit(source, surface, expression, noTabStops = false) {
  return inspect(source, expression, async ({ call, evaluate }, element) => {
    const {
      result: { objectId },
    } = await call("Runtime.evaluate", { expression: element });
    const { nodes } = await call("Accessibility.queryAXTree", { objectId });
    await call("Runtime.releaseObject", { objectId });
    const roles = new Set(["button", "textbox", "combobox", "checkbox", "switch", "radio", "link", "option"]);
    const controls = nodes.filter((node) => !node.ignored && roles.has(node.role.value));
    assert.ok(controls.length, surface + " has no accessible controls");
    for (const node of controls.filter((node) => !node.name?.value?.trim())) {
      const role = node.role.value;
      assert.ok(surface === "Settings" && ["checkbox", "switch", "combobox"].includes(role), surface + " has an unnamed " + role);
      const { object } = await call("DOM.resolveNode", { backendNodeId: node.backendDOMNodeId });
      const { result } = await call("Runtime.callFunctionOn", {
        objectId: object.objectId,
        functionDeclaration: `function(){
          const row = this.closest(".setting-item");
          const fields = row?.querySelectorAll('input,select:not([aria-hidden=true]),button,[role=switch],[role=checkbox],[role=combobox]');
          if (fields?.length === 1 && fields[0] === this) return row.querySelector(".setting-item-name")?.innerText;
        }`,
        returnByValue: true,
      });
      await call("Runtime.releaseObject", { objectId: object.objectId });
      assert.ok(result.value?.trim(), "Unnamed settings " + role + " needs a single labeled row");
      node.settingName = result.value.trim();
    }
    if (noTabStops) {
      const stops = await evaluate(`[...${element}.querySelectorAll("button,input,textarea,select,summary,a[href],[tabindex]")]
        .filter(el => el.getClientRects().length && !el.matches(":disabled") && el.tabIndex >= 0)
        .map(el => el.ariaLabel || el.textContent || el.localName)`);
      assert.deepEqual(stops, [], surface + " adds Tab stops");
    }
    return controls;
  });
}

async function pressRow(source, selector, row) {
  await press(source, query(selector), {
    held: async ({ evaluate }, element) => {
      const state = await evaluate(`(() => {
      const row = ${element}.closest(${JSON.stringify(row)});
      const rings = [row, ${element}].map(el => {
        const {boxShadow,outlineStyle} = getComputedStyle(el);
        return [boxShadow,outlineStyle];
      });
      return {hover: row.matches(":hover"), focus: row.matches(":focus-within"), rings};
    })()`);
      assert.ok(state.hover && !state.focus, selector + " should hover without taking focus while held");
      assert.ok(
        state.rings.every(([shadow, outline]) => shadow === "none" && outline === "none"),
        selector + " shows a focus ring while held",
      );
    },
  });
}

async function checkRows(page, root, entry) {
  const main = root + " " + title;
  const row = root + " .codex-panel-ui__nav-row";
  await until(() => page.evaluate(`!!${query(main)}`));
  await audit(page, root, query(root), true);
  await page.key(entry);
  await focused(page, main);
  assert.ok(
    await page.evaluate(`(() => {
    const el = document.activeElement, row = el.closest(".codex-panel-ui__nav-row");
    return el.ariaCurrent === "true" && getComputedStyle(row).backgroundColor !== "rgba(0, 0, 0, 0)" &&
      getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)" && getComputedStyle(el).boxShadow === "none";
  })()`),
    "The active thread is highlighted across its entire row",
  );
  const shadow = () => page.evaluate('getComputedStyle(document.activeElement.closest(".codex-panel-ui__nav-row")).boxShadow');
  const focus = await shadow();
  assert.notEqual(focus, "none", "Keyboard focus should cover the row");
  await page.key("ArrowRight");
  await focused(page, row + " [data-thread-rename]");
  await page.key("ArrowLeft");
  await focused(page, main);
  const original = await page.evaluate("document.activeElement.textContent");
  for (const finish of ["Escape", "Enter"]) {
    await page.key("F2");
    await focused(page, row + " input");
    const editing = await shadow();
    assert.ok(editing !== "none" && editing !== focus, "Editing has a distinct full-row highlight");
    assert.ok(
      await page.evaluate("document.activeElement.selectionEnd > document.activeElement.selectionStart"),
      "Rename selects the title",
    );
    const name = "Desktop smoke renamed from " + (root === sidebar ? "sidebar" : "history");
    await page.call("Input.insertText", { text: name });
    assert.equal(await page.evaluate("document.activeElement.value"), name);
    await page.key(finish);
    await focused(page, main);
    assert.equal(await shadow(), focus);
    if (finish === "Enter") {
      await until(() =>
        page.evaluate(
          `document.activeElement.textContent === ${JSON.stringify(name)} && ${query(".codex-panel__conversation-title")}.textContent === ${JSON.stringify(name)}`,
        ),
      );
    } else assert.equal(await page.evaluate("document.activeElement.textContent"), original);
  }
  await page.key("ArrowRight");
  await page.key("ArrowRight");
  await focused(page, row + ' [aria-label="Archive thread"]');
  await page.key("Enter");
  await focused(page, row + " .codex-panel-threads__archive-default");
  await page.key("Escape");
  await focused(page, main);
  assert.ok(!(await page.evaluate(`!!${query(root + " .codex-panel__archive-confirm")}`)));
  await pressRow(page, main, ".codex-panel-ui__nav-row");
}

export async function checkNavigation(page) {
  const { evaluate, key } = page;
  await evaluate("app.workspace.setActiveLeaf(originalPanel,{focus:true})");
  await evaluate(`${query(composer)}.focus()`);
  const split = ".mod-right-split";
  const width = () => evaluate(`${query(split)}.offsetWidth`);
  const original = await width();
  const resize = (dx) => press(page, query(split + " > .workspace-leaf-resize-handle"), { held: (_, __, move) => move(dx) });
  await resize(50);
  await until(async () => (await width()) < original - 20);
  await audit(page, "Narrow composer", query(".codex-panel__composer"));
  assert.ok(
    await evaluate(`[...${query(".codex-panel__composer")}.querySelectorAll("textarea,button:enabled")].every(el => {
    const box = el.getBoundingClientRect(), panel = ${query(split)}.getBoundingClientRect();
    return box.left >= panel.left && box.right <= panel.right && box.width>0;
  })`),
    "Composer controls fit the resized pane",
  );
  await key("F6");
  await focused(page, ".codex-panel__history-toggle");
  await key("ArrowRight");
  await focused(page, ".codex-panel__new-chat");
  await key("Enter");
  await audit(page, "Chat actions", query(".codex-panel__chat-actions-panel-items"), true);
  await key("Escape");
  await focused(page, ".codex-panel__new-chat");
  await key("ArrowLeft");
  await focused(page, ".codex-panel__history-toggle");
  await key("Enter");
  await checkRows(page, toolbar, "ArrowDown");
  await until(() => evaluate(`!${query(".codex-panel__toolbar-panel")}`));
  await evaluate(`${query(composer)}.focus()`);
  await key("F6");
  await key("F6");
  await focused(page, ".codex-panel__conversation-header button");
  await audit(page, "Conversation header", query(".codex-panel__conversation-header"), true);
  await key("F6");
  await focused(page, composer);
  await key("Tab");
  await focused(page, ".codex-panel__send");
  await key("Tab", { shift: true });
  await focused(page, composer);
  await key("Tab", { shift: true });
  await focused(page, ".codex-panel__thread-stream button");
  await key("Tab");
  await focused(page, composer);
  await command(page, "open-thread");
  await focused(page, 'input[placeholder="Open Codex thread..."]');
  await audit(page, "Thread picker", query(".prompt"));
  await key("Escape");
  await until(() => evaluate(`!${query(".prompt")}`));
  await evaluate('app.workspace.revealLeaf(app.workspace.getLeavesOfType("file-explorer")[0])');
  await pressRow(page, '.nav-file-title[data-path="Tag sample.md"]', ".nav-file-title");
  await noteFocused(page, "Tag sample.md");
  await command(page, "open-threads-view");
  await until(() => evaluate('app.workspace.activeLeaf.view.getViewType()==="codex-threads-view"'));
  await checkRows(page, sidebar, "Home");
  await until(() => evaluate("app.workspace.activeLeaf === originalPanel"));
  await resize((await width()) - original);
  await until(async () => Math.abs((await width()) - original) < 3);
  console.log("Verified pointer, keyboard and editing states across both thread lists.");
}

export async function noteFocused(page, path) {
  const saved = await readFile(join(process.env.PANEL_VAULT, path), "utf8");
  await until(async () => {
    const text = await page.evaluate(`(() => {
      const view = app.workspace.activeLeaf?.view;
      if (view?.file?.path !== ${JSON.stringify(path)} || !view.containerEl.contains(document.activeElement)) return null;
      return view.getViewData();
    })()`);
    return text === saved;
  }, "Opened note has focus and displays its saved text: " + path);
}

export async function checkRewrite(page) {
  const filePath = join(process.env.PANEL_VAULT, "Rewrite sample.md");
  const original = "Keep this prefix. selected words. Keep this suffix.";
  const expected = "Keep this prefix. updated passage. Keep this suffix.";
  await writeFile(filePath, original);
  await until(() => page.evaluate('!!app.vault.getFileByPath("Rewrite sample.md")'), "Obsidian indexes the rewrite fixture");
  await page.evaluate(`(async () => {
    const leaf = app.workspace.getLeaf("tab");
    await leaf.openFile(app.vault.getFileByPath("Rewrite sample.md"), { state: { mode: "source" }, active: true });
    app.workspace.setActiveLeaf(leaf, { focus: true });
    leaf.view.editor.focus();
    leaf.view.editor.setSelection({ line: 0, ch: 18 }, { line: 0, ch: 32 });
  })()`);
  const editor = "app.workspace.activeLeaf.view.editor";
  assert.equal(await page.evaluate(`${editor}.getSelection()`), "selected words");
  const dialog = ".codex-panel-selection-rewrite";
  const instruction = dialog + "__instruction";
  await command(page, "rewrite-selection");
  await focused(page, instruction);
  await page.key("Escape");
  await until(() => page.evaluate(`!${query(dialog)}`), "Rewrite cancellation");
  assert.equal(await page.evaluate(`${editor}.getSelection()`), "selected words");
  assert.equal(await page.evaluate(`${editor}.getValue()`), original);

  await command(page, "rewrite-selection");
  await focused(page, instruction);
  await page.call("Input.insertText", { text: "Replace the selected words with updated passage" });
  await press(page, query(dialog + ' [aria-label="Generate"]:enabled'));
  const apply = dialog + ' [aria-label="Apply"]:enabled';
  await focused(page, apply);
  await audit(page, "Selection rewrite preview", query(dialog));
  const diff = (kind) => page.evaluate(`${query(dialog + " .codex-panel-diff__line--" + kind)}?.textContent`);
  assert.match(await diff("removed"), /selected words/);
  assert.match(await diff("added"), /updated passage/);
  assert.equal(await page.evaluate(`${editor}.getValue()`), original, "Preview leaves the editor unchanged");

  await page.key("Enter");
  await until(() => page.evaluate(`!${query(dialog)}`), "Rewrite applied");
  assert.equal(await page.evaluate(`${editor}.getValue()`), expected);
  await until(async () => (await readFile(filePath, "utf8")) === expected, "Rewritten note saved");
  console.log("Verified rewrite cancellation, preview and the saved edit.");
}

export async function checkReadingSelection(page) {
  const text = "Reading mode passage.";
  await page.evaluate(`(async () => {
    const leaf = app.workspace.getLeaf("tab");
    const file = await app.vault.create("Reading sample.md", "**Reading mode passage.**");
    await leaf.openFile(file, { state: { mode: "preview" }, active: true });
    app.workspace.setActiveLeaf(leaf, { focus: true });
  })()`);
  await until(
    () =>
      page.evaluate(`app.workspace.activeLeaf?.view.file?.path === "Reading sample.md" &&
                           app.workspace.activeLeaf.view.getMode() === "preview"`),
    "Reading mode in the selected note",
  );
  await press(page, query(".workspace-leaf.mod-active .markdown-preview-view strong"), { clickCount: 3 });
  assert.equal(await page.evaluate("document.getSelection().toString().trim()"), text);
  await press(page, query(composer));
  await page.call("Input.insertText", { text: "@selection" });
  const option = `[...document.querySelectorAll(".codex-panel__composer-suggestion")]
    .find(el => el.textContent.includes("Selection · Reading sample"))`;
  await until(() => page.evaluate(`Boolean(${option})`), "Reading selection suggestion");
  await page.key("Enter");
  assert.equal(await page.evaluate(`${query(composer)}.value`), `[[Reading sample]] "${text}"`);

  await page.evaluate(`(async () => {
    const other = app.vault.getFileByPath("Tag variant.md");
    const reading = app.workspace.getLeavesOfType("markdown").find(item => item.view.file?.path === "Reading sample.md");
    await reading.openFile(other, { state: { mode: "preview" }, active: true });
    app.workspace.setActiveLeaf(reading, { focus: true });
  })()`);
  await press(page, query(composer));
  await page.key("a", { control: true });
  await page.call("Input.insertText", { text: "@" });
  const suggestions = '[...document.querySelectorAll(".codex-panel__suggestion-label")].map(el => el.textContent)';
  const labels = await until(async () => {
    const labels = await page.evaluate(suggestions);
    return labels.includes("Active · Tag variant") && labels;
  }, "Active note suggestion after switching files");
  assert.ok(
    labels.every((label) => !label.startsWith("Selection ·")),
    `Stale selection: ${labels.join(", ")}`,
  );
  await page.key("Escape");
  console.log("Verified Reading mode selection and invalidation after switching notes.");
}
