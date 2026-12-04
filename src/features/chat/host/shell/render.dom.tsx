import { computed, type ReadonlySignal } from "@preact/signals";
import type { ComponentChild as UiNode } from "preact";
import { useMemo } from "preact/hooks";
import type { ThreadListActivity } from "../../../../domain/threads/activity";
import { renderObsidianUiRoot } from "../../../../shared/obsidian/preact-root.obsidian";
import { listenDomEvent } from "../../../../shared/ui/events.dom";
import { unmountUiRoot } from "../../../../shared/ui/preact-root.dom";
import type { ThreadRenameEditor } from "../../../threads/ui/thread-rename-editor";
import type { ChatSessionSource } from "../../application/state/actor";
import { activeThreadState } from "../../application/state/model";
import { ComposerShell } from "../../ui/composer/composer";
import { GoalPanel } from "../../ui/goal/goal";
import { ConversationHeader } from "../../ui/header/header";
import type { ThreadStreamScrollPortBinding } from "../../ui/thread-stream/flow-scroll";
import { ThreadStreamViewport } from "../../ui/thread-stream/stream-blocks";
import { Toolbar, type ToolbarActions } from "../../ui/toolbar/toolbar";
import type { ChatPanelComposerActions, ChatPanelComposerPresenter } from "../composer/view-projection";
import type { ChatThreadGoalQueries } from "../contracts";
import { type ChatPanelGoalDependencies, projectChatPanelGoal } from "../goal/view-projection";
import { conversationIdentity } from "../header/view-projection";
import {
  type ChatThreadStreamDependencies,
  projectHistoryDuringTurn,
  projectThreadStreamBlocks,
  selectThreadStreamContext,
  threadStreamContext,
} from "../thread-stream/view-projection";
import { type ChatPanelToolbarDependencies, projectChatPanelToolbar, toolbarThreadRow } from "../toolbar/view-projection";
import type { ChatToolInventoryDisplayQueries, chatResourceSignals } from "./display-resources";
import { createPanelDisplay, type PanelDisplay } from "./panel-display";
import { displaySelection } from "./state-selector";

export interface ChatPanelShellParts {
  toolbar: {
    threadActivity: ReadonlySignal<ThreadListActivity>;
    renameEditor: Pick<ThreadRenameEditor, "drafts">;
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
  resources: ReturnType<typeof chatResourceSignals>;
  toolInventoryQueries: ChatToolInventoryDisplayQueries;
  threadGoalQueries: ChatThreadGoalQueries;
  toolbarVisible: () => boolean;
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
  resources,
  toolInventoryQueries,
  threadGoalQueries,
  toolbarVisible,
  parts,
}: ChatPanelShellProps): UiNode {
  const showToolbar = useMemo(() => computed(toolbarVisible), [toolbarVisible]).value;
  const archiveExportEnabled = useMemo(() => computed(parts.toolbar.dependencies.archiveExportEnabled), [parts.toolbar.dependencies]);
  const { threadActivity, renameEditor } = parts.toolbar;
  const display = useMemo(
    () => createPanelDisplay(sessionActor, resources, threadActivity, renameEditor, toolInventoryQueries, threadGoalQueries),
    [sessionActor, resources, threadActivity, renameEditor, toolInventoryQueries, threadGoalQueries],
  );
  return (
    <>
      {showToolbar ? (
        <div key="toolbar" className="codex-panel__toolbar">
          <ChatPanelToolbarRegion
            display={display}
            dependencies={parts.toolbar.dependencies}
            archiveExportEnabled={archiveExportEnabled}
            actions={parts.toolbar.actions}
          />
        </div>
      ) : null}
      <div key="body" className="codex-panel__body">
        <div className="codex-panel__region codex-panel__region--heading">
          <ChatPanelIdentityRegion
            display={display}
            setNewConversationEphemeral={setNewConversationEphemeral}
            archiveExportEnabled={archiveExportEnabled}
            actions={parts.toolbar.actions}
            showToolbar={showToolbar}
          />
          <div className="codex-panel__region--goal">
            <ChatPanelGoalRegion display={display} dependencies={parts.goal} />
          </div>
        </div>
        <ChatPanelThreadStreamRegion display={display} dependencies={parts.threadStream} />
        <div className="codex-panel__region codex-panel__region--composer">
          <ChatPanelComposerRegion display={display} presenter={parts.composer.presenter} actions={parts.composer.actions} />
        </div>
      </div>
    </>
  );
}

function ChatPanelIdentityRegion({
  display,
  setNewConversationEphemeral,
  archiveExportEnabled,
  actions,
  showToolbar,
}: Pick<ChatPanelShellProps, "setNewConversationEphemeral"> & {
  showToolbar: boolean;
  archiveExportEnabled: ReadonlySignal<boolean>;
  display: PanelDisplay;
  actions: ToolbarActions;
}): UiNode {
  const archiveBlockedThreadIds = display.blocked.value;
  const renameDrafts = display.renameDrafts.value;
  const resource = display.threads.value;
  const model = useMemo(
    () =>
      displaySelection(() => {
        const state = display.session.value;
        const active = activeThreadState(state);
        const identity = conversationIdentity(state, display.threads.value.threads);
        return {
          ...identity,
          selectable: state.matches({ display: "empty" }),
          disabled: !state.can({ type: "panel.ephemeral-choice-set", ephemeral: !identity.ephemeral }),
          active: active?.lifetime.kind === "persistent" ? active : null,
          historyOpen: showToolbar && state.context.ui.toolbarPanel === "history",
          archiveConfirmThreadId: state.context.ui.archiveConfirmThreadId,
        };
      }),
    [display, showToolbar],
  ).value;
  const thread = model.active ? resource.threads.find((item) => item.id === model.active?.id) : undefined;
  const row =
    thread && !thread.ephemeral && !thread.archived
      ? toolbarThreadRow(
          thread,
          { ...model, renameDrafts },
          {
            selected: true,
            archiveBlockedThreadIds,
            archiveExportEnabled: archiveExportEnabled.value,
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
  display,
  dependencies,
  archiveExportEnabled,
  actions,
}: {
  dependencies: ChatPanelToolbarDependencies;
  archiveExportEnabled: ReadonlySignal<boolean>;
  display: PanelDisplay;
  actions: ToolbarActions;
}): UiNode {
  const archiveBlockedThreadIds = display.blocked.value;
  const model = display.toolbar.value;
  return (
    <Toolbar
      model={projectChatPanelToolbar(model, dependencies, Date.now(), archiveBlockedThreadIds, archiveExportEnabled.value)}
      actions={actions}
    />
  );
}

function ChatPanelGoalRegion({ display, dependencies }: { display: PanelDisplay; dependencies: ChatPanelGoalDependencies }): UiNode {
  const goalResource = display.goalResource.value;
  const model = display.goal.value;
  return (
    <>
      {goalResource.error ? <div className="codex-panel__goal-load-error">Could not load thread goal: {goalResource.error}</div> : null}
      <GoalPanel {...projectChatPanelGoal(model, dependencies)} />
    </>
  );
}

function ChatPanelThreadStreamRegion({
  display,
  dependencies,
}: {
  display: PanelDisplay;
  dependencies: ChatPanelShellParts["threadStream"];
}): UiNode {
  const model = display.stream.value;
  const registrations = display.registrations.value;
  const {
    history: { items: stableItems },
    turnDiffs,
  } = model.threadStream;
  const history = useMemo(
    () => projectHistoryDuringTurn(stableItems, model.activeTurn.turnId, model.turnBusy, dependencies.context.vaultPath, turnDiffs),
    [stableItems, model.activeTurn.turnId, model.turnBusy, dependencies.context.vaultPath, turnDiffs],
  );
  const context = useMemo(() => {
    const inputs = displaySelection(() => selectThreadStreamContext(display.session.value));
    return computed(() => threadStreamContext(inputs.value, dependencies.context));
  }, [display, dependencies.context]).value;
  const blocks = useMemo(
    () => projectThreadStreamBlocks(model, dependencies.context, registrations, history),
    [model, dependencies.context, registrations, history],
  );
  return <ThreadStreamViewport state={{ blocks, context, scrollPortBinding: dependencies.scrollPortBinding }} />;
}

function ChatPanelComposerRegion({
  display,
  presenter,
  actions,
}: {
  display: PanelDisplay;
  presenter: ChatPanelComposerPresenter;
  actions: ChatPanelComposerActions;
}): UiNode {
  const model = display.composer.value;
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
