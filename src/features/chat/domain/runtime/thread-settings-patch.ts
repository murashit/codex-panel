import {
  type RuntimeConfigSnapshot,
  type RuntimeServiceTierRequest,
  type RuntimeSettingsPatch,
  runtimeCollaborationModeSettings,
} from "../../../../domain/runtime/settings";
import { type RuntimeControlsResolution, resolveRuntimeControls } from "./resolution";
import type { PendingRuntimeIntentState, RuntimeSettingsSnapshot } from "./state";

type TurnCollaborationModeWarning = "missing-model";

export interface PendingRuntimeSettingsPatch {
  update: RuntimeSettingsPatch;
  intents: Partial<PendingRuntimeIntentState>;
  collaborationModeWarning: TurnCollaborationModeWarning | null;
}

export function serviceTierRequestForThreadStart(
  snapshot: RuntimeSettingsSnapshot,
  config: RuntimeConfigSnapshot,
): RuntimeServiceTierRequest {
  return serviceTierRequest(snapshot, resolveRuntimeControls(snapshot, config), "thread-start");
}

export function permissionProfileRequestForThreadStart(
  snapshot: RuntimeSettingsSnapshot,
  config: RuntimeConfigSnapshot,
): string | undefined {
  if (snapshot.pending.permissionProfile.kind === "set") return snapshot.pending.permissionProfile.value;
  return config.startupPermissions.activePermissionProfile?.id ?? undefined;
}

export function pendingRuntimeSettingsPatch(snapshot: RuntimeSettingsSnapshot, config: RuntimeConfigSnapshot): PendingRuntimeSettingsPatch {
  const update: RuntimeSettingsPatch = {};
  const intents: Partial<PendingRuntimeIntentState> = {};
  const resolution = resolveRuntimeControls(snapshot, config);
  const { model, reasoningEffort, permissionProfile, approvalsReviewer, collaborationMode } = resolution;

  include("model", "model", model.effective);
  include("reasoningEffort", "effort", reasoningEffort.effective);
  include("fastMode", "serviceTier", serviceTierRequest(snapshot, resolution, "thread-update"));
  include("permissionProfile", "permissions", permissionProfile.effective);
  include("approvalsReviewer", "approvalsReviewer", approvalsReviewer.effective);
  if (collaborationMode.dirty) {
    if (!model.effective) return { update, intents, collaborationModeWarning: "missing-model" };
    include(
      "collaborationMode",
      "collaborationMode",
      runtimeCollaborationModeSettings(collaborationMode.effective, model.effective, reasoningEffort.effective),
    );
  }
  return { update, intents, collaborationModeWarning: null };

  function include<K extends keyof RuntimeSettingsPatch>(
    key: keyof PendingRuntimeIntentState,
    field: K,
    value: RuntimeSettingsPatch[K],
  ): void {
    const intent = snapshot.pending[key];
    if (intent.kind === "resetToConfig" && value === null) return;
    if (intent.kind === "unchanged" || value === undefined) return;
    update[field] = value;
    Object.assign(intents, { [key]: intent });
  }
}

function serviceTierRequest(
  snapshot: RuntimeSettingsSnapshot,
  resolution: RuntimeControlsResolution,
  target: "thread-start" | "thread-update",
): RuntimeServiceTierRequest {
  if (snapshot.pending.fastMode.kind === "set") {
    if (snapshot.pending.fastMode.value === "disabled") return null;
    return resolution.fastMode.serviceTierRequestValue || undefined;
  }
  if (target === "thread-start" && resolution.serviceTier.configured) {
    return resolution.serviceTier.configured;
  }
  return undefined;
}
