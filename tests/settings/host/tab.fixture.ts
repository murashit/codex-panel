import { Setting, type SettingDefinition, type SettingDefinitionItem } from "obsidian";
import { beforeEach } from "vitest";
import { notices } from "../../mocks/obsidian";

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
