import assert from "node:assert/strict";
import { test } from "./fixtures.mjs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { press, until } from "../desktop-driver.mjs";
import { focused, audit, checkReadingSelection, checkRewrite } from "../desktop-ui.mjs";
import { input, setInputValue } from "../desktop.mjs";

test("scrolls tag suggestions and inserts the chosen tag", async ({ panel: source }) => {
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
});

test("inserts the active editor selection", async ({ panel: source }) => {
  const { evaluate } = source;
  const composer = input;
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
});

test("preserves pasted attachment bytes and order for duplicate and missing names", async ({ panel }) => {
  const { evaluate } = panel;
  const composer = input;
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
});
test("invalidates a reading selection on note switch", async ({ panel }) => {
  await checkReadingSelection(panel);
});
test("previews and applies a selection rewrite", async ({ panel }) => {
  await checkRewrite(panel);
});

test("keeps only complete composer status groups on one line as space changes", async ({ panel }) => {
  const visible = await panel.evaluate(`(() => {
    const status = document.querySelector(".codex-panel__composer-meta-status");
    const fields = [...status.querySelectorAll(".codex-panel__composer-meta-field")];
    const widths = fields.map(field => field.getBoundingClientRect().width);
    const heights = new Set();
    const rows = [];
    try {
      for (const count of [widths.length, widths.length - 1, 1, 0, widths.length]) {
        status.style.width = Math.ceil(widths.slice(0, count).reduce((a,b) => a + b, 0)) + 1 + "px";
        const box = status.getBoundingClientRect();
        heights.add(box.height);
        rows.push(fields.filter(field => {
          const rect = field.getBoundingClientRect();
          if (rect.top >= box.bottom) return false;
          if (rect.bottom > box.bottom || rect.right > box.right) throw Error("Partial composer status field");
          return true;
        }).length);
      }
    } finally {
      status.style.removeProperty("width");
    }
    return { rows, heights: heights.size, total: widths.length };
  })()`);
  assert.ok(visible.total >= 2);
  assert.equal(visible.heights, 1);
  assert.deepEqual(visible.rows, [visible.total, visible.total - 1, 1, 0, visible.total]);
});
