import assert from "node:assert/strict";
import { test } from "./fixtures.mjs";
import { press, inspect, until } from "../desktop-driver.mjs";
import { command, query, noteFocused, audit } from "../desktop-ui.mjs";
import { input, fixtureAnswer, setInputValue } from "../desktop.mjs";
test("supports multiline drafts and preserves the thread in a popout", async ({ conversation: { source, originalThread } }) => {
  const { evaluate } = source;
  await evaluate("window.popout = app.workspace.moveLeafToPopout(app.workspace.getLeavesOfType('codex-panel-view')[0]); void 0");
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
      return { height: composer.clientHeight, scrollHeight: composer.scrollHeight, viewport: popout.win.innerHeight };
    })()`);
  const emptyHeight = (await composerSize()).height;
  await evaluate(`${popoutInput}.style.setProperty("--codex-panel-size-composer-input-max-height", "100vh")`);
  await setDraft("wrapped word ".repeat(400).trimEnd());
  await until(async () => {
    const size = await composerSize();
    return size.height > emptyHeight && size.scrollHeight > size.height && Math.abs(size.height - size.viewport * 0.4) <= 1;
  }, "Long popout draft expands and scrolls");
  await evaluate(`${popoutInput}.style.removeProperty("--codex-panel-size-composer-input-max-height")`);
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
    return size.height === emptyHeight && size.scrollHeight === emptyHeight;
  });
  await evaluate(
    "window.popoutPanel = app.workspace.getLeavesOfType('codex-panel-view').find(leaf => leaf.view.containerEl.ownerDocument === popout.doc); void 0",
  );
  assert.equal(await evaluate("popoutPanel.getViewState().state.threadId"), originalThread);
  await until(() => evaluate(`${transcript}.textContent.includes(${JSON.stringify(fixtureAnswer)})`), "Conversation appears in the popout");
  await command(source, "new-chat");
  await until(() =>
    evaluate(
      `app.workspace.getLeavesOfType('codex-panel-view').length === 1 && !popoutPanel.getViewState().state.threadId && !${transcript}.textContent.includes(${JSON.stringify(fixtureAnswer)})`,
    ),
  );
  await evaluate("window.closingWindow = popout.win; closingWindow.close()");
  await until(() => evaluate("closingWindow.closed"), "Popout closes");
  await command(source, "open-panel");
  await until(() => evaluate(`!!${input}`));
  const mainHeight = await evaluate(`${input}.clientHeight`);
  await setInputValue(evaluate, input, "Main window\nstill accepts\na multiline draft.");
  await until(() => evaluate(`${input}.clientHeight > ${mainHeight}`));
});
