import type { App, Component, EventRef } from "obsidian";
import type { AppServerContextConnection } from "../../../app-server/connection/context-connection";
import type { AppServerExecutionContext } from "../../../app-server/connection/execution-context";
import type { SendShortcut } from "../../../domain/input/send-shortcut";
import type { ModelMetadata } from "../../../domain/runtime/catalog";
import type { MetadataResourceDiagnostics } from "../../../domain/runtime/diagnostics";
import type {
  SharedServerMetadataResourceFor,
  SharedServerMetadataResourceId,
  SharedServerMetadataSnapshotValues,
} from "../../../domain/runtime/metadata";
import type { McpServerRegistration, ToolInventorySnapshot } from "../../../domain/runtime/tool-inventory";
import type { ObserveThreadListActivity, PanelThreadActivity } from "../../../domain/threads/activity";
import type { ThreadFactSink } from "../../../domain/threads/facts";
import type { ThreadGoal } from "../../../domain/threads/goal";
import type { KeyedOperationCoordinator } from "../../../shared/async/keyed-operation-coordinator";
import type { ThreadCatalogPaginatedActiveReader, ThreadCatalogPublication } from "../../threads/catalog/thread-catalog";
import type { ThreadTitlePort } from "../../threads/workflows/ports";
import type { ThreadAutoTitleWork } from "../../threads/workflows/thread-auto-title-work";
import type { ThreadMutationCommands } from "../../threads/workflows/thread-mutation-commands";
import type { TurnDiffViewState } from "../../turn-diff/model";
import type { ForkDisplaySnapshot } from "../application/threads/fork-display-snapshot";
import type { ForkDraftPreparation } from "../application/threads/fork-draft";

export interface CodexChatHost {
  readonly observeThreadListActivity: ObserveThreadListActivity;
  readonly appServerConnection: Pick<AppServerContextConnection, "createLease" | "withClient">;
  readonly appServerContext: Readonly<AppServerExecutionContext>;
  readonly settings: ChatPanelSettingsAccess;
  readonly workspace: WorkspacePanels;
  readonly appServerQueries: ChatAppServerQueries;
  readonly toolInventoryQueries: ChatToolInventoryQueries;
  readonly threadGoalQueries: ChatThreadGoalQueries;
  readonly threadCatalog: ChatThreadCatalog;
  readonly threadFacts: ThreadFactSink;
  readonly threadMutations: ThreadMutationCommands;
  readonly threadTitlePort: ThreadTitlePort;
  readonly threadAutoTitleWork: Pick<ThreadAutoTitleWork, "submit">;
  readonly runtimeSettingsCommitQueue: KeyedOperationCoordinator<string>;
}

export interface ChatPanelSettingsAccess {
  referenceActiveNoteOnSend(): boolean;
  attachmentFolder(): string;
  archiveExportEnabled(): boolean;
  scrollThreadFromComposerEdges(): boolean;
  sendShortcut(): SendShortcut;
  showToolbar(): boolean;
  newConversationsEphemeral(): boolean;
}

export interface RuntimePanelOperations {
  openThreadInCurrentView(threadId: string): Promise<void>;
  returnFromForkDraft(threadId: string, originViewId: string, isCurrent: () => boolean): Promise<boolean>;
  openForkDraft(preparation: ForkDraftPreparation, initialMessage?: string): Promise<void>;
  openThreadInNewView(threadId: string, displaySnapshot?: ForkDisplaySnapshot): Promise<void>;
  openThreadInAvailableView(threadId: string): Promise<void>;
  openThreadFromPanel(threadId: string, originViewId: string, originSwitchable: boolean): Promise<void>;
}

export interface WorkspacePresentation {
  openTurnDiff(state: TurnDiffViewState): Promise<void>;
  notifyPanelActivityChanged(): void;
}

export type WorkspacePanels = Omit<RuntimePanelOperations, "openThreadInCurrentView"> & WorkspacePresentation;

type ChatThreadCatalog = ThreadCatalogPaginatedActiveReader & ThreadCatalogPublication;

interface MetadataObservation<Allowed extends SharedServerMetadataResourceId> {
  observeMetadataResource<Id extends Allowed>(id: Id, listener: (resource: SharedServerMetadataResourceFor<Id>) => void): () => void;
}

export interface ChatMetadataSource extends MetadataObservation<Exclude<SharedServerMetadataResourceId, "models">> {
  observeModels(listener: (resource: SharedServerMetadataResourceFor<"models">) => void): () => void;
}

interface ChatAppServerQueries extends MetadataObservation<SharedServerMetadataResourceId> {
  fetchModels(modelProvider?: string): Promise<readonly ModelMetadata[]>;
  modelsResourceSnapshot(modelProvider?: string): SharedServerMetadataResourceFor<"models">;
  observeModelsResource(
    listener: (resource: SharedServerMetadataResourceFor<"models">) => void,
    readProvider: () => string | undefined,
    subscribeProvider: (listener: () => void) => () => void,
  ): () => void;
  metadataSnapshot<Id extends SharedServerMetadataResourceId>(id: Id): SharedServerMetadataSnapshotValues[Id];
  metadataDiagnosticsSnapshot(modelProvider?: string): MetadataResourceDiagnostics;
  ensureAppServerMetadata(): Promise<void>;
  refreshAppServerMetadata(): Promise<void>;
}

interface ChatToolInventoryQueries {
  observeMcpRegistrations(threadId: string, listener: (registrations: readonly McpServerRegistration[] | null) => void): () => void;
  snapshot(threadId: string | null): ToolInventorySnapshot | null;
  observe(threadId: string | null, listener: (snapshot: ToolInventorySnapshot | null) => void): () => void;
  ensure(threadId: string | null): Promise<ToolInventorySnapshot>;
  refresh(threadId: string | null): Promise<ToolInventorySnapshot>;
}

export interface ChatThreadGoalQueries {
  snapshot(threadId: string): ThreadGoal | null | undefined;
  observe(threadId: string, listener: (goal: ThreadGoal | null, error: string | null) => void): () => void;
  observeChanges(listener: (threadId: string, previous: ThreadGoal | null, next: ThreadGoal | null) => void): () => void;
}

export interface ChatPanelEnvironment {
  obsidian: {
    app: App;
    owner: Component;
    viewId: string;
    registerEvent: (eventRef: EventRef) => void;
    registerPointerDown: (handler: (event: PointerEvent) => void) => void;
    requestWorkspaceLayoutSave: () => void;
    isForeground: () => boolean;
  };
  plugin: CodexChatHost;
  view: {
    panelRoot: () => HTMLElement | null;
    viewWindow: () => Window | null;
    refreshTabHeader: () => void;
  };
}

export interface ChatViewLifecycleSurface {
  displayTitle(): string;
  persistedState(): Record<string, unknown>;
  applyViewState(state: unknown): void;
  open(): void;
  close(): Promise<void>;
  refreshSettings(): void;
}

export interface ChatViewRuntimeOwner {
  attachChatView(view: ChatRuntimeView): void;
}

export interface ChatRuntimeView {
  attachRuntime(host: CodexChatHost): void;
  detachRuntime(): Promise<void>;
}

export interface ChatWorkspacePanelSnapshot extends Omit<PanelThreadActivity, "lastFocused"> {
  availableForReuse: boolean;
  viewId: string;
}

interface ChatWorkspacePanelOperationOptions {
  focus?: boolean;
  displaySnapshot?: ForkDisplaySnapshot;
}

interface ChatWorkspacePanelSurface {
  applyForkDraft(preparation: ForkDraftPreparation, initialMessage?: string): Promise<boolean>;
  openPanelSnapshot(): ChatWorkspacePanelSnapshot;
  activateThread(threadId?: string, options?: ChatWorkspacePanelOperationOptions): Promise<boolean>;
  focusComposer(options?: { force?: boolean }): void;
  connect(): Promise<void>;
  startNewThread(options?: { focus?: boolean }): Promise<void>;
}

export interface ChatSharedThreadSurface {
  refreshSharedThreads(): Promise<void>;
  applyThreadUnavailable(threadId: string): void;
  applyThreadRenamed(threadId: string, name: string | null): void;
}

export type ChatPanelHandle = ChatViewLifecycleSurface &
  ChatWorkspacePanelSurface &
  ChatSharedThreadSurface & {
    setComposerText(text: string): void;
  };
