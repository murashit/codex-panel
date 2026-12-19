import assert from "node:assert/strict";
import { test } from "./fixtures.mjs";
import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { press, hover, until } from "../desktop-driver.mjs";
import { command, query, noteFocused } from "../desktop-ui.mjs";
import { input, settingsPage, openSettings, setInputValue, send, starter, fixtureAnswer, stream } from "../desktop.mjs";

test("saves, archives, restores and continues the same thread", async ({ conversation: { source, originalThread } }) => {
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
});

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
