// @vitest-environment jsdom

import { signal } from "@preact/signals";
import { act } from "preact/test-utils";
import { describe, expect, it, vi } from "vitest";
import { diagnosticProbeOk } from "../../../../../src/domain/runtime/diagnostics";
import type { SharedServerMetadataResourceFor } from "../../../../../src/domain/runtime/metadata";
import type { McpServerRegistration } from "../../../../../src/domain/runtime/tool-inventory";
import { threadListActivity } from "../../../../../src/domain/threads/activity";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { projectChatPanelComposer } from "../../../../../src/features/chat/host/composer/view-projection";
import { createThreadRenameEditorActions } from "../../../../../src/features/chat/host/session/rename-editor";
import {
  type ChatPanelShellParts,
  renderChatPanelShell,
  unmountChatPanelShell,
} from "../../../../../src/features/chat/host/shell/render.dom";
import { createToolbarPanelActions, createToolbarUiActions } from "../../../../../src/features/chat/host/toolbar/actions";
import type { ThreadStreamScrollPortBinding } from "../../../../../src/features/chat/ui/thread-stream/flow-scroll";
import { type Deferred, deferred } from "../../../../support/async";
import { installObsidianDomShims } from "../../../../support/dom";
import { modelMetadataFixture } from "../../../../support/model-metadata";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { mcpFormRequestFixture } from "../../../../support/server-requests";
import { noThreadActivity } from "../../../../support/thread-mutations";
import { resumeSession } from "../../support/activation-event";
import { composerPropsFixture } from "../../support/composer-shell";
import { userDialogueFixture } from "../../support/dialogue";
import { pendingRequestFixture } from "../../support/pending-requests";
import { chatSharedSourcesFixture } from "../../support/shared-sources";
import { threadStreamDependenciesFixture } from "../../support/thread-stream-dependencies";
import { toolbarActionsFixture } from "../../support/toolbar-actions";
import { transcriptFromItems } from "../../support/transcript";

installObsidianDomShims();

describe("ChatPanelShell", () => {
  it("labels form and URL requests only from matching registrations in the active thread", async () => {
    const fixture = pendingRequestFixture({ sessionActor: createChatSessionActor() });
    const store = fixture.sessionActor;
    const props = shellProps(store);
    props.toolbarVisible = () => false;
    const listeners = new Map<string, (registrations: readonly McpServerRegistration[] | null) => void>();
    props.toolInventoryQueries.observeMcpRegistrations = (threadId, listener) => {
      listeners.set(threadId, listener);
      return () => undefined;
    };
    const container = document.body.appendChild(document.createElement("div"));
    const titles = () => [...container.querySelectorAll(".codex-panel__pending-request-title")].map((el) => el.textContent);
    const plain = "MCP request from notes";
    const scoped = "MCP request from notes (work)";
    const receive = (threadId: string) => {
      resumeSession(store, threadId, {
        history: transcriptFromItems([userDialogueFixture("prompt", "Check registrations")]),
      });
      store.send({ type: "connection.status-set", statusText: "Connected", phase: { kind: "connected" } });
      fixture.receive(
        mcpFormRequestFixture(
          1,
          { type: "object", properties: {} },
          { serverName: "notes", threadId, turnId: null, environmentId: "work" },
        ),
      );
      for (const [id, environmentId] of [
        [2, "work"],
        [3, null],
      ] as const) {
        fixture.receive({
          id,
          method: "mcpServer/elicitation/request",
          params: {
            threadId,
            turnId: null,
            serverName: "notes",
            environmentId,
            mode: "url",
            _meta: null,
            message: "Open",
            url: "https://example.com",
            elicitationId: String(id),
          },
        });
      }
    };
    const work = { name: "notes", environmentId: "work" };
    try {
      await act(async () => {
        receive("first");
        renderChatPanelShell(container, props);
        await settleShellEffects();
      });
      expect(titles()).toEqual([plain, plain, plain]);
      for (const [registrations, expected] of [
        [[work], plain],
        [[work, work, { name: "notes-2", environmentId: "personal" }], plain],
        [
          [
            { ...work, environmentId: "work-2" },
            { ...work, environmentId: null },
          ],
          plain,
        ],
        [[work, { ...work, environmentId: "personal" }], scoped],
        [[work, { ...work, environmentId: null }], scoped],
      ] as const) {
        await act(() => listeners.get("first")?.(registrations));
        expect(titles()).toEqual([expected, expected, plain]);
      }
      await act(() => receive("second"));
      expect(listeners.has("second")).toBe(true);
      await act(() => listeners.get("first")?.([work, { ...work, environmentId: null }]));
      expect(titles()).toEqual([plain, plain, plain]);
    } finally {
      await act(() => unmountChatPanelShell(container));
      container.remove();
    }
  });

  it("updates rendered model choices and usage limits from shared resource publications", async () => {
    const store = createChatSessionActor();
    store.send({ type: "ui.panel-set", panel: "status-panel" });
    const container = document.body.appendChild(document.createElement("div"));
    const props = shellProps(store);
    const modelListeners = new Set<(resource: SharedServerMetadataResourceFor<"models">) => void>();
    const limitListeners = new Set<(resource: SharedServerMetadataResourceFor<"rateLimits">) => void>();
    props.metadata.observeModelsResource = (_provider, listener) => {
      modelListeners.add(listener);
      return () => modelListeners.delete(listener);
    };
    props.metadata.observeMetadataResource = (id, listener) => {
      if (id === "rateLimits") {
        const receive = listener as (resource: SharedServerMetadataResourceFor<"rateLimits">) => void;
        limitListeners.add(receive);
        return () => limitListeners.delete(receive);
      }
      return () => undefined;
    };
    props.parts.composer.presenter = {
      renderState: (model) =>
        composerPropsFixture({
          draft: model.draft,
          meta: projectChatPanelComposer(model, { requestModel: vi.fn(), requestReasoningEffort: vi.fn() }).meta,
        }),
    };
    try {
      await act(async () => {
        renderChatPanelShell(container, props);
        await settleShellEffects();
      });
      expect(modelListeners.size).toBe(1);
      for (const [model, usedPercent, expectedUsed] of [
        ["model-first", 20, "20%"],
        ["model-next", 70, "70%"],
      ] as const) {
        await act(async () => {
          for (const receive of modelListeners)
            receive({ id: "models", value: [modelMetadataFixture(model)], probe: diagnosticProbeOk("available", 1) });
          for (const receive of limitListeners)
            receive({
              id: "rateLimits",
              probe: diagnosticProbeOk("available", 1),
              value: {
                limitId: "codex",
                limitName: "Codex",
                primary: { usedPercent, windowDurationMins: 300, resetsAt: null },
                secondary: null,
                individualLimit: { unit: "usd", limit: "unlimited", used: "12.34", remainingPercent: 100, resetsAt: 0 },
                rateLimitReachedType: null,
              },
            });
          await settleShellEffects();
        });
        await act(async () => {
          container.querySelector(".codex-panel__composer-meta-model")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          await settleShellEffects();
        });
        expect(container.querySelector(".codex-panel__composer-meta-popover")?.textContent).toContain(model);
        const [rolling, monthly] = container.querySelectorAll(".codex-panel__limit-panel-row");
        expect(rolling?.querySelector(".codex-panel__limit-panel-value")?.textContent).toBe(expectedUsed);
        expect(rolling?.querySelector('[role="progressbar"]')?.getAttribute("aria-valuenow")).toBe(String(usedPercent));
        expect(monthly?.querySelector(".codex-panel__limit-panel-value")?.textContent).toBe("$12.34 (unlimited)");
        expect(monthly?.querySelector('[role="progressbar"]')).toBeNull();
        await act(async () => {
          container.querySelector(".codex-panel__composer-meta-model")?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true }));
          await settleShellEffects();
        });
      }
    } finally {
      await act(async () => unmountChatPanelShell(container));
      container.remove();
    }
  });
  it("updates shell components from the state store", async () => {
    const store = createChatSessionActor();
    const container = document.createElement("div");
    document.body.appendChild(container);

    await act(async () => {
      renderChatPanelShell(container, shellProps(store));
      await settleShellEffects();
    });

    await act(async () => {
      store.send({ type: "composer.draft-set", draft: "ready", clearSuggestions: true });
      store.send({
        type: "thread-stream.system-item-added",
        item: { id: "system-1", kind: "system", role: "system", text: "Model set." },
      });
      await settleShellEffects();
    });

    expect(container.querySelector<HTMLTextAreaElement>(".codex-panel__region--composer textarea")?.value).toBe("ready");
    expect(container.querySelector(".codex-panel__thread-stream-block")?.textContent).toContain("Model set.");

    await act(async () => {
      unmountChatPanelShell(container);
    });
  });

  it("removes and restores the toolbar without losing composer or thread viewport state", async () => {
    const store = createChatSessionActor();
    store.send({ type: "composer.draft-set", draft: "toolbar continuity" });
    const container = document.createElement("div");
    document.body.appendChild(container);
    const parts = shellParts();
    const props = shellProps(store);

    const visibleToolbar = signal(false);
    await act(async () => {
      renderChatPanelShell(container, { ...props, toolbarVisible: () => visibleToolbar.value, parts });
      await settleShellEffects();
    });

    expect(container.querySelector(".codex-panel__toolbar")).toBeNull();
    expect(container.querySelector(".codex-panel__conversation-title")?.textContent).toBe("New chat");
    expect(container.querySelector(".codex-panel__region--thread-stream")).not.toBeNull();
    expect(container.querySelector(".codex-panel__region--composer")).not.toBeNull();
    const initialComposer = composer(container);
    const initialThreadStream = container.querySelector<HTMLElement>(".codex-panel__region--thread-stream");
    if (!initialThreadStream) throw new Error("Missing thread stream");
    initialComposer.focus();
    initialComposer.setSelectionRange(2, 9);
    initialThreadStream.scrollTop = 42;

    for (const visible of [true, false]) {
      await act(async () => {
        visibleToolbar.value = visible;
        await settleShellEffects();
      });
      expect(!!container.querySelector(".codex-panel__toolbar")).toBe(visible);
      expect(container.querySelector(".codex-panel__conversation-title")?.textContent).toBe("New chat");
      expect(document.activeElement).toBe(composer(container));
      expect(composer(container).selectionStart).toBe(2);
      expect(composer(container).selectionEnd).toBe(9);
      expect(container.querySelector<HTMLElement>(".codex-panel__region--thread-stream")?.scrollTop).toBe(42);
    }
    await act(async () => {
      visibleToolbar.value = true;
      store.send({ type: "ui.panel-set", panel: "history" });
      store.send({ type: "ui.goal-editor-started", objective: "A goal" });
      await settleShellEffects();
    });
    const toolbar = container.querySelector(".codex-panel__toolbar");
    const heading = container.querySelector(".codex-panel__region--heading");
    const goal = container.querySelector(".codex-panel__goal");
    expect(toolbar?.querySelector('[data-codex-panel-toolbar-panel="history"]')).not.toBeNull();
    expect(heading?.querySelector(".codex-panel__conversation-title")?.textContent).toBe("New chat");
    expect(heading?.contains(goal)).toBe(true);
    await act(async () => {
      unmountChatPanelShell(container);
    });
  });

  it("uses the archive preference and forwards header confirmation choices for the current thread", async () => {
    const store = createChatSessionActor();
    const thread = panelThreadFixture({ id: "thread", name: "Thread" });
    resumeSession(store, thread);
    store.send({ type: "ui.panel-set", panel: "history" });
    const container = document.body.appendChild(document.createElement("div"));
    const saveMarkdown = signal(true);
    const parts = shellParts({ archiveExportEnabled: () => saveMarkdown.value });
    const activity = signal(threadListActivity([]));
    parts.toolbar.threadActivity = activity;
    const archiveThread = vi.fn().mockResolvedValue(undefined);
    const threadCommands = { archiveThread } as never;
    parts.toolbar.actions = createToolbarUiActions({
      runThreadAction: (action) => void action(),
      rename: {} as never,
      connectionCoordinator: {} as never,
      reconnectCommand: vi.fn(),
      threadCommands,
      goals: {} as never,
      toolbarPanel: createToolbarPanelActions({ sessionActor: store, threadCommands }),
      navigation: {} as never,
      loadMoreThreads: async () => undefined,
      openSideChat: vi.fn(),
      debugDetails: {} as never,
    });
    const props = {
      ...shellProps(store),
      ...chatSharedSourcesFixture([panelThreadFixture({ id: "other", name: "Other" }), thread]),
      parts,
    };

    try {
      await act(async () => {
        renderChatPanelShell(container, props);
        await settleShellEffects();
      });
      const header = container.querySelector<HTMLElement>(".codex-panel__conversation-header");
      const archive = () => header?.querySelector<HTMLButtonElement>('[aria-label="Archive thread"]');
      archive()?.focus();
      await act(async () => {
        archive()?.click();
        await settleShellEffects();
      });
      expect(header?.querySelector(".codex-panel-threads__archive-default")?.getAttribute("aria-label")).toBe("Save and archive thread");
      expect(document.activeElement).toBe(header?.querySelector(".codex-panel-threads__archive-default"));
      await act(async () => {
        header?.querySelector<HTMLButtonElement>('[aria-label="Save and archive thread"]')?.click();
        await settleShellEffects();
      });
      expect(document.activeElement).toBe(header?.querySelector('[aria-label="Archive thread"]'));
      expect(archiveThread).toHaveBeenNthCalledWith(1, "thread", { saveMarkdown: true });
      await act(async () => {
        archive()?.click();
        await settleShellEffects();
      });
      await act(async () => {
        const alternate = header?.querySelector<HTMLButtonElement>('[aria-label="Archive thread without saving"]');
        alternate?.focus();
        alternate?.click();
        await settleShellEffects();
      });
      expect(document.activeElement).toBe(header?.querySelector('[aria-label="Archive thread"]'));
      expect(archiveThread).toHaveBeenNthCalledWith(2, "thread", { saveMarkdown: false });
      await act(async () => {
        archive()?.click();
        await settleShellEffects();
      });
      await act(async () => {
        saveMarkdown.value = false;
        await settleShellEffects();
      });
      expect(header?.querySelector(".codex-panel-threads__archive-default")?.getAttribute("aria-label")).toBe(
        "Archive thread without saving",
      );
      expect(document.activeElement).toBe(header?.querySelector('[aria-label="Save and archive thread"]'));
      composer(container).focus();
      await act(async () => {
        store.send({ type: "ui.archive-confirm-set", threadId: null });
        activity.value = threadListActivity([], ["thread"]);
        await settleShellEffects();
      });
      expect(document.activeElement).toBe(composer(container));
      const historyArchive = (selected: boolean) =>
        container.querySelector<HTMLButtonElement>(
          `.codex-panel-threads__row${selected ? ".is-selected" : ":not(.is-selected)"} [aria-label="Archive thread"]`,
        );
      expect(archive()?.disabled).toBe(true);
      expect(historyArchive(true)?.disabled).toBe(true);
      expect(historyArchive(false)?.disabled).toBe(false);
      await act(async () => {
        activity.value = threadListActivity([], ["other"]);
        await settleShellEffects();
      });
      expect(archive()?.disabled).toBe(false);
      expect(historyArchive(true)?.disabled).toBe(false);
      expect(historyArchive(false)?.disabled).toBe(true);
    } finally {
      await act(async () => unmountChatPanelShell(container));
      container.remove();
    }
  });

  it("keeps one focused rename editor at the initiating surface through a failed save", async () => {
    const store = createChatSessionActor();
    const thread = panelThreadFixture({ id: "current", name: "Current" });
    const other = panelThreadFixture({ id: "other", name: "Other" });
    resumeSession(store, thread);
    store.send({ type: "ui.panel-set", panel: "history" });
    let saving!: Deferred<void>;
    const rename = createThreadRenameEditorActions(store, {
      threadById: (id) => (id === thread.id ? thread : id === other.id ? other : undefined),
      reportError: vi.fn(),
      persistedContext: async () => ({ userRequest: "Question", assistantResponse: "Answer" }),
      generateTitle: (_context, signal) =>
        new Promise((_resolve, reject) => {
          signal.addEventListener("abort", () => reject(new Error("cancelled")), { once: true });
        }),
      renameThread: () => {
        saving = deferred();
        return saving.promise;
      },
    });
    const parts = shellParts();
    parts.toolbar.renameEditor = rename;
    parts.toolbar.actions = createToolbarUiActions({
      runThreadAction: (action) => void action(),
      rename,
      connectionCoordinator: {} as never,
      reconnectCommand: vi.fn(),
      threadCommands: {} as never,
      goals: {} as never,
      toolbarPanel: createToolbarPanelActions({ sessionActor: store, threadCommands: {} as never }),
      navigation: {} as never,
      loadMoreThreads: async () => undefined,
      openSideChat: vi.fn(),
      debugDetails: {} as never,
    });
    const container = document.body.appendChild(document.createElement("div"));
    try {
      await act(async () => {
        renderChatPanelShell(container, { ...shellProps(store), ...chatSharedSourcesFixture([thread, other]), parts });
        await settleShellEffects();
      });
      const headerActions = container.querySelector(".codex-panel__conversation-header");
      expect(headerActions?.querySelector('[aria-label="Rename thread"]')).not.toBeNull();
      expect(headerActions?.querySelector('[aria-label="Archive thread"]')).not.toBeNull();
      expect(headerActions?.querySelector('[aria-label="Pin thread"], [aria-label="Unpin thread"]')).toBeNull();
      expect(container.querySelector('.codex-panel__toolbar [aria-label="Pin thread"]')).not.toBeNull();
      for (const origin of ["toolbar", "header"] as const) {
        const area = container.querySelector<HTMLElement>(
          origin === "header" ? ".codex-panel__conversation-header" : ".codex-panel__toolbar",
        );
        await act(async () => {
          area?.querySelector<HTMLButtonElement>('[aria-label="Rename thread"]')?.click();
          await settleShellEffects();
        });
        const inputs = container.querySelectorAll<HTMLInputElement>(".codex-panel-ui__nav-inline-input");
        expect(inputs).toHaveLength(1);
        expect(area?.contains(inputs[0] ?? null)).toBe(true);
        expect(document.activeElement).toBe(inputs[0]);
        const labelId = inputs[0]?.getAttribute("aria-labelledby");
        expect(labelId && document.getElementById(labelId)?.textContent).toBe("Thread name");
        expect(inputs[0]?.hasAttribute("aria-label")).toBe(false);
        expect(inputs[0]?.hasAttribute("title")).toBe(false);
        await act(async () => {
          inputs[0]?.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
          await settleShellEffects();
        });
        expect(document.activeElement).toBe(
          area?.querySelector(origin === "header" ? "[data-thread-rename]" : ".codex-panel-threads__row [aria-current]"),
        );
      }
      const header = container.querySelector<HTMLElement>(".codex-panel__conversation-header");
      await act(async () => {
        header?.querySelector<HTMLButtonElement>('[aria-label="Rename thread"]')?.click();
        await settleShellEffects();
      });
      await act(async () => {
        header?.querySelector<HTMLInputElement>("input")?.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await settleShellEffects();
      });
      expect(header?.querySelector<HTMLInputElement>("input")?.disabled).toBe(true);
      await act(async () => {
        saving.reject(new Error("offline"));
        await settleShellEffects();
      });
      expect(container.querySelectorAll(".codex-panel-ui__nav-inline-input")).toHaveLength(1);
      expect(document.activeElement).toBe(header?.querySelector("input"));
      await act(async () => {
        rename.cancel(thread.id);
        store.send({ type: "ui.panel-set", panel: "history" });
        rename.start(other.id);
        await settleShellEffects();
      });
      const otherInput = container.querySelector<HTMLInputElement>(".codex-panel__toolbar .codex-panel-ui__nav-inline-input");
      await act(async () => {
        otherInput?.blur();
        await settleShellEffects();
      });
      expect(otherInput?.disabled).toBe(true);
      expect(header?.querySelector<HTMLButtonElement>('[aria-label="Rename thread"]')?.disabled).toBe(true);
      await act(async () => {
        saving.reject(new Error("offline"));
        await settleShellEffects();
      });
      expect(document.activeElement).toBe(container.querySelector(".codex-panel__toolbar .codex-panel-ui__nav-inline-input"));
      await act(async () => {
        rename.cancel(other.id);
        await settleShellEffects();
      });
      await act(async () => {
        header?.querySelector<HTMLButtonElement>('[aria-label="Rename thread"]')?.click();
        await settleShellEffects();
      });
      await act(async () => {
        header?.querySelector<HTMLButtonElement>('[aria-label="Auto-name thread"]')?.click();
        await settleShellEffects();
      });
      expect(header?.querySelector('[aria-label="Cancel auto-name"]')).not.toBeNull();
      await act(async () => {
        parts.toolbar.actions.primary.toggleHistory();
        await settleShellEffects();
      });
      const toolbar = container.querySelector<HTMLElement>(".codex-panel__toolbar");
      await act(async () => {
        toolbar?.querySelector<HTMLButtonElement>('[aria-label="Cancel auto-name"]')?.click();
        await settleShellEffects();
      });
      expect(document.activeElement).toBe(toolbar?.querySelector(".codex-panel-ui__nav-inline-input"));
    } finally {
      await act(async () => unmountChatPanelShell(container));
      container.remove();
    }
  });

  it("keeps history open when the rename editor declines a header request", async () => {
    const store = createChatSessionActor();
    const thread = panelThreadFixture({ id: "thread", name: "Thread" });
    resumeSession(store, thread);
    store.send({ type: "ui.panel-set", panel: "history" });
    const parts = shellParts();
    parts.toolbar.actions.threads.rename.start = vi.fn(() => false);
    parts.toolbar.actions.primary.toggleHistory = createToolbarPanelActions({
      sessionActor: store,
      threadCommands: {} as never,
    }).toggleHistory;
    const container = document.body.appendChild(document.createElement("div"));
    try {
      await act(async () => {
        renderChatPanelShell(container, { ...shellProps(store), ...chatSharedSourcesFixture([thread]), parts });
        await settleShellEffects();
      });
      await act(async () => {
        container.querySelector<HTMLButtonElement>('.codex-panel__conversation-header [aria-label="Rename thread"]')?.click();
        await settleShellEffects();
      });
      expect(parts.toolbar.actions.threads.rename.start).toHaveBeenCalledWith("thread");
      expect(container.querySelector('[data-codex-panel-toolbar-panel="history"]')).not.toBeNull();
      expect(store.getSnapshot().context.ui.toolbarPanel).toBe("history");
    } finally {
      await act(async () => unmountChatPanelShell(container));
      container.remove();
    }
  });

  it("sets composer bottom clearance only for fixed visible Obsidian status bars", async () => {
    const store = createChatSessionActor();
    const container = document.createElement("div");
    const statusBar = document.createElement("div");
    const props = shellProps(store);
    statusBar.className = "status-bar";
    document.body.appendChild(statusBar);
    document.body.appendChild(container);
    vi.spyOn(statusBar, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 100, 26));

    await act(async () => {
      statusBar.style.display = "flex";
      statusBar.style.position = "fixed";
      renderChatPanelShell(container, props);
      await settleShellEffects();
    });
    expect(container.style.getPropertyValue("--codex-panel-status-bar-clearance")).toBe("26px");

    for (const [visibility, position, clearance] of [
      ["hidden", "fixed", "0px"],
      ["visible", "fixed", "26px"],
      ["visible", "static", "0px"],
    ] as const) {
      await act(async () => {
        statusBar.style.visibility = visibility;
        statusBar.style.position = position;
        await settleShellEffects();
      });
      expect(container.style.getPropertyValue("--codex-panel-status-bar-clearance")).toBe(clearance);
    }

    await act(async () => {
      unmountChatPanelShell(container);
    });
    statusBar.remove();
  });
});

function shellProps(store: ReturnType<typeof createChatSessionActor>) {
  return {
    sessionActor: store,
    setNewConversationEphemeral: vi.fn(),
    ...chatSharedSourcesFixture(),
    toolbarVisible: () => true,
    parts: shellParts(),
  };
}

function shellParts(options: { archiveExportEnabled?: () => boolean } = {}): ChatPanelShellParts {
  return {
    toolbar: {
      threadActivity: noThreadActivity,
      renameEditor: { drafts: signal(new Map()) },
      dependencies: {
        connection: {
          connected: () => false,
        },
        visibleThreadId: (_threads, threadId) => threadId,
        appServerContext: { vaultPath: "/vault", codexPath: "codex" },
        archiveExportEnabled: options.archiveExportEnabled ?? (() => true),
      },
      actions: toolbarActionsFixture(),
    },
    goal: {
      sendShortcut: () => "enter",
      actions: {
        saveObjective: async () => true,
        setStatus: async () => undefined,
        clear: async () => undefined,
        startEditing: () => undefined,
        updateObjectiveDraft: () => undefined,
        setObjectiveExpanded: () => undefined,
        closeEditor: () => undefined,
      },
    },
    threadStream: {
      context: threadStreamDependenciesFixture(),
      scrollPortBinding: noOpThreadStreamScrollPortBinding,
    },
    composer: {
      presenter: {
        renderState: (model) => composerPropsFixture({ draft: model.draft }),
      },
      actions: {
        submit: vi.fn(),
      },
    },
  };
}

function composer(container: HTMLElement): HTMLTextAreaElement {
  const input = container.querySelector<HTMLTextAreaElement>(".codex-panel__region--composer textarea");
  if (!input) throw new Error("Expected composer input.");
  return input;
}

const noOpThreadStreamScrollPortBinding: ThreadStreamScrollPortBinding = {
  mountScrollPort: () => () => undefined,
};

async function settleShellEffects(): Promise<void> {
  await Promise.resolve();
  await Promise.resolve();
  await new Promise<void>((resolve) => {
    setTimeout(resolve, 0);
  });
}
