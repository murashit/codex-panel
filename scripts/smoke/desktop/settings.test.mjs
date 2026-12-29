import assert from "node:assert/strict";
import { test } from "./fixtures.mjs";
import { press, until } from "../desktop-driver.mjs";
import { audit } from "../desktop-ui.mjs";
import { settingsPage, openSettings, setInputValue } from "../desktop.mjs";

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

test("persists secret mappings across a clean restart", async ({ desktop }) => {
  await checkSettings(desktop.source);
  await desktop.restart();
  await checkRestoredSettings(desktop.source);
});
