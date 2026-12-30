import assert from "node:assert/strict";
import { test } from "./fixtures.mjs";
import { press, until } from "../desktop-driver.mjs";
import { audit, command } from "../desktop-ui.mjs";
import { input, stream, fixtureAnswer, settingsPage, openSettings, setInputValue } from "../desktop.mjs";

const smokeSecretValue = "dummy-secret-value-for-panel-desktop-smoke";
const nameField = 'input[aria-label="Environment variable name"]';
const secretField = 'select[aria-label="Existing Obsidian secret"]';
const setting = (selector) => `${settingsPage}.querySelector(${JSON.stringify(selector)})`;
const mappings = setting('[aria-label="Linked environment variables"]');
const button = (label) => `button[aria-label="${label}"]`;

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

async function checkSettingNames(source) {
  const controls = await audit(source, "Settings", settingsPage);
  const toggles = [
    "Show chat toolbar",
    "Desktop notifications",
    "Temporary by default",
    "Scroll conversation from composer line edges",
    "Reference active file on send",
    "Save note by default",
  ];
  for (const { role, settingName } of controls) {
    if (settingName) assert.ok(role.value === "combobox" ? settingName === "Send shortcut" : toggles.includes(settingName), settingName);
  }
  const names = (...roles) => controls.filter((node) => roles.includes(node.role.value)).map((node) => node.settingName ?? node.name.value);
  const toggleNames = names("checkbox", "switch");
  for (const name of toggles) assert.ok(toggleNames.includes(name), name);
  const dropdownNames = names("combobox");
  for (const name of [
    "Automatic thread naming model",
    "Automatic thread naming reasoning effort",
    "Selection rewrite model",
    "Selection rewrite reasoning effort",
    "Send shortcut",
  ])
    assert.ok(dropdownNames.includes(name), name);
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
  await checkSettingNames(source);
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
  const listTop = () => evaluate(`${mappings}.getBoundingClientRect().top`);
  const top = await listTop();
  await checkSettingNames(source);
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

const preference = (name, selector) =>
  `[...${settingsPage}.querySelectorAll(".setting-item-name")].find(el => el.textContent === "${name}").closest(".setting-item").querySelector("${selector}")`;
const toolbar = preference("Show chat toolbar", ".checkbox-container");
const shortcut = preference("Send shortcut", "select");
const model = setting('select[aria-label="Automatic thread naming model"]');
const effort = setting('select[aria-label="Automatic thread naming reasoning effort"]');

async function select(evaluate, field, key, value) {
  const choice = value ?? (await until(() => evaluate(`${field}.options[1]?.value`), key));
  await setInputValue(evaluate, field, choice, "change");
  await until(
    () => evaluate(`app.plugins.plugins["codex-panel"].loadData().then(data => data?.${key} === ${JSON.stringify(choice)})`),
    key,
  );
  return choice;
}

test("persists secret mappings and chat preferences across a clean restart", async ({ desktop }) => {
  const { evaluate } = desktop.source;
  await checkSettings(desktop.source);
  await press(desktop.source, toolbar);
  await select(evaluate, shortcut, "sendShortcut", "mod-enter");
  const chosenModel = await select(evaluate, model, "threadNamingModel");
  const chosenEffort = await select(evaluate, effort, "threadNamingEffort");
  const checkPreferences = async (read) => {
    await until(() => read(`${model}.options.length > 1`));
    assert.deepEqual(await read(`[${model}.value, ${effort}.value, ${shortcut}.value, ${toolbar}.classList.contains("is-enabled")]`), [
      chosenModel,
      chosenEffort,
      "mod-enter",
      false,
    ]);
  };
  await evaluate("app.setting.close()");
  await openSettings(evaluate);
  await checkPreferences(evaluate);
  await desktop.restart();
  const source = desktop.source;
  await command(source, "open-panel");
  await press(source, input);
  assert.equal(await source.evaluate('document.querySelector(".codex-panel__toolbar") === null'), true);
  await source.call("Input.insertText", { text: "Shortcut check" });
  await source.key("Enter");
  assert.equal(await source.evaluate(`${input}.value`), "Shortcut check\n");
  await checkRestoredSettings(source);
  await checkPreferences(source.evaluate);
  await select(source.evaluate, shortcut, "sendShortcut", "enter");
  await source.evaluate("app.setting.close()");
  await press(source, input);
  await source.key("Enter");
  await until(
    () => source.evaluate(`${stream}.textContent.includes(${JSON.stringify(fixtureAnswer)})`),
    "Enter sends the draft after restoring the shortcut",
  );
});
