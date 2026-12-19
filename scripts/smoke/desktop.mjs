import { press, until } from "./desktop-driver.mjs";
import { focused, command, query } from "./desktop-ui.mjs";

export function setInputValue(evaluate, target, value, event = "input") {
  return evaluate(`(() => {
    const field = ${target};
    field.value = ${JSON.stringify(value)};
    field.dispatchEvent(new field.ownerDocument.defaultView.Event(${JSON.stringify(event)}, { bubbles: true }));
  })()`);
}

export async function seedTagNotes(evaluate) {
  await evaluate(`(async () => {
    if (!app.vault.getFileByPath("Tag sample.md")) await app.vault.create("Tag sample.md", "---\\ntags: [panel-front]\\n---\\n#panel-project/codex");
    if (!app.vault.getFileByPath("Tag variant.md")) await app.vault.create("Tag variant.md", "#PANEL-PROJECT/codex " + Array.from({length: 8}, (_, i) => "#scroll-" + i).join(" "));
  })()`);
  await until(() =>
    evaluate(`["Tag sample.md", "Tag variant.md"].every(path =>
    app.metadataCache.getFileCache(app.vault.getFileByPath(path))?.tags?.length)`),
  );
}
export async function connectPanel(source) {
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

export const input = query(".codex-panel__composer-input");
const sendButton = 'button.codex-panel__send[aria-label="Send"]:enabled';
export const starter = "Desktop smoke conversation";
export const fixtureAnswer = "The desktop fixture is ready.";

export async function send(source, message) {
  await press(source, input);
  await source.call("Input.insertText", { text: message });
  await press(source, query(sendButton));
}
export const stream = 'document.querySelector(".codex-panel__thread-stream")';
export async function startConversation(source) {
  const { evaluate } = source;
  await evaluate("window.originalPanel = app.workspace.getLeavesOfType('codex-panel-view')[0]; void 0");
  await send(source, starter);
  const originalThread = await until(() => evaluate("originalPanel.getViewState().state.threadId"), "First conversation ID");
  await until(() => evaluate(`${stream}.textContent.includes(${JSON.stringify(fixtureAnswer)})`), "Completed desktop reply");
  return originalThread;
}

export const settingsPage = "(app.setting.activeTab?.containerEl)";
export async function openSettings(evaluate) {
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
