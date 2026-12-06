import { createActor, fromTransition, waitFor } from "xstate";
import type { ReasoningEffort } from "../../../../domain/runtime/catalog";
import {
  type ReasoningEffortNormalization,
  reasoningEffortNormalizationForModel,
  unsupportedReasoningEffort,
  unsupportedReasoningEffortMessage,
} from "../../../../domain/runtime/catalog";
import type { RuntimeSettingsPatch } from "../../../../domain/runtime/settings";
import { type RuntimeConfigSnapshot, runtimeConfigOrDefault, sameServiceTier } from "../../../../domain/runtime/settings";
import { createKeyedOperationCoordinator, type KeyedOperationCoordinator } from "../../../../shared/async/keyed-operation-coordinator";
import {
  type CollaborationModeSelection,
  nextCollaborationMode,
  type RequestedFastMode,
  resetRuntimeIntentToConfig,
  setCollaborationModeIntent,
  setRuntimeIntentValue,
  unchangedRuntimeIntent,
} from "../../domain/runtime/intent";
import { modelOverrideMessage, reasoningEffortOverrideMessage } from "../../domain/runtime/labels";
import { resolveRuntimeControls } from "../../domain/runtime/resolution";
import type { ActiveThreadRuntimeState, PendingRuntimeIntentState, RuntimeSettingsSnapshot } from "../../domain/runtime/state";
import {
  pendingRuntimeSettingsPatch as buildPendingRuntimeSettingsPatch,
  type PendingRuntimeSettingsPatch,
} from "../../domain/runtime/thread-settings-patch";
import { activePanelOperationDecision } from "../panel-operation-policy";
import type { ChatSessionActor } from "../state/actor";
import { activeThreadId, type ChatSessionSnapshot, capturePanelTargetLease, panelTargetLeaseIsCurrent } from "../state/model";

export type RuntimeSettingsUpdateResult =
  | { kind: "accepted" }
  | { kind: "not-started" }
  | { kind: "rejected"; message: string }
  | { kind: "unknown" };

export interface RuntimeSettingsPort {
  updateThreadSettings(threadId: string, update: RuntimeSettingsPatch): Promise<RuntimeSettingsUpdateResult>;
}

interface RuntimeSettingsCommitResult {
  ok: boolean;
  collaborationModeApplied: boolean;
}

type AutoReviewState = "enabled" | "disabled";
type FastModeState = "enabled" | "disabled";

export interface RuntimeSettingsCommandsHost {
  sessionActor: ChatSessionActor;
  runtimeSettingsPort: RuntimeSettingsPort;
  runtimeSnapshotForState: (state: ChatSessionSnapshot) => RuntimeSettingsSnapshot;
  collaborationModeLabel: () => string;
  addSystemMessage: (text: string) => void;
}

interface RuntimeSettingsCommandsContext extends RuntimeSettingsCommandsHost {
  threadCommits: KeyedOperationCoordinator<string>;
}

export interface ChatRuntimeSettingsCommands {
  applyPendingThreadSettings: () => Promise<boolean>;
  requestModel: (model: string) => Promise<boolean>;
  resetModelToConfig: () => Promise<boolean>;
  requestModelFromUi: (model: string) => Promise<void>;
  requestReasoningEffort: (effort: ReasoningEffort) => Promise<boolean>;
  resetReasoningEffortToConfig: () => Promise<boolean>;
  requestReasoningEffortFromUi: (effort: ReasoningEffort) => Promise<void>;
  requestPermissionProfile: (permissionProfile: string) => Promise<boolean>;
  resetPermissionProfileToConfig: () => Promise<boolean>;
  toggleFastMode: () => Promise<void>;
  toggleCollaborationMode: () => Promise<void>;
  setCollaborationMode: (collaborationMode: CollaborationModeSelection) => Promise<boolean>;
  requestDefaultCollaborationModeForNextTurn: () => void;
  toggleAutoReview: () => Promise<void>;
}

export function createChatRuntimeSettingsCommands(
  host: RuntimeSettingsCommandsHost,
  threadCommits: KeyedOperationCoordinator<string> = createKeyedOperationCoordinator(),
): ChatRuntimeSettingsCommands {
  const context: RuntimeSettingsCommandsContext = { ...host, threadCommits };
  return {
    applyPendingThreadSettings: () => applyPendingThreadSettings(context),
    requestModel: (model) => requestModel(context, model),
    resetModelToConfig: () => resetModelToConfig(context),
    requestModelFromUi: (model) => requestModelFromUi(context, model),
    requestReasoningEffort: (effort) => requestReasoningEffort(context, effort),
    resetReasoningEffortToConfig: () => resetReasoningEffortToConfig(context),
    requestReasoningEffortFromUi: (effort) => requestReasoningEffortFromUi(context, effort),
    requestPermissionProfile: (permissionProfile) => requestPermissionProfile(context, permissionProfile),
    resetPermissionProfileToConfig: () => resetPermissionProfileToConfig(context),
    toggleFastMode: () => toggleFastMode(context),
    toggleCollaborationMode: () => toggleCollaborationMode(context),
    setCollaborationMode: (collaborationMode) => setCollaborationMode(context, collaborationMode),
    requestDefaultCollaborationModeForNextTurn: () => {
      requestDefaultCollaborationModeForNextTurn(context);
    },
    toggleAutoReview: () => toggleAutoReview(context),
  };
}

async function applyPendingThreadSettings(
  host: RuntimeSettingsCommandsContext,
  fields?: readonly (keyof PendingRuntimeIntentState)[],
): Promise<boolean> {
  return (await commitPendingThreadSettings(host, fields)).ok;
}

async function commitPendingThreadSettings(
  host: RuntimeSettingsCommandsContext,
  fields?: readonly (keyof PendingRuntimeIntentState)[],
): Promise<RuntimeSettingsCommitResult> {
  const target = capturePanelTargetLease(state(host));
  const threadId = activeThreadId(state(host));
  if (!threadId) return { ok: true, collaborationModeApplied: true };
  if (threadSettingsBlocked(host)) return { ok: false, collaborationModeApplied: false };
  const requested = state(host).context.runtime.pending;
  return host.threadCommits.run(threadId, async () => {
    let collaborationModeApplied = false;
    while (panelTargetLeaseIsCurrent(state(host), target)) {
      // UI commands report only their own intent. Turn submission reconciles all
      // outstanding intent through this same path, including changes during a send.
      const pending = state(host).context.runtime.pending;
      if (fields?.some((key) => pending[key] !== requested[key] && pending[key].kind !== "unchanged"))
        return { ok: false, collaborationModeApplied: false };
      const { update, intents, collaborationModeWarning } = pendingRuntimeSettingsPatch(host);
      if (collaborationModeWarning) reportCollaborationModeWarning(host);
      collaborationModeApplied ||= !collaborationModeWarning && "collaborationMode" in update;
      if (Object.keys(update).length === 0) return { ok: true, collaborationModeApplied };
      const attempt = createActor(settingsConfirmation).start();
      const previous = state(host).context.runtime.active;
      const subscription = host.sessionActor.subscribe((current) => {
        if (
          !panelTargetLeaseIsCurrent(current, target) ||
          activeThreadId(current) !== threadId ||
          current.context.connection.phase.kind === "disconnected" ||
          current.context.connection.phase.kind === "failed"
        )
          attempt.send({ type: "retired" });
        else if (current.context.runtime.active !== previous && runtimeSettingsMatch(current.context.runtime.active, update))
          attempt.send({ type: "matched" });
      });
      let listening = true;
      let response: RuntimeSettingsUpdateResult;
      try {
        const acknowledge = (result: RuntimeSettingsUpdateResult) => {
          if (listening) attempt.send({ type: "ack", result, matches: runtimeSettingsMatch(state(host).context.runtime.active, update) });
        };
        void host.runtimeSettingsPort.updateThreadSettings(threadId, update).then(acknowledge, () => {
          acknowledge({ kind: "unknown" });
        });
        await waitFor(attempt, ({ context }) => typeof context !== "string", { timeout: 10000 });
        // Retirement can supersede the result before the command resumes.
        const latest = attempt.getSnapshot().context;
        response = typeof latest === "string" ? { kind: "unknown" } : latest;
      } catch {
        response = { kind: "unknown" };
      } finally {
        listening = false;
        subscription.unsubscribe();
        attempt.stop();
      }
      if (!panelTargetLeaseIsCurrent(state(host), target)) break;
      // Notifications can supersede a match before the awaiting command resumes.
      const outcome =
        response.kind === "accepted" && !runtimeSettingsMatch(state(host).context.runtime.active, update)
          ? { kind: "unknown" as const }
          : response;
      if (
        outcome.kind === "unknown" &&
        // eslint-disable-next-line @typescript-eslint/no-unsafe-type-assertion -- intents is an owned patch constructed from PendingRuntimeIntentState fields, without arbitrary external keys.
        (Object.keys(intents) as (keyof PendingRuntimeIntentState)[]).some(
          (key) => state(host).context.runtime.pending[key] === intents[key],
        )
      )
        reportUnconfirmedSettings(host);
      if (outcome.kind === "rejected") {
        host.addSystemMessage(`Codex did not accept the settings change: ${outcome.message}`);
        host.sessionActor.send({ type: "runtime.pending-intent-confirmed", intents });
      }
      if (outcome.kind !== "accepted") break;

      const current = state(host).context.runtime.pending;
      const requestedApplied = !fields || fields.every((key) => current[key] === requested[key] || current[key].kind === "unchanged");
      host.sessionActor.send({ type: "runtime.pending-intent-confirmed", intents });
      if (fields) return { ok: requestedApplied, collaborationModeApplied: requestedApplied && collaborationModeApplied };
    }
    return { ok: false, collaborationModeApplied: false };
  });
}

type ConfirmationState = "awaitingAck" | "matchedBeforeAck" | "awaitingMatch" | RuntimeSettingsUpdateResult;
type ConfirmationEvent = { type: "matched" | "retired" } | { type: "ack"; result: RuntimeSettingsUpdateResult; matches: boolean };

const settingsConfirmation = fromTransition((state: ConfirmationState, event: ConfirmationEvent): ConfirmationState => {
  if (event.type === "retired") return { kind: "not-started" };
  if (typeof state !== "string") return state;
  if (event.type === "ack") {
    if (event.result.kind !== "accepted" || event.matches) return event.result;
    return state === "matchedBeforeAck" ? { kind: "unknown" } : "awaitingMatch";
  }
  return state === "awaitingMatch" ? { kind: "accepted" } : "matchedBeforeAck";
}, "awaitingAck");

function reportUnconfirmedSettings(host: RuntimeSettingsCommandsHost): void {
  host.addSystemMessage(
    "Could not confirm the settings change. Your requested settings are still selected. They will be retried before your next message. Your draft has been kept.",
  );
}

function runtimeSettingsMatch(active: ActiveThreadRuntimeState, update: RuntimeSettingsPatch): boolean {
  return (
    (!("model" in update) || active.model === update.model) &&
    (!("effort" in update) || active.reasoningEffort === update.effort) &&
    (!("serviceTier" in update) || sameServiceTier(active.serviceTier, update.serviceTier)) &&
    (!("approvalsReviewer" in update) || active.approvalsReviewer === update.approvalsReviewer) &&
    (!("permissions" in update) || active.activePermissionProfile?.id === update.permissions) &&
    (!update.collaborationMode ||
      (active.collaborationMode === update.collaborationMode.mode &&
        active.model === update.collaborationMode.settings.model &&
        active.reasoningEffort === update.collaborationMode.settings.reasoningEffort))
  );
}

async function requestModel(host: RuntimeSettingsCommandsContext, model: string): Promise<boolean> {
  if (threadSettingsBlocked(host)) return false;
  const normalization = normalizedReasoningEffortForModelChange(host, model);
  requestPendingRuntime(host, {
    model: setRuntimeIntentValue(model),
    ...(normalization.kind === "set" ? { reasoningEffort: setRuntimeIntentValue(normalization.effort) } : {}),
  });
  return applyPendingThreadSettings(host, modelUpdateFields(host));
}

async function resetModelToConfig(host: RuntimeSettingsCommandsContext): Promise<boolean> {
  if (threadSettingsBlocked(host)) return false;
  const { config } = runtimeProjection(host);
  if (configuredResetUnavailable(host, config.model, "model")) return false;
  const normalization = normalizedReasoningEffortForModelChange(host, config.model);
  requestPendingRuntime(host, {
    model: config.model === null ? unchangedRuntimeIntent() : resetRuntimeIntentToConfig(),
    ...(normalization.kind === "set" ? { reasoningEffort: setRuntimeIntentValue(normalization.effort) } : {}),
  });
  return applyPendingThreadSettings(host, modelUpdateFields(host));
}

function modelUpdateFields(host: RuntimeSettingsCommandsHost): readonly (keyof PendingRuntimeIntentState)[] {
  return state(host).context.runtime.pending.reasoningEffort.kind === "unchanged" ? ["model"] : ["model", "reasoningEffort"];
}

function normalizedReasoningEffortForModelChange(host: RuntimeSettingsCommandsHost, model: string | null): ReasoningEffortNormalization {
  const { snapshot, config } = runtimeProjection(host);
  const effort = resolveRuntimeControls(snapshot, config).reasoningEffort.effective;
  return reasoningEffortNormalizationForModel(snapshot.availableModels, model, effort);
}

async function requestModelFromUi(host: RuntimeSettingsCommandsContext, model: string): Promise<void> {
  await runRuntimeUiCommand(host, () => requestModel(host, model), modelOverrideMessage(model));
}

async function requestReasoningEffort(host: RuntimeSettingsCommandsContext, effort: ReasoningEffort): Promise<boolean> {
  if (threadSettingsBlocked(host)) return false;
  const { snapshot, config } = runtimeProjection(host);
  const selectedModel = resolveRuntimeControls(snapshot, config).model.effective;
  const unsupportedEffort = unsupportedReasoningEffort(snapshot.availableModels, selectedModel, effort);
  if (unsupportedEffort) {
    host.addSystemMessage(unsupportedReasoningEffortMessage(unsupportedEffort));
    return false;
  }
  requestPendingRuntime(host, { reasoningEffort: setRuntimeIntentValue(effort) });
  return applyPendingThreadSettings(host, ["reasoningEffort"]);
}

async function resetReasoningEffortToConfig(host: RuntimeSettingsCommandsContext): Promise<boolean> {
  if (threadSettingsBlocked(host)) return false;
  const configured = runtimeProjection(host).config.reasoningEffort;
  if (configuredResetUnavailable(host, configured, "reasoning effort")) return false;
  requestPendingRuntime(host, { reasoningEffort: configured === null ? unchangedRuntimeIntent() : resetRuntimeIntentToConfig() });
  return applyPendingThreadSettings(host, ["reasoningEffort"]);
}

async function requestReasoningEffortFromUi(host: RuntimeSettingsCommandsContext, effort: ReasoningEffort): Promise<void> {
  await runRuntimeUiCommand(host, () => requestReasoningEffort(host, effort), reasoningEffortOverrideMessage(effort));
}

async function requestPermissionProfile(host: RuntimeSettingsCommandsContext, permissionProfile: string): Promise<boolean> {
  if (threadSettingsBlocked(host)) return false;
  requestPendingRuntime(host, { permissionProfile: setRuntimeIntentValue(permissionProfile) });
  return applyPendingThreadSettings(host, ["permissionProfile"]);
}

async function resetPermissionProfileToConfig(host: RuntimeSettingsCommandsContext): Promise<boolean> {
  if (threadSettingsBlocked(host)) return false;
  const configured = runtimeProjection(host).config.startupPermissions.activePermissionProfile?.id ?? null;
  if (configuredResetUnavailable(host, configured, "permission profile")) return false;
  requestPendingRuntime(host, { permissionProfile: configured === null ? unchangedRuntimeIntent() : resetRuntimeIntentToConfig() });
  return applyPendingThreadSettings(host, ["permissionProfile"]);
}

function configuredResetUnavailable(host: RuntimeSettingsCommandsHost, value: string | null, label: string): boolean {
  if (state(host).matches({ display: "empty" }) || value !== null) return false;
  host.addSystemMessage(`Cannot reset ${label}: no configured value is available. Choose an explicit value or start a new thread.`);
  return true;
}

function threadSettingsBlocked(host: RuntimeSettingsCommandsHost): boolean {
  const decision = activePanelOperationDecision(state(host), "thread-settings");
  if (decision.kind !== "blocked") return false;
  host.addSystemMessage(decision.message);
  return true;
}

async function toggleFastMode(host: RuntimeSettingsCommandsContext): Promise<void> {
  const { snapshot, config } = runtimeProjection(host);
  await setFastMode(host, resolveRuntimeControls(snapshot, config).fastMode.active ? "disabled" : "enabled");
}

async function setFastMode(host: RuntimeSettingsCommandsContext, mode: FastModeState): Promise<void> {
  if (threadSettingsBlocked(host)) return;
  if (mode === "enabled") {
    const { snapshot, config } = runtimeProjection(host);
    if (!resolveRuntimeControls(snapshot, config).fastMode.available) {
      host.addSystemMessage("Fast mode is unavailable for the selected model.");
      return;
    }
  }
  const fastMode: RequestedFastMode = mode;
  await runRuntimeUiCommand(
    host,
    async () => {
      requestPendingRuntime(host, { fastMode: setRuntimeIntentValue(fastMode) });
      return applyPendingThreadSettings(host, ["fastMode"]);
    },
    mode === "enabled" ? "Fast mode on for subsequent turns." : "Fast mode off for subsequent turns.",
  );
}

async function toggleCollaborationMode(host: RuntimeSettingsCommandsContext): Promise<void> {
  const { snapshot, config } = runtimeProjection(host);
  const next = nextCollaborationMode(resolveRuntimeControls(snapshot, config).collaborationMode.effective);
  await setCollaborationMode(host, next);
}

async function setCollaborationMode(host: RuntimeSettingsCommandsContext, collaborationMode: CollaborationModeSelection): Promise<boolean> {
  if (threadSettingsBlocked(host)) return false;
  const target = capturePanelTargetLease(state(host));
  requestPendingRuntime(host, { collaborationMode: setCollaborationModeIntent(collaborationMode) });
  const result = await commitPendingThreadSettings(host, ["collaborationMode"]);
  if (!panelTargetLeaseIsCurrent(state(host), target)) return false;
  if (result.ok) closeRuntimePanel(host);
  if (result.ok && result.collaborationModeApplied) {
    host.addSystemMessage(collaborationMode === "plan" ? "Plan mode on for subsequent turns." : "Plan mode off for subsequent turns.");
  }
  return result.ok;
}

function requestDefaultCollaborationModeForNextTurn(host: RuntimeSettingsCommandsHost): void {
  if (threadSettingsBlocked(host)) return;
  requestPendingRuntime(host, { collaborationMode: setCollaborationModeIntent("default") });
}

async function toggleAutoReview(host: RuntimeSettingsCommandsContext): Promise<void> {
  const { snapshot, config } = runtimeProjection(host);
  const nextState = resolveRuntimeControls(snapshot, config).autoReview.active ? "disabled" : "enabled";
  await setAutoReview(host, nextState);
}

async function setAutoReview(host: RuntimeSettingsCommandsContext, mode: AutoReviewState): Promise<void> {
  if (threadSettingsBlocked(host)) return;
  const { config } = runtimeProjection(host);
  const reviewer = mode === "enabled" ? "auto_review" : "user";
  if (config.allowedApprovalsReviewers && !config.allowedApprovalsReviewers.includes(reviewer)) {
    host.addSystemMessage(`Current requirements do not allow turning auto-review ${mode === "enabled" ? "on" : "off"}.`);
    return;
  }
  await runRuntimeUiCommand(
    host,
    async () => {
      requestPendingRuntime(host, {
        approvalsReviewer: setRuntimeIntentValue(mode === "enabled" ? "auto_review" : "user"),
      });
      return applyPendingThreadSettings(host, ["approvalsReviewer"]);
    },
    mode === "enabled" ? "Auto-review on for subsequent turns." : "Auto-review off for subsequent turns.",
  );
}

async function runRuntimeUiCommand(
  host: RuntimeSettingsCommandsHost,
  command: () => Promise<boolean>,
  successMessage: string,
): Promise<void> {
  const target = capturePanelTargetLease(state(host));
  if (!(await command()) || !panelTargetLeaseIsCurrent(state(host), target)) return;
  closeRuntimePanel(host);
  host.addSystemMessage(successMessage);
}

function closeRuntimePanel(host: RuntimeSettingsCommandsHost): void {
  host.sessionActor.send({ type: "ui.panel-set", panel: null });
}

function requestPendingRuntime(host: RuntimeSettingsCommandsHost, patch: Partial<PendingRuntimeIntentState>): void {
  host.sessionActor.send({ type: "runtime.pending-intent-patched", patch });
}

function pendingRuntimeSettingsPatch(host: RuntimeSettingsCommandsHost): PendingRuntimeSettingsPatch {
  const { snapshot, config } = runtimeProjection(host);
  return buildPendingRuntimeSettingsPatch(snapshot, config);
}

function reportCollaborationModeWarning(host: RuntimeSettingsCommandsHost): void {
  host.addSystemMessage(
    `${host.collaborationModeLabel()} mode is selected, but No effective model is available. Sending without a mode override.`,
  );
}

function runtimeProjection(host: RuntimeSettingsCommandsHost): {
  snapshot: RuntimeSettingsSnapshot;
  config: RuntimeConfigSnapshot;
} {
  const current = state(host);
  const snapshot = host.runtimeSnapshotForState(current);
  return {
    snapshot,
    config: runtimeConfigOrDefault(snapshot.runtimeConfig),
  };
}

function state(host: RuntimeSettingsCommandsHost): ChatSessionSnapshot {
  return host.sessionActor.getSnapshot();
}
