import { Setting, type SettingDefinition, type SettingDefinitionItem } from "obsidian";
import { beforeEach } from "vitest";
import { notices } from "../../mocks/obsidian";
import { expectPresent } from "../../support/expect-present";

export function setupTab() {
  beforeEach(() => {
    notices.length = 0;
  });
}

export function declarativeDefinitionByName(definitions: SettingDefinitionItem[], name: string): SettingDefinition | undefined {
  for (const definition of definitions) {
    if ("type" in definition) {
      const nested = declarativeDefinitionByName(definition.items ?? [], name);
      if (nested) return nested;
    } else if (definition.name === name) {
      return definition;
    }
  }
  return undefined;
}

export function renderDeclarativeDefinition(definition: SettingDefinition | undefined, name: string): HTMLDivElement {
  if (!definition?.render) throw new Error(`Missing declarative ${name} renderer`);
  const container = document.createElement("div");
  definition.render(new Setting(container), {} as never);
  return container;
}

export function exerciseEmptyKeychain(
  page: HTMLElement,
  addSecret: () => void,
  saved: () => unknown,
  observe: (checkpoint: string, value: unknown) => void,
): void {
  const button = (label: string) => expectPresent(page.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`));
  const editorCount = () => page.querySelectorAll('[aria-label="Environment variable name"]').length;
  const feedback = () => page.querySelector('[role="status"]')?.textContent?.trim() ?? "";
  button("Add variable").click();
  button("Add variable").click();
  observe("cannot link without any secrets", {
    unavailable: button("Link to Codex").disabled,
    explanation: !!feedback(),
    editors: editorCount(),
  });
  button("Cancel").click();
  observe("cancel returns to mappings", { editors: editorCount(), saved: saved() });
  addSecret();
  button("Add variable").click();
  const name = expectPresent(page.querySelector<HTMLInputElement>('[aria-label="Environment variable name"]'));
  const secret = expectPresent(page.querySelector<HTMLSelectElement>('[aria-label="Existing Obsidian secret"]'));
  name.value = "NEW";
  name.dispatchEvent(new Event("change"));
  secret.value = "second";
  secret.dispatchEvent(new Event("change"));
  const ready = !button("Link to Codex").disabled && !secret.disabled && !feedback();
  button("Link to Codex").click();
  observe("retry with a new secret", {
    ready,
    saved: saved(),
    editing: editorCount() !== 0,
  });
}

export function exerciseCompetingRows(
  page: HTMLElement,
  saved: () => unknown,
  observe: (checkpoint: string, value: unknown) => void,
): void {
  const row = (name: string) =>
    Array.from(page.querySelectorAll(".setting-item")).find((node) => node.querySelector(".setting-item-name")?.textContent === name);
  const action = (name: string, label: string) => row(name)?.querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`)?.click();
  const nameField = '[aria-label="Environment variable name"]';
  action("TOKEN", "Edit variable");
  const input = expectPresent(page.querySelector<HTMLInputElement>(nameField));
  input.value = "RENAMED";
  input.dispatchEvent(new Event("change"));
  action("OTHER", "Unlink variable");
  action("OTHER", "Edit variable");
  observe(
    "still editing only the original name",
    Array.from(page.querySelectorAll<HTMLInputElement>(nameField), (field) => field.value),
  );
  observe("uncommitted mappings", saved());
  page.querySelector<HTMLButtonElement>('[aria-label="Save changes"]')?.click();
  observe("confirmed across other row actions", saved());
}
