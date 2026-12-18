import { findModelMetadataByIdOrName, type ReasoningEffort, supportedEffortsForModelMetadata } from "../../../../domain/runtime/catalog";
import { cloneRuntimeSandboxPolicy, type RuntimeApprovalPolicy, type RuntimeSandboxPolicy } from "../../../../domain/runtime/permissions";
import { type ApprovalsReviewer, type RuntimeConfigSnapshot, type ServiceTier, sameServiceTier } from "../../../../domain/runtime/settings";
import {
  collaborationModeIntentValue,
  effectiveCollaborationMode,
  type PendingRuntimeIntent,
  setRuntimeIntentValue,
  unchangedRuntimeIntent,
} from "./intent";
import type { RuntimeSettingsSnapshot } from "./state";

interface ToggleResolution {
  readonly active: boolean;
  readonly confirmedActive: boolean;
  readonly source: RuntimeValueSource;
  readonly confirmedSource: RuntimeValueSource;
}

interface CollaborationModeResolution {
  readonly active: RuntimeSettingsSnapshot["active"]["collaborationMode"];
  readonly pending: RuntimeSettingsSnapshot["pending"]["collaborationMode"];
  readonly confirmed: NonNullable<RuntimeSettingsSnapshot["active"]["collaborationMode"]>;
  readonly effective: NonNullable<RuntimeSettingsSnapshot["active"]["collaborationMode"]>;
  readonly dirty: boolean;
}

interface FastModeResolution extends ToggleResolution {
  readonly available: boolean;
  readonly serviceTierRequestValue: string | null;
}

interface RuntimePermissionsResolution {
  readonly permissionProfile: RuntimeLayeredValue<string>;
  readonly sandboxPolicy: RuntimeLayeredValue<RuntimeSandboxPolicy, RuntimeSandboxPolicy | null>;
  readonly approvalPolicy: RuntimeLayeredValue<RuntimeApprovalPolicy>;
}

export interface RuntimeControlsResolution extends RuntimePermissionsResolution {
  readonly model: RuntimeLayeredValue<string>;
  readonly reasoningEffort: RuntimeLayeredValue<ReasoningEffort, ReasoningEffort | null>;
  readonly autoReview: ToggleResolution;
  readonly serviceTier: RuntimeLayeredValue<ServiceTier>;
  readonly fastMode: FastModeResolution;
  readonly collaborationMode: CollaborationModeResolution;
  readonly approvalsReviewer: RuntimeLayeredValue<ApprovalsReviewer>;
  readonly supportedReasoningEfforts: readonly ReasoningEffort[];
}

export function resolveRuntimeControls(snapshot: RuntimeSettingsSnapshot, config: RuntimeConfigSnapshot): RuntimeControlsResolution {
  const { active, pending } = snapshot;
  const model = resolveRuntimeValue({ configured: config.model, active: active.model, pending: pending.model });
  const reasoningEffort = resolveRuntimeValue({
    configured: config.reasoningEffort,
    active: active.reasoningEffort,
    pending: pending.reasoningEffort,
  });
  const approvalsReviewer = resolveRuntimeValue({
    configured: config.approvalsReviewer,
    active: active.approvalsReviewer,
    pending: pending.approvalsReviewer,
  });
  const modelMetadata = findModelMetadataByIdOrName(snapshot.availableModels, model.effective);
  const fastTierId = modelMetadata?.serviceTiers.find((tier) => tier.name.trim().toLowerCase() === "fast")?.id ?? null;
  const serviceTier = resolveServiceTier(snapshot, config, fastTierId);

  return {
    model,
    reasoningEffort,
    autoReview: resolveAutoReview(approvalsReviewer),
    serviceTier,
    fastMode: resolveFastMode(serviceTier, fastTierId),
    collaborationMode: resolveCollaborationMode(snapshot),
    ...resolveRuntimePermissions(snapshot, config),
    approvalsReviewer,
    supportedReasoningEfforts: supportedEffortsForModelMetadata(modelMetadata),
  };
}

function resolveServiceTier(
  snapshot: RuntimeSettingsSnapshot,
  config: RuntimeConfigSnapshot,
  fastServiceTierId: string | null,
): RuntimeLayeredValue<ServiceTier> {
  const { serviceTier, serviceTierKnown } = snapshot.active;
  const { fastMode } = snapshot.pending;
  const useThreadTier = serviceTierKnown || (fastMode.kind === "unchanged" && serviceTier !== null);
  const tier = resolveRuntimeValue({
    configured: config.serviceTier,
    active: serviceTier,
    activeKnown: useThreadTier,
    pending: unchangedRuntimeIntent(),
  });
  if (fastMode.kind === "unchanged") return tier;
  return { ...tier, effective: fastMode.value === "enabled" ? fastServiceTierId : null, source: "pending" };
}

function resolveToggle<T>(value: RuntimeLayeredValue<T>, isEnabled: (choice: T | null) => boolean): ToggleResolution {
  return {
    active: isEnabled(value.effective),
    confirmedActive: isEnabled(value.confirmed),
    source: value.source,
    confirmedSource: value.confirmedSource,
  };
}

function resolveAutoReview(reviewer: RuntimeLayeredValue<ApprovalsReviewer>): ToggleResolution {
  return resolveToggle(reviewer, (value) => value === "auto_review" || value === "guardian_subagent");
}

function resolveFastMode(serviceTier: RuntimeLayeredValue<ServiceTier>, fastServiceTierId: string | null): FastModeResolution {
  return {
    available: fastServiceTierId !== null,
    ...resolveToggle(serviceTier, (value) => fastServiceTierId !== null && sameServiceTier(value, fastServiceTierId)),
    serviceTierRequestValue: fastServiceTierId,
  };
}

function resolveCollaborationMode(snapshot: RuntimeSettingsSnapshot): CollaborationModeResolution {
  const active = snapshot.active.collaborationMode;
  const pending = snapshot.pending.collaborationMode;
  return {
    active,
    pending,
    confirmed: effectiveCollaborationMode(active),
    effective: collaborationModeIntentValue(pending, active),
    dirty: pending.kind === "set",
  };
}

function resolveRuntimePermissions(snapshot: RuntimeSettingsSnapshot, config: RuntimeConfigSnapshot): RuntimePermissionsResolution {
  return {
    permissionProfile: resolveRuntimeValue({
      configured: config.startupPermissions.activePermissionProfile?.id ?? null,
      active: snapshot.active.activePermissionProfile?.id ?? null,
      pending: snapshot.pending.permissionProfile,
      activeKnown: snapshot.active.permissionProfileKnown,
    }),
    sandboxPolicy: resolveRuntimeSandboxPolicy(snapshot, config),
    approvalPolicy: resolveRuntimeValue({
      configured: config.startupPermissions.approvalPolicy,
      active: snapshot.active.approvalPolicy,
      pending: unchangedRuntimeIntent(),
      activeKnown: snapshot.active.approvalPolicyKnown,
    }),
  };
}

function resolveRuntimeSandboxPolicy(
  snapshot: RuntimeSettingsSnapshot,
  config: RuntimeConfigSnapshot,
): RuntimeLayeredValue<RuntimeSandboxPolicy, RuntimeSandboxPolicy | null> {
  return resolveRuntimeValue({
    configured: cloneRuntimeSandboxPolicy(config.startupPermissions.sandboxPolicy),
    active: cloneRuntimeSandboxPolicy(snapshot.active.sandboxPolicy),
    pending: sandboxPolicyIntentFromPermissionProfile(snapshot.pending.permissionProfile, config),
    activeKnown: snapshot.active.sandboxPolicyKnown,
  });
}

function sandboxPolicyIntentFromPermissionProfile(
  intent: PendingRuntimeIntent<string>,
  config: RuntimeConfigSnapshot,
): PendingRuntimeIntent<RuntimeSandboxPolicy | null> {
  if (intent.kind !== "set") return { kind: intent.kind };
  const { activePermissionProfile, sandboxPolicy } = config.startupPermissions;
  return setRuntimeIntentValue(intent.value === activePermissionProfile?.id ? cloneRuntimeSandboxPolicy(sandboxPolicy) : null);
}

type RuntimeValueSource = "pending" | "active-thread" | "config" | "none";

interface RuntimeLayeredValue<T, Pending = T> {
  readonly configured: T | null;
  readonly active: T | null;
  readonly pending: PendingRuntimeIntent<Pending>;
  readonly confirmed: T | null;
  readonly confirmedSource: RuntimeValueSource;
  readonly effective: T | null;
  readonly source: RuntimeValueSource;
}

function resolveRuntimeValue<T, Pending extends T | null = T>(input: {
  configured: T | null | undefined;
  active: T | null | undefined;
  pending: PendingRuntimeIntent<Pending>;
  activeKnown?: boolean;
}): RuntimeLayeredValue<T, Pending> {
  const configured = input.configured ?? null;
  const active = input.active ?? null;
  const activeKnown = input.activeKnown ?? active !== null;
  const { confirmed, confirmedSource } = confirmedRuntimeValue(configured, active, activeKnown);
  const base = { configured, active, pending: input.pending, confirmed, confirmedSource };
  switch (input.pending.kind) {
    case "set":
      return { ...base, effective: input.pending.value, source: "pending" };
    case "resetToConfig":
      return { ...base, effective: configured, source: "config" };
    case "unchanged":
      return { ...base, effective: confirmed, source: confirmedSource };
  }
}

function confirmedRuntimeValue<T>(
  configured: T | null,
  active: T | null,
  activeKnown: boolean,
): Pick<RuntimeLayeredValue<T>, "confirmed" | "confirmedSource"> {
  if (activeKnown) return { confirmed: active, confirmedSource: "active-thread" };
  if (configured !== null) return { confirmed: configured, confirmedSource: "config" };
  return { confirmed: null, confirmedSource: "none" };
}
