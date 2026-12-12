import { type App, ButtonComponent, DropdownComponent, Notice, Setting, TextComponent } from "obsidian";
import { loadSecretVariables, type SecretVariable, saveSecretVariables } from "../secret-environment";

import { setButtonIcon } from "./controls.obsidian";

function labelWithoutTooltip(element: HTMLElement, label: string): void {
  element.addClass("codex-panel-settings__no-tooltip");
  element.setAttribute("aria-label", label);
}

function iconButton(button: ButtonComponent, icon: string, label: string): ButtonComponent {
  setButtonIcon(button, icon, label);
  return button.setClass("clickable-icon");
}

export function renderSecretEnvironment(
  app: App,
  container: HTMLElement,
  restore?: { scrollTop: number | undefined; editedName: string | undefined },
): void {
  container.empty();
  let list: HTMLElement | undefined;
  const apply = (
    rows: SecretVariable[],
    onError = (message: string) => {
      new Notice(message);
    },
    editedName?: string,
  ) => {
    try {
      saveSecretVariables(app, rows);
    } catch (error) {
      onError(error instanceof Error ? error.message : "Could not save environment variables.");
      return;
    }
    renderSecretEnvironment(app, container, { scrollTop: list?.scrollTop, editedName });
  };

  let rows: SecretVariable[];
  try {
    rows = loadSecretVariables(app);
  } catch {
    new Setting(container).setName("Invalid environment variable mappings").addButton((button) =>
      button.setButtonText("Reset mappings").onClick(() => {
        apply([]);
      }),
    );
    return;
  }

  const content = container.createDiv();
  const actions: ButtonComponent[] = [];
  new Setting(content)
    .setDesc(
      "Use existing Obsidian secrets as values. Codex and child processes that inherit the variables can read their values. Reload Codex Panel to apply changes.",
    )
    .addButton((button) => {
      actions.push(button);
      iconButton(button, "plus", "Add variable").onClick(() => {
        edit(button);
      });
    });

  const addEditor = content.createDiv({ cls: "setting-items codex-panel-settings__secret-editor" });
  if (rows.length === 0) {
    new Setting(content).setDesc("No variables linked.");
  } else {
    addEditor.addClass("codex-panel-settings__secret-editor--with-list");
    list = content.createDiv({ cls: "setting-items codex-panel-settings__dynamic-list codex-panel-settings__secret-list" });
    list.setAttribute("role", "region");
    labelWithoutTooltip(list, "Linked environment variables");
    list.tabIndex = 0;
    const restored: { editButton?: HTMLButtonElement } = {};
    for (const row of [...rows].sort((left, right) => left.name.localeCompare(right.name))) {
      const setting = new Setting(list).setClass("codex-panel-settings__secret-row");
      setting
        .setName(row.name)
        .setDesc(row.secretId)
        .addButton((button) => {
          actions.push(button);
          iconButton(button, "pencil", "Edit variable").onClick(() => {
            edit(button, { row, setting });
          });
          if (restore?.editedName === row.name) restored.editButton = button.buttonEl;
        })
        .addButton((button) => {
          actions.push(button);
          iconButton(button, "unlink", "Unlink variable").onClick(() => {
            apply(rows.filter((entry) => entry !== row));
          });
        });
    }
    if (restore?.scrollTop !== undefined) list.scrollTop = restore.scrollTop;
    restored.editButton?.focus();
  }

  function edit(trigger: ButtonComponent, target?: { row: SecretVariable; setting: Setting }): void {
    const original = target?.row;
    let secretIds: string[];
    try {
      secretIds = app.secretStorage.listSecrets().sort((left, right) => left.localeCompare(right));
    } catch (error) {
      new Notice(error instanceof Error ? error.message : "Could not list Obsidian secrets.");
      return;
    }
    for (const action of actions) action.setDisabled(true);
    const setting = target?.setting ?? new Setting(addEditor).setClass("codex-panel-settings__secret-row");
    const editor = setting.infoEl;
    const previousInfo = Array.from(editor.childNodes);
    const previousControls = Array.from(setting.controlEl.childNodes);
    if (target) {
      setting.settingEl.setCssStyles({ minHeight: `${String(setting.settingEl.getBoundingClientRect().height)}px` });
      editor.empty();
      setting.controlEl.empty();
    }
    const fields = editor.createDiv({ cls: "codex-panel-settings__secret-fields" });
    const name = new TextComponent(fields).setPlaceholder("VARIABLE_NAME").setValue(original?.name ?? "");
    labelWithoutTooltip(name.inputEl, "Environment variable name");
    const secret = new DropdownComponent(fields).addOption("", "-");
    labelWithoutTooltip(secret.selectEl, "Existing Obsidian secret");
    for (const id of secretIds) secret.addOption(id, id);
    secret.setValue(original && secretIds.includes(original.secretId) ? original.secretId : "").setDisabled(!secretIds.length);
    const status = editor.createDiv({ cls: "setting-item-description" });
    status.setAttribute("role", "status");
    if (!secretIds.length) status.setText("Add a secret in Obsidian's keychain first.");
    iconButton(new ButtonComponent(setting.controlEl), "x", "Cancel").onClick(() => {
      if (target) {
        editor.replaceChildren(...previousInfo);
        setting.controlEl.replaceChildren(...previousControls);
        setting.settingEl.setCssStyles({ minHeight: "" });
      } else {
        addEditor.empty();
      }
      for (const action of actions) action.setDisabled(false);
      trigger.buttonEl.focus({ preventScroll: true });
    });
    const confirm = iconButton(new ButtonComponent(setting.controlEl), "check", original ? "Save changes" : "Link to Codex").onClick(() => {
      const mapping = { name: name.getValue().trim(), secretId: secret.getValue() };
      try {
        if (!app.secretStorage.listSecrets().includes(mapping.secretId)) {
          status.setText("This secret is no longer in Obsidian's keychain.");
          return;
        }
      } catch {
        status.setText("Could not verify the secret in Obsidian's keychain.");
        return;
      }
      const updated = original ? rows.map((row) => (row === original ? mapping : row)) : [...rows, mapping];
      apply(
        updated,
        (error) => {
          status.setText(error);
        },
        original ? mapping.name : undefined,
      );
    });
    const updateConfirm = () => {
      confirm.setDisabled(!name.getValue().trim() || !secret.getValue());
    };
    name.onChange(updateConfirm);
    secret.onChange(updateConfirm);
    updateConfirm();
    name.inputEl.focus({ preventScroll: Boolean(original) });
  }
}
