import assert from "node:assert/strict";
import { press, until, inspect } from "./desktop-driver.mjs";

const query = (selector) => `document.querySelector(${JSON.stringify(selector)})`;
const composer = ".codex-panel__composer-input";
const sidebar = ".codex-panel-threads";
const toolbar = ".codex-panel__toolbar";
const title = ".codex-panel-threads__row-main[aria-current]";

export async function focused(page, selector) {
  await until(() => page.evaluate(`document.activeElement.matches(${JSON.stringify(selector)})`), "Focus " + selector);
  assert.ok(
    await page.evaluate(`(() => {
    const el = document.activeElement, {x,y,width,height} = el.getBoundingClientRect();
    return width > 0 && height > 0 && el.contains(document.elementFromPoint(x+width/2,y+height/2));
  })()`),
    "Focus is obscured: " + selector,
  );
}

const invoked = new Set();
const views = new Set();

export async function command(page, name) {
  const id = "codex-panel:" + name;
  assert.ok(await page.evaluate(`app.commands.executeCommandById(${JSON.stringify(id)})`), id);
  invoked.add(id);
}

export async function reportCoverage(page) {
  const { commands, registered } = await page.evaluate(`({
    commands: Object.keys(app.commands.commands).filter(id=>id.startsWith("codex-panel:")),
    registered: Object.keys(app.viewRegistry.viewByType).filter(id=>id.startsWith("codex-"))
  })`);
  assert.ok(commands.length && registered.length, "Missing plugin registration inventory");
  console.log(
    "UI coverage gaps",
    JSON.stringify({
      commands: commands.filter((id) => !invoked.has(id)),
      views: registered.filter((id) => !views.has(id)),
    }),
  );
}

function inventory(root, surface) {
  const selector = "button,input,textarea,select,summary,a[href],[role=button],[role=option],[tabindex]";
  const doc = root.ownerDocument;
  const gaps = (globalThis.panelInputGaps ??= new Set());
  const actionOf = (el) =>
    el.ariaLabel ||
    el.dataset.icon ||
    el.closest(".setting-item")?.querySelector(".setting-item-name")?.textContent ||
    el.placeholder ||
    (el.localName === "button" && el.textContent.trim()) ||
    el.className ||
    el.localName;
  const reached = (event) => {
    const el = event.target.closest(selector);
    if (el) gaps.delete(surface + " / " + actionOf(el));
  };
  for (const event of ["pointerdown", "focusin"]) root.addEventListener(event, reached, true);
  const sampled = [];
  for (const el of root.querySelectorAll(selector)) {
    if (!el.getClientRects().length || el.matches(":disabled")) continue;
    const { x, y, width, height } = el.getBoundingClientRect();
    const hit = el.contains(doc.elementFromPoint(x + width / 2, y + height / 2));
    const action = actionOf(el);
    sampled.push({ kind: el.role || el.localName, action, tab: el.tabIndex, hit });
    if (el !== doc.activeElement && (el.tabIndex >= 0 || el.matches("button,[role=button]"))) gaps.add(surface + " / " + action);
  }
  return { view: root.closest(".workspace-leaf-content")?.dataset.type, controls: sampled };
}

export async function audit(source, surface, expression, noTabStops = false) {
  await inspect(source, expression, async ({ call }, _element, selector) => {
    const { view, controls } = await source.evaluate(`(${inventory.toString()})(${expression},${JSON.stringify(surface)})`);
    const {
      root: { nodeId },
    } = await call("DOM.getDocument");
    const ref = await call("DOM.querySelector", { nodeId, selector });
    const { nodes } = await call("Accessibility.queryAXTree", ref);
    const roles = new Set(["button", "textbox", "combobox", "checkbox", "radio", "link", "option"]);
    const interactive = nodes.filter((n) => !n.ignored && roles.has(n.role.value));
    const unnamed = [];
    for (const node of interactive.filter((n) => !n.name?.value?.trim())) {
      const { object } = await call("DOM.resolveNode", { backendNodeId: node.backendDOMNodeId });
      const { result } = await call("Runtime.callFunctionOn", {
        objectId: object.objectId,
        functionDeclaration: `function(){return this.closest(".setting-item")?.querySelector(".setting-item-name")?.textContent}`,
        returnByValue: true,
      });
      unnamed.push([node.role.value, result.value]);
    }
    if (view) views.add(view);
    console.log("UI inventory", surface, JSON.stringify({ unnamed, controls }));
    assert.ok(controls.length, "No controls found in " + surface);
    const missing =
      surface === "Settings" ? unnamed.filter(([role, label]) => !label || !["checkbox", "combobox"].includes(role)) : unnamed;
    assert.deepEqual(missing, [], surface + " has unnamed actions");
    if (noTabStops) {
      assert.deepEqual(
        controls.filter((c) => c.tab >= 0),
        [],
        surface + " adds Tab stops",
      );
      assert.ok(interactive.length, surface + " missing from accessibility tree");
    }
  });
}

async function pressRow(source, selector, row) {
  await press(source, query(selector), async ({ evaluate }, element) => {
    const state = await evaluate(`(() => {
      const row = ${element}.closest(${JSON.stringify(row)});
      const rings = [row, ${element}].map(el => {
        const {boxShadow,outlineStyle} = getComputedStyle(el);
        return [boxShadow,outlineStyle];
      });
      return {hover: row.matches(":hover"), focus: row.matches(":focus-within"), rings};
    })()`);
    assert.deepEqual(
      state,
      {
        hover: true,
        focus: false,
        rings: [
          ["none", "none"],
          ["none", "none"],
        ],
      },
      selector + " while held",
    );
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
  const resize = (dx) => press(page, query(split + " > .workspace-leaf-resize-handle"), (_, __, move) => move(dx));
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
  await key("Tab", true);
  await focused(page, composer);
  await key("Tab", true);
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
  await command(page, "open-threads-view");
  await until(() => evaluate('app.workspace.activeLeaf.view.getViewType()==="codex-threads-view"'));
  await checkRows(page, sidebar, "Home");
  await until(() => evaluate("app.workspace.activeLeaf === originalPanel"));
  await resize((await width()) - original);
  await until(async () => Math.abs((await width()) - original) < 3);
  console.log("Verified pointer, keyboard and editing states across both thread lists.");
}

export async function checkRewrite(page) {
  await command(page, "rewrite-selection");
  await focused(page, ".codex-panel-selection-rewrite__instruction");
  await audit(page, "Selection rewrite", query(".codex-panel-selection-rewrite"));
  await page.key("Escape");
  await until(() => page.evaluate(`!${query(".codex-panel-selection-rewrite")}`));
  assert.equal(await page.evaluate("app.workspace.activeLeaf.view.editor.getSelection()"), "panel");
}
