import type { ComponentChild as UiNode } from "preact";
import {
  findModelMetadataByIdOrName,
  type ModelMetadata,
  type ReasoningEffort,
  supportedEffortsForModelMetadata,
} from "../../domain/runtime/catalog";
import { ObsidianDropdown } from "./controls.obsidian";

export function ModelEffortControl({
  modelValue,
  effortValue,
  models,
  onModelChange,
  onEffortChange,
}: {
  modelValue: string | null;
  effortValue: ReasoningEffort | null;
  models: readonly ModelMetadata[];
  onModelChange: (value: string | null) => void;
  onEffortChange: (value: ReasoningEffort | null) => void;
}): UiNode {
  const selectedModel = findModelMetadataByIdOrName(models, modelValue);
  return (
    <>
      <PreferenceSelect value={selectedModel?.model ?? modelValue} choices={models.map((item) => item.model)} onChange={onModelChange} />
      <PreferenceSelect value={effortValue} choices={supportedEffortsForModelMetadata(selectedModel)} onChange={onEffortChange} />
    </>
  );
}

function PreferenceSelect({
  value,
  choices,
  onChange,
}: {
  value: string | null;
  choices: readonly string[];
  onChange: (value: string | null) => void;
}): UiNode {
  const options = [{ value: "", label: "Codex default" }];
  if (value && !choices.includes(value)) options.push({ value, label: `${value} (saved)` });
  for (const choice of choices) options.push({ value: choice, label: choice });
  return (
    <ObsidianDropdown
      value={value ?? ""}
      options={options}
      onChange={(selected) => {
        onChange(selected || null);
      }}
    />
  );
}
