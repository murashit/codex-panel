import type { ReadonlySignal } from "@preact/signals";
import type { SettingsResources } from "../application/resources";
import type { CodexPanelSettings } from "../preferences";

export interface SettingsTabHost {
  readonly settings: ReadonlySignal<CodexPanelSettings>;
  readonly resources: SettingsResources;
  reloadSettings(): Promise<SettingsResources | null>;
  publishSettings(settings: CodexPanelSettings): Promise<SettingsResources | null>;
}
