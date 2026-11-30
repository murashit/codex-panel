import type { ComponentChild as UiNode } from "preact";
import { useSyncExternalStore } from "preact/compat";
import { useMemo } from "preact/hooks";
import type { ObserveThreadListActivity } from "../../../../domain/threads/activity";
import { listenDomEvent } from "../../../../shared/ui/events.dom";
import { unmountUiRoot } from "../../../../shared/ui/preact-root.dom";
import { renderObsidianUiRoot } from "../../../../shared/ui/preact-root.obsidian";
import type { ThreadCatalogPaginatedActiveReader } from "../../../threads/catalog/thread-catalog";
import type { ThreadRenameEditor } from "../../../threads/workflows/thread-rename-editor";
import { activePanelOperationDecision } from "../../application/panel-operation-policy";
import type { ChatSessionSource } from "../../application/state/actor";
import { activeThreadId, activeThreadState, type ChatSessionSnapshot } from "../../application/state/model";
import { ComposerShell } from "../../ui/composer/composer";
import { GoalPanel } from "../../ui/goal/goal";
import { ConversationHeader } from "../../ui/header/header";
import type { ThreadStreamScrollPortBinding } from "../../ui/thread-stream/flow-scroll";
import { ThreadStreamViewport } from "../../ui/thread-stream/stream-blocks";
import { Toolbar, type ToolbarActions } from "../../ui/toolbar/toolbar";
import type { ChatPanelComposerActions, ChatPanelComposerPresenter } from "../composer/view-projection";
import { selectChatPanelComposer } from "../composer/view-projection";
import type { ChatMetadataSource, ChatThreadGoalQueries } from "../contracts";
import { type ChatPanelGoalDependencies, projectChatPanelGoal, selectChatPanelGoal } from "../goal/view-projection";
import { conversationIdentity } from "../header/view-projection";
import { chatRenameState } from "../session/rename-editor";
import { type ChatThreadStreamDependencies, projectThreadStream, selectChatPanelThreadStream } from "../thread-stream/view-projection";
import {
  type ChatPanelToolbarDependencies,
  projectChatPanelToolbar,
  selectChatPanelToolbar,
  toolbarThreadRow,
} from "../toolbar/view-projection";
import {
  type ChatToolInventoryDisplayQueries,
  metadataDiagnosticsFromResources,
  useActiveThreadsResource,
  useArchiveBlockedThreadIds,
  useMcpRegistrations,
  useModelsResource,
  usePermissionProfilesProbe,
  useRateLimitsResource,
  useRuntimeConfigResource,
  useSkillsResource,
  useThreadGoalResource,
  useToolInventoryResource,
} from "./shared-resource-hooks";
import { useChatSelector } from "./state-selector";

export interface ChatPanelShellParts {
  toolbar: {
    observeThreadListActivity: ObserveThreadListActivity;
    renameEditor: Pick<ThreadRenameEditor, "exclusiveSnapshot" | "subscribe">;
    dependencies: ChatPanelToolbarDependencies;
    actions: ToolbarActions;
  };
  goal: ChatPanelGoalDependencies;
  threadStream: {
    context: ChatThreadStreamDependencies;
    scrollPortBinding: ThreadStreamScrollPortBinding;
  };
  composer: {
    presenter: ChatPanelComposerPresenter;
    actions: ChatPanelComposerActions;
  };
}

interface ChatPanelShellProps {
  sessionActor: ChatSessionSource;
  setNewConversationEphemeral: (ephemeral: boolean) => void;
  metadata: ChatMetadataSource;
  toolInventoryQueries: ChatToolInventoryDisplayQueries;
  threadGoalQueries: ChatThreadGoalQueries;
  threadCatalog: ThreadCatalogPaginatedActiveReader;
  showToolbar: boolean;
  parts: ChatPanelShellParts;
}

const shellMounts = new WeakMap<HTMLElement, () => void>();

export function renderChatPanelShell(container: HTMLElement, props: ChatPanelShellProps): void {
  container.addClass("codex-panel");
  if (!shellMounts.has(container)) {
    unmountUiRoot(container);
    container.replaceChildren();
    shellMounts.set(container, startStatusBarClearanceSync(container));
  }
  syncStatusBarClearance(container);
  renderObsidianUiRoot(container, <ChatPanelShell {...props} />);
}

export function unmountChatPanelShell(container: HTMLElement | null): void {
  if (!container) return;
  shellMounts.get(container)?.();
  shellMounts.delete(container);
  unmountUiRoot(container);
  container.replaceChildren();
}

function ChatPanelShell({
  sessionActor,
  setNewConversationEphemeral,
  metadata,
  toolInventoryQueries,
  threadGoalQueries,
  threadCatalog,
  showToolbar,
  parts,
}: ChatPanelShellProps): UiNode {
  const archiveBlockedThreadIds = useArchiveBlockedThreadIds(parts.toolbar.observeThreadListActivity);
  return (
    <>
      {showToolbar ? (
        <div key="toolbar" className="codex-panel__toolbar">
          <ChatPanelToolbarRegion
            sessionActor={sessionActor}
            metadata={metadata}
            toolInventoryQueries={toolInventoryQueries}
            threadCatalog={threadCatalog}
            archiveBlockedThreadIds={archiveBlockedThreadIds}
            renameEditor={parts.toolbar.renameEditor}
            dependencies={parts.toolbar.dependencies}
            actions={parts.toolbar.actions}
          />
        </div>
      ) : null}
      <div key="body" className="codex-panel__body">
        <div className="codex-panel__region codex-panel__region--heading">
          <ChatPanelIdentityRegion
            sessionActor={sessionActor}
            setNewConversationEphemeral={setNewConversationEphemeral}
            threadCatalog={threadCatalog}
            archiveBlockedThreadIds={archiveBlockedThreadIds}
            renameEditor={parts.toolbar.renameEditor}
            dependencies={parts.toolbar.dependencies}
            actions={parts.toolbar.actions}
            showToolbar={showToolbar}
          />
          <div className="codex-panel__region--goal">
            <ChatPanelGoalRegion sessionActor={sessionActor} threadGoalQueries={threadGoalQueries} dependencies={parts.goal} />
          </div>
        </div>
        <ChatPanelThreadStreamRegion
          toolInventoryQueries={toolInventoryQueries}
          sessionActor={sessionActor}
          dependencies={parts.threadStream}
        />
        <div className="codex-panel__region codex-panel__region--composer">
          <ChatPanelComposerRegion
            sessionActor={sessionActor}
            metadata={metadata}
            presenter={parts.composer.presenter}
            actions={parts.composer.actions}
          />
        </div>
      </div>
    </>
  );
}

function useRenameState(editor: ChatPanelShellParts["toolbar"]["renameEditor"]) {
  const snapshot = useSyncExternalStore(editor.subscribe, editor.exclusiveSnapshot);
  return useMemo(() => chatRenameState(snapshot), [snapshot]);
}

function ChatPanelIdentityRegion({
  sessionActor,
  setNewConversationEphemeral,
  threadCatalog,
  dependencies,
  renameEditor,
  archiveBlockedThreadIds,
  actions,
  showToolbar,
}: Pick<ChatPanelShellProps, "sessionActor" | "setNewConversationEphemeral" | "threadCatalog" | "showToolbar"> & {
  dependencies: ChatPanelToolbarDependencies;
  renameEditor: ChatPanelShellParts["toolbar"]["renameEditor"];
  archiveBlockedThreadIds: ReadonlySet<string>;
  actions: ToolbarActions;
}): UiNode {
  const rename = useRenameState(renameEditor);
  const resource = useActiveThreadsResource(threadCatalog);
  const selector = useMemo(
    () => (state: ChatSessionSnapshot) => {
      const active = activeThreadState(state);
      const identity = conversationIdentity(state, resource.threads);
      return {
        ...identity,
        selectable: state.matches("empty"),
        disabled: state.matches({ empty: "creating" }),
        active: active?.lifetime?.kind === "persistent" ? active : null,
        historyOpen: showToolbar && state.context.ui.toolbarPanel === "history",
        archiveConfirmThreadId: state.context.ui.archiveConfirmThreadId,
      };
    },
    [resource.threads, showToolbar],
  );
  const model = useChatSelector(sessionActor, selector);
  const thread = model.active ? resource.threads.find((item) => item.id === model.active?.id) : undefined;
  const row =
    thread && !thread.ephemeral && !thread.archived
      ? toolbarThreadRow(
          thread,
          { ...model, rename },
          {
            selected: true,
            archiveBlockedThreadIds,
            archiveExportEnabled: dependencies.settings.archiveExportEnabled(),
          },
        )
      : undefined;
  return (
    <ConversationHeader
      thread={row && model.historyOpen ? { ...row, rename: null } : row}
      actions={{
        archive: actions.threads.archive,
        rename: {
          ...actions.threads.rename,
          start: (threadId) => {
            const started = actions.threads.rename.start(threadId);
            if (started && model.historyOpen) actions.primary.toggleHistory();
            return started;
          },
        },
      }}
      title={model.title}
      persistence={
        model.ephemeral === null
          ? null
          : model.selectable
            ? {
                kind: "selectable",
                ephemeral: model.ephemeral,
                disabled: model.disabled,
                onToggle: () => {
                  setNewConversationEphemeral(!model.ephemeral);
                },
              }
            : { kind: "fixed", ephemeral: model.ephemeral }
      }
    />
  );
}

function ChatPanelToolbarRegion({
  sessionActor,
  metadata,
  toolInventoryQueries,
  threadCatalog,
  dependencies,
  renameEditor,
  archiveBlockedThreadIds,
  actions,
}: {
  sessionActor: ChatSessionSource;
  metadata: ChatMetadataSource;
  toolInventoryQueries: ChatToolInventoryDisplayQueries;
  threadCatalog: ThreadCatalogPaginatedActiveReader;
  dependencies: ChatPanelToolbarDependencies;
  renameEditor: ChatPanelShellParts["toolbar"]["renameEditor"];
  archiveBlockedThreadIds: ReadonlySet<string>;
  actions: ToolbarActions;
}): UiNode {
  const rename = useRenameState(renameEditor);
  const activeThreads = useActiveThreadsResource(threadCatalog);
  const runtimeConfig = useRuntimeConfigResource(metadata);
  const models = useModelsResource(metadata);
  const skills = useSkillsResource(metadata);
  const permissionProfilesProbe = usePermissionProfilesProbe(metadata);
  const rateLimits = useRateLimitsResource(metadata);
  const { threadId, enabled: toolInventoryEnabled } = useChatSelector(sessionActor, selectToolInventoryKey);
  const toolInventory = useToolInventoryResource(toolInventoryQueries, threadId, toolInventoryEnabled);
  const metadataDiagnostics = useMemo(
    () => metadataDiagnosticsFromResources({ models, skills, permissionProfilesProbe, rateLimits }),
    [models, skills, permissionProfilesProbe, rateLimits],
  );
  const selector = useMemo(
    () => (state: ChatSessionSnapshot) =>
      selectChatPanelToolbar(
        state,
        {
          activeThreads,
          runtimeConfig,
          models: models.value,
          skills: skills.value,
          rateLimit: rateLimits.value,
          metadataDiagnostics,
          toolInventory,
        },
        rename,
      ),
    [activeThreads, runtimeConfig, models, skills, rateLimits, metadataDiagnostics, toolInventory, rename],
  );
  const model = useChatSelector(sessionActor, selector);
  return <Toolbar model={projectChatPanelToolbar(model, dependencies, Date.now(), archiveBlockedThreadIds)} actions={actions} />;
}

function selectToolInventoryKey(state: ChatSessionSnapshot): { threadId: string | null; enabled: boolean } {
  return {
    threadId: activeThreadId(state),
    enabled: state.context.connection.phase.kind === "connected" && state.context.ui.toolbarPanel === "status-panel",
  };
}

function ChatPanelGoalRegion({
  sessionActor,
  threadGoalQueries,
  dependencies,
}: {
  sessionActor: ChatSessionSource;
  threadGoalQueries: ChatThreadGoalQueries;
  dependencies: ChatPanelGoalDependencies;
}): UiNode {
  const { threadId, enabled } = useChatSelector(sessionActor, selectThreadGoalKey);
  const goalResource = useThreadGoalResource(threadGoalQueries, threadId, enabled);
  const selector = useMemo(() => (state: ChatSessionSnapshot) => selectChatPanelGoal(state, goalResource.goal), [goalResource.goal]);
  const model = useChatSelector(sessionActor, selector);
  return (
    <>
      {goalResource.error ? <div className="codex-panel__goal-load-error">Could not load thread goal: {goalResource.error}</div> : null}
      <GoalPanel {...projectChatPanelGoal(model, dependencies)} />
    </>
  );
}

function selectThreadGoalKey(state: ChatSessionSnapshot): { threadId: string | null; enabled: boolean } {
  return {
    threadId: activeThreadId(state),
    enabled: state.context.connection.phase.kind === "connected" && activePanelOperationDecision(state, "goal-read").kind === "allowed",
  };
}

function ChatPanelThreadStreamRegion({
  toolInventoryQueries,
  sessionActor,
  dependencies,
}: {
  sessionActor: ChatSessionSource;
  dependencies: ChatPanelShellParts["threadStream"];
  toolInventoryQueries: ChatToolInventoryDisplayQueries;
}): UiNode {
  const model = useChatSelector(sessionActor, selectChatPanelThreadStream);
  const registrations = useMcpRegistrations(toolInventoryQueries, model.mcpRegistrationThreadId);
  return useMemo(() => {
    const projection = projectThreadStream(model, dependencies.context, registrations);
    return (
      <ThreadStreamViewport
        state={{
          blocks: projection.blocks,
          context: projection.context,
          scrollPortBinding: dependencies.scrollPortBinding,
        }}
      />
    );
  }, [model, dependencies, registrations]);
}

function ChatPanelComposerRegion({
  sessionActor,
  metadata,
  presenter,
  actions,
}: {
  sessionActor: ChatSessionSource;
  metadata: ChatMetadataSource;
  presenter: ChatPanelComposerPresenter;
  actions: ChatPanelComposerActions;
}): UiNode {
  const runtimeConfig = useRuntimeConfigResource(metadata);
  const models = useModelsResource(metadata);
  const selector = useMemo(
    () => (state: ChatSessionSnapshot) =>
      selectChatPanelComposer(state, {
        runtimeConfig,
        models: models.value,
      }),
    [runtimeConfig, models.value],
  );
  const model = useChatSelector(sessionActor, selector);
  return useMemo(() => <ComposerShell {...presenter.renderState(model, actions)} />, [model, presenter, actions]);
}

function startStatusBarClearanceSync(container: HTMLElement): () => void {
  const win = container.ownerDocument.defaultView;
  if (!win) return () => undefined;

  const cleanupCallbacks: (() => void)[] = [];
  let observedStatusBar: HTMLElement | null = null;
  let statusBarMutationObserver: MutationObserver | null = null;
  let statusBarResizeObserver: ResizeObserver | null = null;

  const observeStatusBar = (): void => {
    const statusBar = container.ownerDocument.querySelector<HTMLElement>(".status-bar");
    if (statusBar === observedStatusBar) return;
    statusBarMutationObserver?.disconnect();
    statusBarResizeObserver?.disconnect();
    statusBarMutationObserver = null;
    statusBarResizeObserver = null;
    observedStatusBar = statusBar;
    if (!statusBar) return;

    statusBarMutationObserver = new win.MutationObserver(() => {
      syncStatusBarClearance(container);
    });
    statusBarMutationObserver.observe(statusBar, { attributes: true, attributeFilter: ["class", "style"] });

    const ResizeObserverCtor = (win as Window & { ResizeObserver?: typeof ResizeObserver }).ResizeObserver;
    if (ResizeObserverCtor) {
      statusBarResizeObserver = new ResizeObserverCtor(() => {
        syncStatusBarClearance(container);
      });
      statusBarResizeObserver.observe(statusBar);
    }
  };

  const sync = (): void => {
    observeStatusBar();
    syncStatusBarClearance(container);
  };

  const bodyObserver = new win.MutationObserver(sync);
  bodyObserver.observe(container.ownerDocument.body, { attributes: true, attributeFilter: ["class", "style"], childList: true });
  cleanupCallbacks.push(() => {
    bodyObserver.disconnect();
  });

  cleanupCallbacks.push(listenDomEvent(win, "resize", sync));
  sync();

  return () => {
    for (const cleanup of cleanupCallbacks) cleanup();
    statusBarMutationObserver?.disconnect();
    statusBarResizeObserver?.disconnect();
  };
}

function syncStatusBarClearance(container: HTMLElement): void {
  container.style.setProperty("--codex-panel-status-bar-clearance", `${String(statusBarClearance(container))}px`);
}

function statusBarClearance(container: HTMLElement): number {
  const win = container.ownerDocument.defaultView;
  const statusBar = container.ownerDocument.querySelector<HTMLElement>(".status-bar");
  if (!win || !statusBar) return 0;
  const style = win.getComputedStyle(statusBar);
  if (style.display === "none" || style.visibility === "hidden" || style.position !== "fixed") return 0;
  const rectHeight = statusBar.getBoundingClientRect().height;
  if (Number.isFinite(rectHeight) && rectHeight > 0) return Math.ceil(rectHeight);
  const computedHeight = Number.parseFloat(style.height);
  return Number.isFinite(computedHeight) && computedHeight > 0 ? Math.ceil(computedHeight) : 0;
}
