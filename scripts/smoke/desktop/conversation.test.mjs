import assert from "node:assert/strict";
import { test } from "./fixtures.mjs";
import { press, until } from "../desktop-driver.mjs";
import { command, query, audit } from "../desktop-ui.mjs";
import { send, stream, input } from "../desktop.mjs";
test("interrupts, opens another panel and scrolls the original transcript", async ({ conversation: { source, originalThread } }) => {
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
});
