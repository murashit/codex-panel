import {
  type RuntimeConfigSnapshot,
  type RuntimeServiceTierRequest,
  type RuntimeSettingsPatch,
  runtimeCollaborationModeSettings,
  sameServiceTier,
} from "../../../../domain/runtime/settings";
import { type RuntimeControlsResolution, resolveRuntimeControls } from "./resolution";
import type { ActiveThreadRuntimeState, PendingRuntimeIntentState, RuntimeSettingsSnapshot } from "./state";

type TurnCollaborationModeWarning = "missing-model";

interface PendingRuntimeSettingsPatch {
  matches: (active: ActiveThreadRuntimeState) => boolean;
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

  const checks: ((active: ActiveThreadRuntimeState) => boolean)[] = [];
  const matches = (active: ActiveThreadRuntimeState) => checks.every((check) => check(active));

  include("model", "model", model.effective, (active, value) => active.model === value);
  include("reasoningEffort", "effort", reasoningEffort.effective, (active, value) => active.reasoningEffort === value);
  include("fastMode", "serviceTier", serviceTierRequest(snapshot, resolution, "thread-update"), (active, value) =>
    sameServiceTier(active.serviceTier, value),
  );
  include("permissionProfile", "permissions", permissionProfile.effective, (active, value) => active.activePermissionProfile?.id === value);
  include("approvalsReviewer", "approvalsReviewer", approvalsReviewer.effective, (active, value) => active.approvalsReviewer === value);
  if (collaborationMode.dirty) {
    if (!model.effective) return { update, intents, matches, collaborationModeWarning: "missing-model" };
    include(
      "collaborationMode",
      "collaborationMode",
      runtimeCollaborationModeSettings(collaborationMode.effective, model.effective, reasoningEffort.effective),
      (active, value) =>
        active.collaborationMode === value.mode &&
        active.model === value.settings.model &&
        active.reasoningEffort === value.settings.reasoningEffort,
    );
  }
  return { update, intents, matches, collaborationModeWarning: null };

  function include<K extends keyof RuntimeSettingsPatch, V extends RuntimeSettingsPatch[K]>(
    key: keyof PendingRuntimeIntentState,
    field: K,
    value: V,
    matches: (active: ActiveThreadRuntimeState, sent: V) => boolean,
  ): void {
    const intent = snapshot.pending[key];
    if (intent.kind === "resetToConfig" && value === null) return;
    if (intent.kind === "unchanged" || value === undefined) return;
    update[field] = value;
    checks.push((active) => matches(active, value));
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
