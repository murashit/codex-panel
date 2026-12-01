// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import type { ModelMetadata } from "../../../../../src/domain/runtime/catalog";
import {
  type ChatRuntimeSettingsCommands,
  createChatRuntimeSettingsCommands,
  type RuntimeSettingsPort,
  type RuntimeSettingsUpdateResult,
} from "../../../../../src/features/chat/application/runtime/settings-commands";
import { runtimeSettingsForSession } from "../../../../../src/features/chat/application/runtime/snapshot";
import { executePanelSlashCommand } from "../../../../../src/features/chat/application/slash-commands/execute";
import type { RuntimeSlashCommandName } from "../../../../../src/features/chat/application/slash-commands/execute-runtime";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId, type ChatSessionSnapshot } from "../../../../../src/features/chat/application/state/model";
import { sideChatDraft } from "../../../../../src/features/chat/application/threads/fork-draft";
import {
  resetRuntimeIntentToConfig,
  setCollaborationModeIntent,
  setRuntimeIntentValue,
} from "../../../../../src/features/chat/domain/runtime/intent";
import { deferred } from "../../../../support/async";
import { modelMetadataFixture } from "../../../../support/model-metadata";
import { runtimeConfigFixture } from "../../../../support/runtime-config";
import { resumedThreadFixture } from "../../support/activation-event";
import { sessionFixture } from "../../support/state";
import { panelSlashHost } from "../slash-commands/panel-host.test-support";

describe("createChatRuntimeSettingsCommands", () => {
  it("does not publish Fast intent or send settings for an unsupported model", async () => {
    const store = createChatSessionActor(
      sessionFixture({
        activeThread: { id: "thread" },
        runtime: { active: { model: "no-fast", serviceTier: null } },
      }),
    );
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages, {
      runtimeConfig: runtimeConfigFixture({ model: "no-fast" }),
      availableModels: [modelMetadataFixture("no-fast")],
    });

    await commands.toggleFastMode();

    expect(port.updateThreadSettings).not.toHaveBeenCalled();
    expect(store.getSnapshot().context.runtime.pending.fastMode).toEqual({ kind: "unchanged" });
    expect(store.getSnapshot().context.runtime.active.serviceTier).toBeNull();
    expect(messages).toEqual([expect.stringContaining("unavailable")]);
  });

  it("does not confirm a notification superseded before its acknowledgement", async () => {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const ack = deferred<RuntimeSettingsUpdateResult>();
    const port = settingsPortFixture({ updateThreadSettings: vi.fn().mockReturnValue(ack.promise) });
    const commands = runtimeCommandsFixture(store, port, []);
    const update = commands.toggleAutoReview();
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenCalledOnce());
    applySettingsNotification(store, { approvalsReviewer: "auto_review" });
    applySettingsNotification(store, { approvalsReviewer: "user" });
    ack.resolve({ kind: "accepted" });
    await update;
    expect(store.getSnapshot().context.runtime.active.approvalsReviewer).toBe("user");
    expect(store.getSnapshot().context.runtime.pending.approvalsReviewer).toEqual({ kind: "set", value: "auto_review" });
  });

  it("rolls back rejected intent but preserves a newer choice made during the request", async () => {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    applySettingsNotification(store, { approvalsReviewer: "user" });
    const first = deferred<RuntimeSettingsUpdateResult>();
    const port = settingsPortFixture({
      updateThreadSettings: vi.fn().mockReturnValueOnce(first.promise).mockResolvedValue({ kind: "accepted" }),
    });
    const commands = runtimeCommandsFixture(store, port, []);
    const enabling = commands.toggleAutoReview();
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenCalledOnce());
    const disabling = commands.toggleAutoReview();
    first.resolve({ kind: "rejected", message: "Reviewer is not allowed." });
    await Promise.all([enabling, disabling]);
    expect(port.updateThreadSettings).toHaveBeenNthCalledWith(2, "thread", { approvalsReviewer: "user" });
    expect(store.getSnapshot().context.runtime.pending.approvalsReviewer.kind).toBe("unchanged");
  });

  it("uses an accepted same-value update before sending without a notification", async () => {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    applySettingsNotification(store, { approvalsReviewer: "user" });
    store.send({ type: "runtime.pending-intent-patched", patch: { approvalsReviewer: setRuntimeIntentValue("user") } });
    const port = settingsPortFixture();
    const commands = runtimeCommandsFixture(store, port, []);
    await expect(commands.applyPendingThreadSettings()).resolves.toBe(true);
    expect(port.updateThreadSettings).toHaveBeenCalledWith("thread", { approvalsReviewer: "user" });
    expect(store.getSnapshot().context.runtime.active.approvalsReviewer).toBe("user");
    expect(store.getSnapshot().context.runtime.pending.approvalsReviewer.kind).toBe("unchanged");
  });

  it.each(["panel.disposed", "connection.scoped-cleared", "connection.status-set"] as const)(
    "cancels settings confirmation on %s",
    async (type) => {
      const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
      const port = settingsPortFixture();
      const commands = runtimeCommandsFixture(store, port, [], {}, []);
      const request = commands.requestModel("gpt-new");
      await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenCalledOnce());
      store.send(
        type === "connection.status-set"
          ? { type, statusText: "Disconnected", phase: { kind: "disconnected", message: "Disconnected" } }
          : { type },
      );
      await expect(request).resolves.toBe(false);
    },
  );

  it("cancels even after notification when acknowledgement is pending and ignores its late failure", async () => {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const accepted = deferred<RuntimeSettingsUpdateResult>();
    const port = settingsPortFixture({ updateThreadSettings: vi.fn().mockImplementation(() => accepted.promise) });
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages, {}, []);
    const request = commands.requestModel("gpt-new");
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenCalledOnce());
    applySettingsNotification(store, { model: "gpt-new" });
    store.send({ type: "panel.disposed" });
    await expect(request).resolves.toBe(false);
    accepted.reject(new Error("late settings failure"));
    await accepted.promise.catch(() => undefined);
    expect(messages).toEqual([]);
  });

  it("preserves timed-out intent and rejects its late notification while a newer update waits", async () => {
    vi.useFakeTimers();
    try {
      const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
      const port = settingsPortFixture();
      const messages: string[] = [];
      const commands = runtimeCommandsFixture(store, port, messages);
      const old = commands.requestModel("model-B");
      await vi.advanceTimersByTimeAsync(10_000);
      await expect(old).resolves.toBe(false);
      expect(store.getSnapshot().context.runtime.active.model).toBeNull();
      expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "set", value: "model-B" });
      expect(vi.getTimerCount()).toBe(0);

      let resolved = false;
      const current = commands.requestModel("model-C").then((ok) => {
        resolved = true;
        return ok;
      });
      await vi.advanceTimersByTimeAsync(0);
      expect(port.updateThreadSettings).toHaveBeenNthCalledWith(2, "thread", { model: "model-C" });
      applySettingsNotification(store, { model: "model-B" });
      await vi.advanceTimersByTimeAsync(0);
      expect(resolved).toBe(false);
      expect(store.getSnapshot().context.runtime.active.model).toBe("model-B");
      expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "set", value: "model-C" });
      applySettingsNotification(store, { model: "model-C" });
      await expect(current).resolves.toBe(true);
      expect(store.getSnapshot().context.runtime.active.model).toBe("model-C");
      expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "unchanged" });
      expect(port.updateThreadSettings).toHaveBeenCalledTimes(2);
      expect(vi.getTimerCount()).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each(["persistent", "ephemeral"] as const)("requests and resets permission profiles in a %s thread", async (kind) => {
    const state = sessionFixture({
      activeThread: {
        id: "thread",
        lifetime:
          kind === "ephemeral" ? { kind, mode: "side-chat" as const, sourceThreadId: "source", sourceThreadTitle: "Source" } : { kind },
      },
      runtime: {
        active: {
          activePermissionProfile: { id: ":read-only", extends: null },
          sandboxPolicy: { type: "readOnly", networkAccess: false },
        },
      },
    });
    const store = createChatSessionActor(state);
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(
      store,
      port,
      messages,
      {
        runtimeConfig: runtimeConfigFixture({
          model: "gpt-5.5",
          startupPermissions: { approvalPolicy: null, sandboxPolicy: null, activePermissionProfile: { id: ":read-only", extends: null } },
        }),
      },
      [
        {
          activePermissionProfile: { id: ":workspace", extends: null },
          permissionProfileKnown: true,
          sandboxPolicy: null,
          sandboxPolicyKnown: true,
        },
        { activePermissionProfile: { id: ":read-only", extends: null }, permissionProfileKnown: true },
      ],
    );

    const slash = settingsSlashCommand(store, commands, messages);
    await slash("permissions", ":workspace");
    expect(store.getSnapshot().context.runtime.active).toMatchObject({
      activePermissionProfile: { id: ":workspace", extends: null },
      permissionProfileKnown: true,
      sandboxPolicy: null,
      sandboxPolicyKnown: true,
    });
    await slash("permissions", "default");

    expect(port.updateThreadSettings).toHaveBeenNthCalledWith(1, "thread", { permissions: ":workspace" });
    expect(port.updateThreadSettings).toHaveBeenNthCalledWith(2, "thread", { permissions: ":read-only" });
    expect(store.getSnapshot().context.runtime.pending.permissionProfile).toEqual({ kind: "unchanged" });
    expect(store.getSnapshot().context.runtime.active.activePermissionProfile).toEqual({ id: ":read-only", extends: null });
    expect(store.getSnapshot().context.runtime.active.permissionProfileKnown).toBe(true);
    expect(messages).toEqual([
      "Permission profile set to :workspace for subsequent turns.",
      "Permission profile reset to default for subsequent turns.",
    ]);
  });

  it.each([
    ["permissions", ":workspace", { permissions: ":workspace" }],
    ["model", "gpt-5.5", { model: "gpt-5.5" }],
    ["reasoning", "high", { effort: "high" }],
  ] as const)("reports the server rejection without confirming /%s %s", async (name, args, update) => {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const port = settingsPortFixture({ updateThreadSettings: vi.fn().mockResolvedValue({ kind: "rejected", message: "Not allowed." }) });
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages);
    await settingsSlashCommand(store, commands, messages)(name, args);
    expect(port.updateThreadSettings).toHaveBeenCalledExactlyOnceWith("thread", update);
    expect(messages).toEqual(["Codex did not accept the settings change: Not allowed."]);
  });

  it("blocks all thread setting changes for subagent threads", async () => {
    const state = sessionFixture({
      activeThread: {
        id: "child",
        provenance: {
          kind: "subagent",
          parentThreadId: "parent",
        },
      },
    });
    const store = createChatSessionActor(state);
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages);

    await expect(commands.requestModel("gpt-5.5")).resolves.toBe(false);
    await expect(commands.requestReasoningEffort("high")).resolves.toBe(false);
    await expect(commands.requestPermissionProfile(":workspace")).resolves.toBe(false);
    await expect(commands.setCollaborationMode("plan")).resolves.toBe(false);
    await commands.toggleFastMode();
    await commands.toggleAutoReview();

    expect(port.updateThreadSettings).not.toHaveBeenCalled();
    expect(messages).toHaveLength(6);
    expect(new Set(messages)).toEqual(new Set(["Thread settings are unavailable in agent threads."]));
  });

  it("reserves thread runtime settings when no thread is active", async () => {
    const store = createChatSessionActor();
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages);

    await expect(commands.requestModel("gpt-5.5")).resolves.toBe(true);
    await expect(commands.requestPermissionProfile(":workspace")).resolves.toBe(true);
    await expect(commands.requestReasoningEffort("high")).resolves.toBe(true);
    const slash = settingsSlashCommand(store, commands, messages);
    await expect(slash("fast")).resolves.toBeUndefined();
    await expect(slash("auto-review")).resolves.toBeUndefined();
    await expect(slash("plan", "Review the draft")).resolves.toEqual({ sendText: "Review the draft" });
    expect(store.getSnapshot().context.runtime.pending.collaborationMode).toEqual(setCollaborationModeIntent("plan"));
    await expect(slash("plan")).resolves.toBeUndefined();

    expect(port.updateThreadSettings).not.toHaveBeenCalled();
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "set", value: "gpt-5.5" });
    expect(store.getSnapshot().context.runtime.pending.permissionProfile).toEqual({ kind: "set", value: ":workspace" });
    expect(store.getSnapshot().context.runtime.pending.reasoningEffort).toEqual({ kind: "set", value: "high" });
    expect(store.getSnapshot().context.runtime.pending.fastMode).toEqual({ kind: "set", value: "enabled" });
    expect(store.getSnapshot().context.runtime.pending.approvalsReviewer).toEqual({ kind: "set", value: "auto_review" });
    expect(store.getSnapshot().context.runtime.pending.collaborationMode).toEqual(setCollaborationModeIntent("default"));
    expect(messages).toEqual([
      "Fast mode on for subsequent turns.",
      "Auto-review on for subsequent turns.",
      "Plan mode on for subsequent turns.",
      "Plan mode off for subsequent turns.",
    ]);
  });

  it("rejects an explicit reasoning effort that the selected model does not support", async () => {
    const store = createChatSessionActor();
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages, {
      runtimeConfig: runtimeConfigFixture({ model: "gpt-5.5" }),
      availableModels: [modelFixture("gpt-5.5", "fast", ["low", "medium"])],
    });

    await expect(commands.requestReasoningEffort("ultra")).resolves.toBe(false);

    expect(store.getSnapshot().context.runtime.pending.reasoningEffort).toEqual({ kind: "unchanged" });
    expect(port.updateThreadSettings).not.toHaveBeenCalled();
    expect(messages).toEqual(["Reasoning effort ultra is unavailable for gpt-5.5. Supported: low, medium."]);
  });

  it("normalizes a pending reasoning intent when changing models", async () => {
    const store = createChatSessionActor();
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages, {
      runtimeConfig: runtimeConfigFixture({ model: "gpt-5.5" }),
      availableModels: [modelFixture("gpt-5.5", "fast"), modelFixture("gpt-5.4-mini", "fast", ["low", "medium"])],
    });

    await expect(commands.requestReasoningEffort("high")).resolves.toBe(true);
    const pendingSnapshots: unknown[] = [];
    store.subscribe(() => {
      pendingSnapshots.push(store.getSnapshot().context.runtime.pending);
    });
    await expect(commands.requestModel("gpt-5.4-mini")).resolves.toBe(true);

    expect(pendingSnapshots).toEqual([
      expect.objectContaining({
        reasoningEffort: { kind: "set", value: "medium" },
        model: { kind: "set", value: "gpt-5.4-mini" },
      }),
    ]);
    expect(store.getSnapshot().context.runtime.pending.reasoningEffort).toEqual({ kind: "set", value: "medium" });
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "set", value: "gpt-5.4-mini" });
    expect(port.updateThreadSettings).not.toHaveBeenCalled();
    expect(messages).toEqual([]);
  });

  it.each(["request", "reset"] as const)("updates model and normalized effort atomically through %s", async (kind) => {
    const store = createChatSessionActor(
      sessionFixture({
        activeThread: { id: "thread" },
        runtime: { active: { model: "gpt-5.5", reasoningEffort: "high" } },
      }),
    );
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(
      store,
      port,
      messages,
      {
        runtimeConfig: runtimeConfigFixture({ model: kind === "reset" ? "gpt-5.4-mini" : "gpt-5.5", reasoningEffort: "high" }),
        availableModels: [modelFixture("gpt-5.5", "fast"), modelFixture("gpt-5.4-mini", "fast", ["low", "medium"])],
      },
      [{ model: "gpt-5.4-mini", reasoningEffort: "medium" }],
    );

    await expect(kind === "request" ? commands.requestModel("gpt-5.4-mini") : commands.resetModelToConfig()).resolves.toBe(true);

    expect(port.updateThreadSettings).toHaveBeenCalledWith("thread", { model: "gpt-5.4-mini", effort: "medium" });
    expect(store.getSnapshot().context.runtime.active.model).toBe("gpt-5.4-mini");
    expect(store.getSnapshot().context.runtime.active.reasoningEffort).toBe("medium");
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "unchanged" });
    expect(store.getSnapshot().context.runtime.pending.reasoningEffort).toEqual({ kind: "unchanged" });
    expect(messages).toEqual([]);
  });

  it.each([null, "low"] as const)(
    "preserves server effort or pending %s effort when the selected model exposes no reasoning efforts",
    async (pendingEffort) => {
      const store = createChatSessionActor(
        sessionFixture({
          activeThread: { id: "thread" },
          runtime: {
            active: { model: "gpt-5.5", reasoningEffort: "high" },
            ...(pendingEffort && { pending: { reasoningEffort: setRuntimeIntentValue(pendingEffort) } }),
          },
        }),
      );
      const port = settingsPortFixture();
      const commands = runtimeCommandsFixture(
        store,
        port,
        [],
        {
          runtimeConfig: runtimeConfigFixture({ model: "gpt-5.5", reasoningEffort: "high" }),
          availableModels: [
            modelFixture("gpt-5.5", "fast"),
            {
              ...modelFixture("non-reasoning-model", "fast"),
              supportedReasoningEfforts: [],
              defaultReasoningEffort: null,
            },
          ],
        },
        [{ model: "non-reasoning-model", reasoningEffort: pendingEffort ?? "high" }],
      );

      await expect(commands.requestModel("non-reasoning-model")).resolves.toBe(true);

      expect(port.updateThreadSettings).toHaveBeenCalledWith("thread", {
        model: "non-reasoning-model",
        ...(pendingEffort ? { effort: pendingEffort } : {}),
      });
      expect(store.getSnapshot().context.runtime.active.model).toBe("non-reasoning-model");
      expect(store.getSnapshot().context.runtime.active.reasoningEffort).toBe(pendingEffort ?? "high");
    },
  );

  it.each(["fast", "priority"])("confirms rapid Fast toggles with catalog tier %s above configured Fast", async (tier) => {
    const store = createChatSessionActor(
      sessionFixture({
        activeThread: { id: "thread" },
        runtime: { active: { model: "gpt-5.5", serviceTier: "priority", serviceTierKnown: true } },
        ui: { toolbarPanel: "status-panel" },
      }),
    );
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages, {
      runtimeConfig: runtimeConfigFixture({ model: "gpt-5.5", serviceTier: "fast" }),
      availableModels: [modelFixture("gpt-5.5", tier)],
    });

    const disabled = commands.toggleFastMode();
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenCalledWith("thread", { serviceTier: null }));
    expect(store.getSnapshot().context.runtime.active.serviceTier).toBe("priority");
    expect(store.getSnapshot().context.ui.toolbarPanel).toBe("status-panel");
    const enabled = commands.toggleFastMode();
    expect(port.updateThreadSettings).toHaveBeenCalledOnce();
    applySettingsNotification(store, { serviceTier: "default", serviceTierKnown: true });
    await disabled;
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenNthCalledWith(2, "thread", { serviceTier: tier }));
    expect(store.getSnapshot().context.runtime.active.serviceTier).toBe("default");
    applySettingsNotification(store, { serviceTier: "priority", serviceTierKnown: true });
    await enabled;

    expect(store.getSnapshot().context.runtime.active.serviceTier).toBe("priority");
    expect(store.getSnapshot().context.runtime.pending.fastMode).toEqual({ kind: "unchanged" });
    expect(store.getSnapshot().context.ui.toolbarPanel).toBeNull();
    const disabledAgain = commands.toggleFastMode();
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenNthCalledWith(3, "thread", { serviceTier: null }));
    applySettingsNotification(store, { serviceTier: "default", serviceTierKnown: true });
    await disabledAgain;
    expect(store.getSnapshot().context.runtime.active.serviceTier).toBe("default");
    await expect(commands.applyPendingThreadSettings()).resolves.toBe(true);
    expect(port.updateThreadSettings).toHaveBeenCalledTimes(3);
    expect(messages).toEqual(["Fast mode on for subsequent turns.", "Fast mode off for subsequent turns."]);
  });

  it("warns without reporting collaboration mode as applied when no effective model is available", async () => {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages, {
      runtimeConfig: runtimeConfigFixture({ model: null }),
      availableModels: [],
    });

    await expect(commands.setCollaborationMode("plan")).resolves.toBe(true);

    expect(port.updateThreadSettings).not.toHaveBeenCalled();
    expect(store.getSnapshot().context.runtime.pending.collaborationMode).toEqual(setCollaborationModeIntent("plan"));
    expect(store.getSnapshot().context.runtime.active.collaborationMode).toBeNull();
    expect(messages).toEqual(["Plan mode is selected, but No effective model is available. Sending without a mode override."]);
  });

  it("requests default collaboration mode for the next turn without applying thread settings", () => {
    const store = createChatSessionActor(
      sessionFixture({
        activeThread: { id: "thread" },
        runtime: { active: { collaborationMode: "plan" }, pending: { collaborationMode: setCollaborationModeIntent("plan") } },
      }),
    );
    const port = settingsPortFixture();
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages);

    commands.requestDefaultCollaborationModeForNextTurn();

    expect(port.updateThreadSettings).not.toHaveBeenCalled();
    expect(store.getSnapshot().context.runtime.pending.collaborationMode).toEqual(setCollaborationModeIntent("default"));
    expect(store.getSnapshot().context.runtime.active.collaborationMode).toBe("plan");
    expect(messages).toEqual([]);
  });

  it.each(["rejected", "unknown", "not-started"] as const)(
    "preserves toolbar state and retries only unconfirmed settings before send (%s)",
    async (kind) => {
      const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" }, ui: { toolbarPanel: "status-panel" } }));
      const updateThreadSettings = vi
        .fn()
        .mockResolvedValueOnce(kind === "rejected" ? { kind, message: "Not allowed." } : { kind })
        .mockResolvedValue({ kind: "accepted" });
      const port = settingsPortFixture({ updateThreadSettings });
      const messages: string[] = [];
      const commands = runtimeCommandsFixture(store, port, messages);

      await commands.toggleFastMode();

      expect(updateThreadSettings).toHaveBeenCalledExactlyOnceWith("thread", { serviceTier: "fast" });
      expect(store.getSnapshot().context.runtime.pending.fastMode).toEqual(
        kind === "rejected" ? { kind: "unchanged" } : { kind: "set", value: "enabled" },
      );
      expect(store.getSnapshot().context.runtime.active.serviceTierKnown).toBe(false);
      expect(store.getSnapshot().context.ui.toolbarPanel).toBe("status-panel");

      const sending = commands.applyPendingThreadSettings();
      await vi.waitFor(() => expect(updateThreadSettings).toHaveBeenCalledTimes(kind === "rejected" ? 1 : 2));
      if (kind !== "rejected") applySettingsNotification(store, { serviceTier: "fast", serviceTierKnown: true });
      await expect(sending).resolves.toBe(true);
      expect(updateThreadSettings).toHaveBeenCalledTimes(kind === "rejected" ? 1 : 2);
      expect(updateThreadSettings).toHaveBeenLastCalledWith("thread", { serviceTier: "fast" });
      expect(store.getSnapshot().context.runtime.pending.fastMode.kind).toBe("unchanged");
    },
  );

  it.each(["accepted", "failed"])("ignores a stale %s runtime update after returning to the same thread", async (outcome) => {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const ack = deferred<RuntimeSettingsUpdateResult>();
    const port = settingsPortFixture({ updateThreadSettings: vi.fn().mockReturnValueOnce(ack.promise) });
    const messages: string[] = [];
    const commands = runtimeCommandsFixture(store, port, messages);
    const request = commands.requestModel("gpt-5.5");
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenCalledWith("thread", { model: "gpt-5.5" }));

    store.send({ type: "active-thread.cleared" });
    store.send(resumedThreadFixture("thread"));
    store.send({ type: "runtime.pending-intent-patched", patch: { model: setRuntimeIntentValue("gpt-5.5") } });
    if (outcome === "failed") ack.reject(new Error("Old connection closed"));
    else ack.resolve({ kind: "accepted" });
    await expect(request).resolves.toBe(false);

    expect(activeThreadId(store.getSnapshot())).toBe("thread");
    expect(store.getSnapshot().context.runtime.active.model).toBeNull();
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "set", value: "gpt-5.5" });
    expect(messages).toEqual([]);
  });

  it.each([true, false])("carries normalized effort through consecutive models (first accepted=%s)", async (accepted) => {
    const store = createChatSessionActor(
      sessionFixture({
        activeThread: { id: "thread" },
        runtime: { active: { model: "gpt-5.5", reasoningEffort: "high" } },
      }),
    );
    const firstUpdate = deferred<RuntimeSettingsUpdateResult>();
    const secondUpdate = deferred<RuntimeSettingsUpdateResult>();
    const port = settingsPortFixture({
      updateThreadSettings: vi
        .fn()
        .mockImplementationOnce(() => firstUpdate.promise)
        .mockImplementationOnce(() => secondUpdate.promise),
    });
    const commands = runtimeCommandsFixture(
      store,
      port,
      [],
      {
        runtimeConfig: runtimeConfigFixture({ model: "gpt-5.5", reasoningEffort: "high" }),
        availableModels: [
          modelFixture("gpt-5.5", "fast"),
          modelFixture("gpt-mini", "fast", ["medium"]),
          modelFixture("gpt-next", "fast", ["medium"]),
        ],
      },
      [
        { model: "gpt-mini", reasoningEffort: "medium" },
        { model: "gpt-next", reasoningEffort: "medium" },
      ],
    );

    const firstRequest = commands.requestModel("gpt-mini");
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenNthCalledWith(1, "thread", { model: "gpt-mini", effort: "medium" }));
    const secondRequest = commands.requestModel("gpt-next");

    firstUpdate.resolve({ kind: accepted ? "accepted" : "not-started" });
    await expect(firstRequest).resolves.toBe(false);
    await vi.waitFor(() =>
      expect(port.updateThreadSettings).toHaveBeenNthCalledWith(2, "thread", {
        model: "gpt-next",
        ...(accepted ? {} : { effort: "medium" }),
      }),
    );
    expect(store.getSnapshot().context.runtime.active.model).toBe(accepted ? "gpt-mini" : "gpt-5.5");
    expect(store.getSnapshot().context.runtime.active.reasoningEffort).toBe(accepted ? "medium" : "high");
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "set", value: "gpt-next" });
    secondUpdate.resolve({ kind: "accepted" });

    await expect(secondRequest).resolves.toBe(true);
    expect(store.getSnapshot().context.runtime.active.model).toBe("gpt-next");
    expect(store.getSnapshot().context.runtime.active.reasoningEffort).toBe("medium");
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "unchanged" });
    expect(store.getSnapshot().context.runtime.pending.reasoningEffort).toEqual({ kind: "unchanged" });
  });

  it("commits the model anchor when effort changes during a normalized model update", async () => {
    const store = createChatSessionActor(
      sessionFixture({
        activeThread: { id: "thread" },
        runtime: { active: { model: "gpt-5.5", reasoningEffort: "high" } },
      }),
    );
    const modelUpdate = deferred<RuntimeSettingsUpdateResult>();
    const effortUpdate = deferred<RuntimeSettingsUpdateResult>();
    const port = settingsPortFixture({
      updateThreadSettings: vi
        .fn()
        .mockImplementationOnce(() => modelUpdate.promise)
        .mockImplementationOnce(() => effortUpdate.promise),
    });
    const commands = runtimeCommandsFixture(
      store,
      port,
      [],
      {
        runtimeConfig: runtimeConfigFixture({ model: "gpt-5.5", reasoningEffort: "high" }),
        availableModels: [modelFixture("gpt-5.5", "fast"), modelFixture("gpt-mini", "fast", ["low", "medium"])],
      },
      [{ model: "gpt-mini", reasoningEffort: "medium" }, { reasoningEffort: "low" }],
    );

    const modelRequest = commands.requestModel("gpt-mini");
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenNthCalledWith(1, "thread", { model: "gpt-mini", effort: "medium" }));
    const effortRequest = commands.requestReasoningEffort("low");
    modelUpdate.resolve({ kind: "accepted" });

    await expect(modelRequest).resolves.toBe(false);
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenNthCalledWith(2, "thread", { effort: "low" }));
    effortUpdate.resolve({ kind: "accepted" });

    await expect(effortRequest).resolves.toBe(true);
    expect(store.getSnapshot().context.runtime.active.model).toBe("gpt-mini");
    expect(store.getSnapshot().context.runtime.active.reasoningEffort).toBe("low");
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "unchanged" });
    expect(store.getSnapshot().context.runtime.pending.reasoningEffort).toEqual({ kind: "unchanged" });
  });

  it("settles newly requested settings inside its queued turn-submission command", async () => {
    const store = createChatSessionActor(sessionFixture({ activeThread: { id: "thread" } }));
    const firstUpdate = deferred<RuntimeSettingsUpdateResult>();
    const port = settingsPortFixture({
      updateThreadSettings: vi
        .fn()
        .mockImplementationOnce(() => firstUpdate.promise)
        .mockResolvedValueOnce({ kind: "accepted" }),
    });
    const commands = runtimeCommandsFixture(store, port, [], {}, [{ model: "gpt-old" }, { model: "gpt-new" }]);

    store.send({ type: "runtime.pending-intent-patched", patch: { model: { kind: "set", value: "gpt-old" } } });
    const settingsSettled = commands.applyPendingThreadSettings();
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenNthCalledWith(1, "thread", { model: "gpt-old" }));

    store.send({ type: "runtime.pending-intent-patched", patch: { model: { kind: "set", value: "gpt-new" } } });
    firstUpdate.resolve({ kind: "accepted" });

    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenNthCalledWith(2, "thread", { model: "gpt-new" }));
    await expect(settingsSettled).resolves.toBe(true);
    expect(store.getSnapshot().context.runtime.active.model).toBe("gpt-new");
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "unchanged" });
  });

  it.each(["effort", "plan"] as const)("waits for model notification before its dependent %s UI update", async (following) => {
    const store = createChatSessionActor(
      sessionFixture({
        activeThread: { id: "thread" },
        runtime: { active: { model: "gpt-old" } },
      }),
    );
    const port = settingsPortFixture();
    const commands = runtimeCommandsFixture(store, port, [], {
      availableModels: [modelFixture("gpt-old", "fast"), modelFixture("gpt-new", "fast")],
    });
    let completed = false;
    const model = commands.requestModel("gpt-new").then((ok) => {
      completed = true;
      return ok;
    });
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenCalledWith("thread", { model: "gpt-new" }));
    expect(completed).toBe(false);
    expect(store.getSnapshot().context.runtime.active.model).toBe("gpt-old");
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "set", value: "gpt-new" });
    const dependent = following === "effort" ? commands.requestReasoningEffortFromUi("high") : commands.toggleCollaborationMode();
    expect(port.updateThreadSettings).toHaveBeenCalledOnce();
    applySettingsNotification(store, { model: "gpt-new" });
    await expect(model).resolves.toBe(true);
    const update =
      following === "effort"
        ? { effort: "high" }
        : {
            collaborationMode: { mode: "plan", settings: { model: "gpt-new", reasoningEffort: null, developerInstructions: null } },
          };
    await vi.waitFor(() => expect(port.updateThreadSettings).toHaveBeenNthCalledWith(2, "thread", update));
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "unchanged" });
    expect(store.getSnapshot().context.runtime.active.model).toBe("gpt-new");
    applySettingsNotification(store, following === "effort" ? { reasoningEffort: "high" } : { collaborationMode: "plan" });
    await dependent;
    expect(store.getSnapshot().context.runtime.pending.reasoningEffort).toEqual({ kind: "unchanged" });
    expect(store.getSnapshot().context.runtime.pending.collaborationMode).toEqual({ kind: "unchanged" });
  });

  it("reconciles a failed model request together with its dependent Plan request", async () => {
    const store = createChatSessionActor(
      sessionFixture({
        activeThread: { id: "thread" },
        runtime: { active: { model: "gpt-old" } },
      }),
    );
    const port = settingsPortFixture({
      updateThreadSettings: vi.fn().mockResolvedValueOnce({ kind: "not-started" }).mockResolvedValueOnce({ kind: "accepted" }),
    });
    const commands = runtimeCommandsFixture(store, port, [], {}, [{ model: "gpt-new" }, { model: "gpt-new", collaborationMode: "plan" }]);
    await expect(commands.requestModel("gpt-new")).resolves.toBe(false);
    expect(store.getSnapshot().context.runtime.active.model).toBe("gpt-old");

    await expect(commands.setCollaborationMode("plan")).resolves.toBe(true);

    expect(port.updateThreadSettings).toHaveBeenNthCalledWith(2, "thread", {
      model: "gpt-new",
      collaborationMode: { mode: "plan", settings: { model: "gpt-new", reasoningEffort: null, developerInstructions: null } },
    });
    expect(store.getSnapshot().context.runtime.pending.model).toEqual({ kind: "unchanged" });
    expect(store.getSnapshot().context.runtime.pending.collaborationMode).toEqual({ kind: "unchanged" });
  });

  it.each([
    ["model", "model", "model", "Model reset to default for subsequent turns."],
    ["reasoning effort", "reasoning", "reasoningEffort", "Reasoning effort reset to default for subsequent turns."],
    ["permission profile", "permissions", "permissionProfile", "Permission profile reset to default for subsequent turns."],
  ] as const)(
    "handles unknown configured %s reset for active threads, fork drafts, and empty panels",
    async (label, command, field, confirmation) => {
      for (const target of ["active", "fork-draft", "empty"] as const) {
        const store = createChatSessionActor(target === "active" ? sessionFixture({ activeThread: { id: "thread" } }) : sessionFixture());
        if (target === "fork-draft") store.send({ type: "panel.fork-draft-applied", preparation: sideChatDraft("parent", "Parent") });
        store.send({ type: "runtime.pending-intent-patched", patch: { [field]: resetRuntimeIntentToConfig() } });
        const port = settingsPortFixture();
        const messages: string[] = [];
        const commands = runtimeCommandsFixture(store, port, messages, { runtimeConfig: runtimeConfigFixture() });
        await settingsSlashCommand(store, commands, messages)(command, "default");
        expect(store.getSnapshot().context.runtime.pending[field], target).toEqual(
          target === "empty" ? { kind: "unchanged" } : { kind: "resetToConfig" },
        );
        expect(port.updateThreadSettings, target).not.toHaveBeenCalled();
        expect(messages, target).toEqual(
          target === "empty"
            ? [confirmation]
            : [`Cannot reset ${label}: no configured value is available. Choose an explicit value or start a new thread.`],
        );
      }
    },
  );
});

function settingsSlashCommand(
  store: ReturnType<typeof createChatSessionActor>,
  runtimeSettings: ChatRuntimeSettingsCommands,
  messages: string[],
) {
  const host = panelSlashHost(store, { runtimeSettings, addSystemMessage: (text) => messages.push(text) });
  return (name: RuntimeSlashCommandName, args = "") => executePanelSlashCommand(host, name, args);
}

function runtimeCommandsFixture(
  store: ReturnType<typeof createChatSessionActor>,
  port: RuntimeSettingsPort,
  messages: string[],
  shared: RuntimeSnapshotFixtureShared = {},
  notifications: readonly Partial<ChatSessionSnapshot["context"]["runtime"]["active"]>[] = [],
): ChatRuntimeSettingsCommands {
  let notificationIndex = 0;
  return createChatRuntimeSettingsCommands({
    sessionActor: store,
    runtimeSettingsPort: {
      updateThreadSettings: async (threadId, update) => {
        const notification = notifications[notificationIndex++];
        const accepted = await port.updateThreadSettings(threadId, update);
        if (accepted.kind === "accepted" && notification) applySettingsNotification(store, notification);
        return accepted;
      },
    },
    runtimeSnapshotForState: (state) => runtimeSnapshotFixture(state, shared),
    collaborationModeLabel: () => "Plan",
    addSystemMessage: (text) => messages.push(text),
  });
}

function settingsPortFixture(overrides: Partial<RuntimeSettingsPort> = {}): RuntimeSettingsPort {
  return {
    updateThreadSettings: vi.fn().mockResolvedValue({ kind: "accepted" }),
    ...overrides,
  };
}

interface RuntimeSnapshotFixtureShared {
  runtimeConfig?: ReturnType<typeof runtimeConfigFixture>;
  availableModels?: readonly ModelMetadata[];
}

function runtimeSnapshotFixture(state: ChatSessionSnapshot, shared: RuntimeSnapshotFixtureShared = {}) {
  return runtimeSettingsForSession(state, {
    runtimeConfigSnapshot: () => shared.runtimeConfig ?? runtimeConfigFixture({ model: "gpt-5.5" }),
    modelsSnapshot: () => shared.availableModels ?? [modelFixture("gpt-5.5", "fast")],
  });
}

function modelFixture(model: string, fastTierId: string, efforts: readonly string[] = ["low", "medium", "high"]): ModelMetadata {
  return modelMetadataFixture(model, {
    supportedReasoningEfforts: efforts.map((reasoningEffort) => ({ reasoningEffort, description: "" })),
    defaultReasoningEffort: "medium",
    serviceTiers: [{ id: fastTierId, name: "Fast" }],
  });
}

function applySettingsNotification(
  store: ReturnType<typeof createChatSessionActor>,
  patch: Partial<ChatSessionSnapshot["context"]["runtime"]["active"]>,
): void {
  const active = { ...store.getSnapshot().context.runtime.active, ...patch };
  store.send({ type: "active-thread.settings-applied", ...active, collaborationMode: active.collaborationMode ?? "default" });
}
