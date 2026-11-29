import type { ModelMetadata, SkillMetadata } from "../../../../domain/runtime/catalog";
import type { MetadataResourceDiagnostics } from "../../../../domain/runtime/diagnostics";
import type { RuntimeConfigSnapshot } from "../../../../domain/runtime/settings";
import type { ToolInventorySnapshot } from "../../../../domain/runtime/tool-inventory";
import type { RateLimitSnapshot } from "../../../../domain/runtime/usage";
import { compareThreadsPinnedFirst, type Thread } from "../../../../domain/threads/model";
import { threadRowCoreProjection } from "../../../threads/list/row-projection";
import { activePanelOperationDecision } from "../../application/panel-operation-policy";
import { runtimeSnapshotForChatSlices } from "../../application/runtime/snapshot";
import { activeThreadState, type ChatSessionSnapshot, panelThreadProvenance } from "../../application/state/model";
import { chatTurnBusy } from "../../application/turns/turn-state";
import type { RuntimeSnapshot } from "../../domain/runtime/state";
import { appServerDiagnosticSections } from "../../ui/runtime/diagnostics";
import { runtimePermissionSections } from "../../ui/runtime/permissions";
import { rateLimitSummary } from "../../ui/runtime/status";
import { toolInventoryDiagnosticSections } from "../../ui/runtime/tool-inventory";
import type { ToolbarThreadRow, ToolbarViewModel } from "../../ui/toolbar/model";

export interface ChatPanelToolbarDependencies {
  connection: {
    connected: () => boolean;
  };
  visibleThreadId: (threads: readonly Thread[], threadId: string | null) => string | null;
  settings: {
    vaultPath: () => string;
    configuredCommand: () => string;
    archiveExportEnabled: () => boolean;
  };
}

export function projectChatPanelToolbar(
  model: ChatPanelToolbarModel,
  dependencies: ChatPanelToolbarDependencies,
  nowMs: number,
  archiveBlockedThreadIds: ReadonlySet<string>,
): ToolbarViewModel {
  const connected = dependencies.connection.connected();
  const vaultPath = dependencies.settings.vaultPath();
  const configuredCommand = dependencies.settings.configuredCommand();
  const archiveExportEnabled = dependencies.settings.archiveExportEnabled();
  const selectedRowId = dependencies.visibleThreadId(model.threads, model.activeThreadId);
  const limit = rateLimitSummary(model, nowMs);
  const permissions = runtimePermissionSections({
    snapshot: model,
    vaultPath,
  });
  const toolbarPanel = model.toolbarPanel;
  const openPanel = toolbarPanel === "status-panel" ? "status" : toolbarPanel;
  return {
    newChatDisabled: model.turnBusy && !model.activeThreadSubagent,
    sideChatStartDisabled: model.sideChatStartDisabled,
    compactDisabled: model.compactDisabled,
    goalMutationDisabled: model.goalMutationDisabled,
    rateLimit: limit,
    openPanel,
    threads: [...model.threads]
      .sort(compareThreadsPinnedFirst)
      .map((thread) =>
        toolbarThreadRow(thread, model, { selected: thread.id === selectedRowId, archiveBlockedThreadIds, archiveExportEnabled }),
      ),
    hasMoreThreads: model.hasMoreThreads,
    threadListLoading: model.threadListLoading,
    threadListFetching: model.threadListFetching,
    loadingMoreThreads: model.isFetchingNextPage,
    threadListError: model.threadListError,
    connectLabel: connected ? "Reconnect" : "Connect",
    permissionsAndApprovals: permissions,
    diagnostics: appServerDiagnosticSections({
      connected,
      configuredCommand,
      initializeResponse: model.initializeResponse,
      diagnostics: model.metadataDiagnostics,
    }),
    toolInventory: toolInventoryDiagnosticSections(model.toolInventory, {
      value: model.availableSkills,
      probe: model.metadataDiagnostics.probes.skills,
    }),
  };
}

export function toolbarThreadRow(
  thread: Thread,
  model: Pick<ChatPanelToolbarModel, "rename" | "archiveConfirmThreadId">,
  options: { selected: boolean; archiveBlockedThreadIds: ReadonlySet<string>; archiveExportEnabled: boolean },
): ToolbarThreadRow {
  return {
    ...threadRowCoreProjection({
      thread,
      selected: options.selected,
      archiveBlockedThreadIds: options.archiveBlockedThreadIds,
      renameState: model.rename.kind !== "idle" && model.rename.threadId === thread.id ? model.rename : undefined,
      archiveConfirmActive: model.archiveConfirmThreadId === thread.id,
      defaultArchiveSaveMarkdown: options.archiveExportEnabled,
    }),
    renameDisabled: model.rename.kind === "saving",
  };
}

export interface ChatPanelToolbarSharedValues {
  readonly activeThreads: {
    readonly threads: readonly Thread[];
    readonly hasMore: boolean;
    readonly isFetching: boolean;
    readonly isFetchingNextPage: boolean;
    readonly error: string | null;
  };
  readonly runtimeConfig: RuntimeConfigSnapshot | null;
  readonly models: readonly ModelMetadata[];
  readonly skills: readonly SkillMetadata[];
  readonly rateLimit: RateLimitSnapshot | null;
  readonly metadataDiagnostics: MetadataResourceDiagnostics;
  readonly toolInventory: ToolInventorySnapshot | null;
}

export interface ChatPanelToolbarModel extends RuntimeSnapshot {
  readonly threads: readonly Thread[];
  readonly hasMoreThreads: boolean;
  readonly threadListLoading: boolean;
  readonly threadListFetching: boolean;
  readonly isFetchingNextPage: boolean;
  readonly threadListError: string | null;
  readonly activeThreadSubagent: boolean;
  readonly sideChatStartDisabled: boolean;
  readonly compactDisabled: boolean;
  readonly goalMutationDisabled: boolean;
  readonly turnBusy: boolean;
  readonly availableSkills: readonly SkillMetadata[];
  readonly initializeResponse: ChatSessionSnapshot["context"]["connection"]["initializeResponse"];
  readonly metadataDiagnostics: MetadataResourceDiagnostics;
  readonly toolInventory: ToolInventorySnapshot | null;
  readonly toolbarPanel: ChatSessionSnapshot["context"]["ui"]["toolbarPanel"];
  readonly archiveConfirmThreadId: ChatSessionSnapshot["context"]["ui"]["archiveConfirmThreadId"];
  readonly rename: ChatSessionSnapshot["context"]["ui"]["rename"];
}

export function selectChatPanelToolbar(state: ChatSessionSnapshot, shared: ChatPanelToolbarSharedValues): ChatPanelToolbarModel {
  const activeThread = activeThreadState(state);
  const threads = shared.activeThreads;
  return {
    ...runtimeSnapshotForChatSlices({
      runtimeConfig: shared.runtimeConfig,
      activeThread: { id: activeThread?.id ?? null, tokenUsage: activeThread?.tokenUsage ?? null },
      runtime: state.context.runtime,
      rateLimit: shared.rateLimit,
      hasThreadTurns: false,
      availableModels: shared.models,
    }),
    threads: threads.threads,
    hasMoreThreads: threads.hasMore,
    threadListLoading: threads.isFetching && threads.threads.length === 0,
    threadListFetching: threads.isFetching,
    isFetchingNextPage: threads.isFetchingNextPage,
    threadListError: threads.error,
    activeThreadSubagent: panelThreadProvenance(state)?.kind === "subagent",
    sideChatStartDisabled: !activeThread || activePanelOperationDecision(state, "start-side-chat").kind !== "allowed",
    compactDisabled: !activeThread || activePanelOperationDecision(state, "compact").kind !== "allowed",
    goalMutationDisabled: activePanelOperationDecision(state, "goal-mutation").kind === "blocked",
    turnBusy: chatTurnBusy(state.context.activeTurn),
    availableSkills: shared.skills,
    initializeResponse: state.context.connection.initializeResponse,
    metadataDiagnostics: shared.metadataDiagnostics,
    toolInventory: shared.toolInventory,
    toolbarPanel: state.context.ui.toolbarPanel,
    archiveConfirmThreadId: state.context.ui.archiveConfirmThreadId,
    rename: state.context.ui.rename,
  };
}
