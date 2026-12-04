import { describe, expect, it, vi } from "vitest";
import type { ThreadActivationSnapshot } from "../../../../../src/domain/threads/model";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import { runtimeSettingsForSession } from "../../../../../src/features/chat/application/runtime/snapshot";
import { executePanelSlashCommand } from "../../../../../src/features/chat/application/slash-commands/execute";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { activeThreadId } from "../../../../../src/features/chat/application/state/model";
import {
  createThreadCommands,
  type ThreadCommandEffects,
  type ThreadCommandsHost,
} from "../../../../../src/features/chat/application/threads/thread-commands";
import { createThreadStartCommand } from "../../../../../src/features/chat/application/threads/thread-start-command";
import { resolveRuntimeControls } from "../../../../../src/features/chat/domain/runtime/resolution";
import { pendingRuntimeSettingsPatch } from "../../../../../src/features/chat/domain/runtime/thread-settings-patch";
import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";
import { ThreadTranscript } from "../../../../../src/features/chat/domain/thread-stream/transcript";
import { deferred, waitForAsyncWork } from "../../../../support/async";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { runtimeConfigFromAppServerFixture } from "../../../../support/runtime-config";
import { resumedThreadFixture } from "../../support/activation-event";
import { createInput } from "../../support/composer-input-fixture";
import { assistantDialogueFixture, userDialogueFixture } from "../../support/dialogue";
import { sessionFixture } from "../../support/state";
import { threadActivationFixture } from "../../support/thread-activation";
import { taskProgressFixture as taskProgress, withStableItems } from "../../support/thread-stream";
import { transcriptFromItems } from "../../support/transcript";
import { panelSlashHost } from "../slash-commands/panel-host.test-support";

describe("thread management commands", () => {
  it("does not compact an old panel target after connection completes", async () => {
    const connection = deferred<boolean>();
    const host = hostMock({
      items: [],
      activeThread: { id: "source" },
    });
    host.ensureConnected.mockReturnValue(connection.promise);
    const compacting = createThreadCommands(host).compactThread("source");
    await waitForAsyncWork(() => expect(host.ensureConnected).toHaveBeenCalledOnce());

    host.sessionActor.send(resumedThreadFixture("other"));
    connection.resolve(true);
    await compacting;

    expect(host.effects.compactThread).not.toHaveBeenCalled();
    expect(activeThreadId(host.sessionActor.getSnapshot())).toBe("other");
  });

  it.each(["persistent", "ephemeral"] as const)("requests %s thread compaction and reports the shared status", async (lifetime) => {
    const host = hostMock({
      items: [],
      activeThread: {
        id: "source",
        ...(lifetime === "ephemeral"
          ? {
              lifetime: { kind: "ephemeral", mode: "side-chat", sourceThreadId: "parent", sourceThreadTitle: "Parent" },
            }
          : {}),
      },
    });
    const controller = createThreadCommands(host);

    await controller.compactThread("source");

    expect(host.effects.compactThread).toHaveBeenCalledWith("source");
    expect(host.addSystemMessage).toHaveBeenCalledWith("Compaction requested.");
    expect(host.setStatus).toHaveBeenCalledWith("Compaction requested.");
  });

  it("reports compacting without an active thread", async () => {
    const host = hostMock({ items: [] });
    const controller = createThreadCommands(host);

    await controller.compactActiveThread();

    expect(host.addSystemMessage).toHaveBeenCalledWith("No active thread to compact.");
    expect(host.effects.compactThread).not.toHaveBeenCalled();
  });

  it("does not report compaction completion after the panel switches threads", async () => {
    const compact = deferred<EffectOutcome<void>>();
    const host = hostMock({ items: [] });
    host.effects.compactThread.mockReturnValue(compact.promise);
    host.sessionActor.send(resumedThreadFixture("source"));
    const controller = createThreadCommands(host);

    const pendingCompact = controller.compactThread("source");
    await waitForAsyncWork(() => {
      expect(host.effects.compactThread).toHaveBeenCalledWith("source");
    });
    host.sessionActor.send(resumedThreadFixture("other"));
    compact.resolve(completed(undefined));
    await pendingCompact;

    expect(host.addSystemMessage).not.toHaveBeenCalled();
    expect(host.setStatus).not.toHaveBeenCalled();
  });

  it("does not report compaction completion when the method rejects the mutation", async () => {
    const host = hostMock({ items: [] });
    host.effects.compactThread.mockResolvedValue({ kind: "not-started" });
    const controller = createThreadCommands(host);

    await controller.compactThread("source");

    expect(host.effects.compactThread).toHaveBeenCalledWith("source");
    expect(host.addSystemMessage).not.toHaveBeenCalled();
    expect(host.setStatus).not.toHaveBeenCalled();
  });

  it("prepares a fork at the current latest turn without connecting or mutating server state", async () => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source", name: "Source title" } });
    await createThreadCommands(host).forkThread("source");
    expect(host.openForkDraft).toHaveBeenCalledExactlyOnceWith(
      {
        draft: {
          kind: "persistent",
          sourceThreadId: "source",
          boundary: { kind: "through-turn", turnId: "turn-3" },
        },
        runtime: expect.objectContaining({ active: host.sessionActor.getSnapshot().context.runtime.active }),
        display: { history: transcriptFromItems(turnItems()), turnDiffs: new Map(), historyCursor: null },
      },
      true,
    );
    expect(host.ensureConnected).not.toHaveBeenCalled();
    expect(host.mutations.archiveThread).not.toHaveBeenCalled();
    expect(activeThreadId(host.sessionActor.getSnapshot())).toBe("source");
  });

  it("keeps only the selected turn prefix and its display metadata", async () => {
    const items = [...turnItems().slice(0, 2), taskProgress("turn-1"), ...turnItems().slice(2)];
    const host = hostMock({ items, activeThread: { id: "source" } });
    host.sessionActor.send({ type: "thread-stream.turn-diff-updated", turnId: "turn-1", diff: "diff one" });
    host.sessionActor.send({ type: "thread-stream.turn-diff-updated", turnId: "turn-2", diff: "diff two" });
    await createThreadCommands(host).forkThreadFromTurn("source", "turn-1", false);
    expect(host.openForkDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: expect.objectContaining({ boundary: { kind: "through-turn", turnId: "turn-1" } }),
        display: {
          history: transcriptFromItems(items.slice(0, 3)),
          turnDiffs: new Map([["turn-1", "diff one"]]),
          historyCursor: null,
        },
      }),
      true,
    );
  });

  it("prepares fork-and-archive in the current panel without archiving its source", async () => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source" } });
    await createThreadCommands(host).forkThreadFromTurn("source", "turn-2", true);
    expect(host.openForkDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: expect.objectContaining({
          sourceThreadId: "source",
          replacement: { sourceThreadId: "source", sourceLatestTurnId: "turn-3", saveMarkdown: true },
        }),
      }),
      false,
    );
    expect(host.sessionActor.getSnapshot().matches({ display: "fork-draft" })).toBe(true);
    expect(host.mutations.archiveThread).not.toHaveBeenCalled();
  });

  it.each([
    { case: "an empty stream", items: [], turnId: null },
    { case: "a missing turn in the loaded stream", items: turnItems(), turnId: "missing" },
  ])("does not create a draft without a valid loaded boundary in $case", async ({ items, turnId }) => {
    const host = hostMock({ items, activeThread: { id: "source" } });
    await createThreadCommands(host).forkThreadFromTurn("source", turnId, false);
    expect(host.openForkDraft).not.toHaveBeenCalled();
    expect(host.addSystemMessage).toHaveBeenCalledWith("Could not find a completed turn to fork.");
  });

  it("does not fork a thread other than the panel source", async () => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source" } });
    await createThreadCommands(host).forkThread("other");
    expect(host.openForkDraft).not.toHaveBeenCalled();
    expect(host.addSystemMessage).toHaveBeenCalledWith("Open the source thread before forking it.");
  });

  it.each(["forkThread", "rollbackThread"] as const)("blocks %s for ephemeral side chats", async (method) => {
    const host = hostMock({
      items: turnItems(),
      activeThread: {
        id: "side",
        lifetime: { kind: "ephemeral", mode: "side-chat", sourceThreadId: "source", sourceThreadTitle: "Source" },
      },
    });
    await createThreadCommands(host)[method]("side");
    expect(host.openForkDraft).not.toHaveBeenCalled();
    expect(host.addSystemMessage).toHaveBeenCalledWith(
      method === "forkThread" ? "Side chats cannot be forked." : "Side chats cannot be rolled back.",
    );
  });

  it("allows a subagent fork but rejects subagent rollback", async () => {
    const host = hostMock({
      items: turnItems(),
      activeThread: {
        id: "agent",
        provenance: {
          kind: "subagent",
          parentThreadId: "parent",
        },
      },
    });
    await createThreadCommands(host).forkThread("agent");
    expect(host.openForkDraft).toHaveBeenCalledOnce();
    host.openForkDraft.mockClear();
    await createThreadCommands(host).rollbackThread("agent");
    expect(host.openForkDraft).not.toHaveBeenCalled();
    expect(host.addSystemMessage).toHaveBeenCalledWith("Agent threads cannot be rolled back.");
  });

  it.each(["forkThread", "rollbackThread"] as const)("blocks %s while a turn is busy", async (method) => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source" } });
    host.sessionActor.send({ type: "turn.started", threadId: "source", turnId: "running" });
    await createThreadCommands(host)[method]("source");
    expect(host.openForkDraft).not.toHaveBeenCalled();
    expect(host.addSystemMessage).toHaveBeenCalled();
  });

  it("rolls back locally before the latest turn and restores its prompt", async () => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source" } });
    await createThreadCommands(host).rollbackThread("source");
    expect(host.openForkDraft).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: expect.objectContaining({
          boundary: { kind: "before-turn", turnId: "turn-3" },
          replacement: { sourceThreadId: "source", sourceLatestTurnId: "turn-3", saveMarkdown: false },
          initialPrompt: "three",
        }),
        display: { history: transcriptFromItems(turnItems().slice(0, 4)), turnDiffs: new Map(), historyCursor: null },
      }),
      false,
    );
    expect(host.ensureConnected).not.toHaveBeenCalled();
    expect(host.mutations.archiveThread).not.toHaveBeenCalled();
  });

  it("flattens repeated rollbacks onto the original source and its original latest turn", async () => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source" } });
    const commands = createThreadCommands(host);
    await commands.rollbackThread("source");
    await commands.rollbackThread("source");
    expect(host.openForkDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        draft: expect.objectContaining({
          sourceThreadId: "source",
          replacement: { sourceThreadId: "source", sourceLatestTurnId: "turn-3", saveMarkdown: false },
          boundary: { kind: "before-turn", turnId: "turn-2" },
          initialPrompt: "two",
        }),
        display: { history: transcriptFromItems(turnItems().slice(0, 2)), turnDiffs: new Map(), historyCursor: null },
      }),
      false,
    );
    expect(host.mutations.archiveThread).not.toHaveBeenCalled();
  });

  it("does not turn an independent draft into a source replacement when rolling back", async () => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source" } });
    const commands = createThreadCommands(host);
    await commands.forkThread("source");
    const preparation = host.openForkDraft.mock.calls[0]?.[0];
    if (!preparation) throw new Error("Fork draft was not opened");
    host.sessionActor.send({ type: "panel.fork-draft-applied", preparation });
    await commands.rollbackThread("source");
    expect(host.openForkDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        draft: {
          kind: "persistent",
          sourceThreadId: "source",
          boundary: { kind: "before-turn", turnId: "turn-3" },
          initialPrompt: "three",
        },
      }),
      false,
    );
  });

  it("retains the displayed prefix when forking an unsubmitted rollback", async () => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source" } });
    const commands = createThreadCommands(host);
    await commands.rollbackThread("source");
    await commands.forkThread("source");
    expect(host.openForkDraft).toHaveBeenLastCalledWith(
      expect.objectContaining({
        draft: expect.objectContaining({
          sourceThreadId: "source",
          boundary: { kind: "before-turn", turnId: "turn-3" },
        }),
        display: { history: transcriptFromItems(turnItems().slice(0, 4)), turnDiffs: new Map(), historyCursor: null },
      }),
      true,
    );
  });

  it("rolls back the first turn to an empty local prefix", async () => {
    const host = hostMock({ items: turnItems().slice(0, 2), activeThread: { id: "source" } });
    await createThreadCommands(host).rollbackThread("source");
    expect(host.openForkDraft).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        draft: expect.objectContaining({ boundary: { kind: "before-turn", turnId: "turn-1" }, initialPrompt: "one" }),
        display: { history: new ThreadTranscript(), turnDiffs: new Map(), historyCursor: null },
      }),
      false,
    );
    await createThreadCommands(host).rollbackThread("source");
    expect(host.openForkDraft).toHaveBeenCalledOnce();
    expect(host.addSystemMessage).toHaveBeenCalledWith("No completed turn to roll back.");
  });

  it.each([
    { serviceTier: "flex", intent: "unchanged" },
    { serviceTier: "priority", intent: "unchanged" },
    { serviceTier: null, intent: "unchanged" },
    { serviceTier: "flex", intent: "set" },
    { serviceTier: "priority", intent: "reset" },
  ])("preserves inherited runtime through preparation and creation without resending it (%j)", async ({ serviceTier, intent }) => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source" } });
    const activation: ThreadActivationSnapshot = threadActivationFixture(panelThreadFixture({ id: "source" }), {
      canAcceptDirectInput: true,
      approvalPolicy: "never",
      sandboxPolicy: { type: "readOnly", networkAccess: false },
      model: "gpt-5.6",
      serviceTier,
      approvalsReviewer: "auto_review",
    });
    host.sessionActor.send({ type: "active-thread.resumed", ...activation, history: transcriptFromItems(turnItems()) });
    host.sessionActor.send({ type: "active-thread.settings-applied", ...activation, collaborationMode: "plan" });
    if (intent !== "unchanged")
      host.sessionActor.send({
        type: "runtime.pending-intent-patched",
        patch:
          intent === "reset"
            ? {
                model: { kind: "resetToConfig" },
                permissionProfile: { kind: "resetToConfig" },
              }
            : {
                model: { kind: "set", value: "chosen-model" },
                fastMode: { kind: "set", value: "disabled" },
                collaborationMode: { kind: "set", value: "default" },
              },
      });
    const config = runtimeConfigFromAppServerFixture({
      model: "configured-model",
      model_reasoning_effort: "high",
      default_permissions: ":workspace",
      approval_policy: "on-request",
      service_tier: "flex",
    });
    const shared = { runtimeConfigSnapshot: () => config, modelsSnapshot: () => [] };
    const snapshot = () => runtimeSettingsForSession(host.sessionActor.getSnapshot(), shared);
    const source = resolveRuntimeControls(snapshot(), config);
    await createThreadCommands(host).rollbackThread("source");
    const draft = resolveRuntimeControls(snapshot(), config);
    for (const field of [
      "model",
      "reasoningEffort",
      "serviceTier",
      "permissionProfile",
      "sandboxPolicy",
      "approvalPolicy",
      "approvalsReviewer",
    ] as const) {
      expect(draft[field]).toEqual(source[field]);
    }
    const forkThread = vi.fn(async () => completed({ ...activation, model: "server-model", thread: panelThreadFixture({ id: "child" }) }));
    const starter = createThreadStartCommand({
      withThreadActivation: async (operation) => operation(),
      sessionActor: host.sessionActor,
      effects: { forkSideChat: vi.fn(), forkThread, startThread: vi.fn() },
      runtimeSnapshotForState: (state) => runtimeSettingsForSession(state, shared),
      recordStartedThread: vi.fn(),
      hydrateCreatedFork: vi.fn(),
      onThreadActivated: vi.fn(),
    });
    await starter("edited prompt");
    expect(host.sessionActor.getSnapshot().context.runtime.active.model).toBe("server-model");
    expect(forkThread).toHaveBeenCalledWith(
      "source",
      expect.objectContaining({
        position: { kind: "before-turn", turnId: "turn-3" },
        deferGoalContinuation: true,
        runtime: expect.objectContaining({
          model: "gpt-5.6",
          reasoningEffort: null,
          serviceTier,
          approvalPolicy: "never",
          approvalsReviewer: "auto_review",
          sandboxPolicy: activation.sandboxPolicy,
        }),
      }),
    );
    expect(pendingRuntimeSettingsPatch(snapshot(), config).update).toEqual({
      ...(intent === "set"
        ? { model: "chosen-model", serviceTier: null }
        : intent === "reset"
          ? { model: "configured-model", permissions: ":workspace" }
          : {}),
      collaborationMode: {
        mode: intent === "set" ? "default" : "plan",
        settings: {
          model: intent === "set" ? "chosen-model" : intent === "reset" ? "configured-model" : "server-model",
          reasoningEffort: "high",
          developerInstructions: null,
        },
      },
    });
  });

  it.each(["applied", "failed"] as const)("preserves the next composer draft when /rollback is %s", async (outcome) => {
    const host = hostMock({ items: turnItems(), activeThread: { id: "source" } });
    const { input } = createInput({ sessionActor: host.sessionActor });
    input.setDraft("/rollback");
    const claim = await input.claimSubmission();
    if (!claim) throw new Error("Expected rollback to claim its input");
    input.setDraft("Next message");
    if (outcome === "failed") host.openForkDraft.mockRejectedValue(new Error("Panel unavailable"));
    const slash = panelSlashHost(host.sessionActor, { threadCommands: createThreadCommands(host) });

    await executePanelSlashCommand(slash, "rollback", "", claim.inputSnapshot, claim);
    claim.settle("accepted");

    expect(input.draft).toBe(outcome === "applied" ? "three\n\nNext message" : "Next message");
    expect(host.sessionActor.getSnapshot().matches({ display: outcome === "failed" ? "active" : "fork-draft" })).toBe(true);
    expect(vi.mocked(slash.addSystemMessage).mock.calls).toEqual(outcome === "failed" ? [["Panel unavailable"]] : []);
    expect(host.mutations.archiveThread).not.toHaveBeenCalled();
  });
});

function turnItems(): ThreadStreamItem[] {
  return ["one", "two", "three"].flatMap((text, index) => {
    const number = index + 1;
    const turnId = `turn-${number}`;
    return [userDialogueFixture(`u${number}`, text, { turnId }), assistantDialogueFixture(`a${number}`, `${text} answer`, { turnId })];
  });
}

function hostMock({
  items,
  activeThread,
}: {
  items: ThreadStreamItem[];
  activeThread?: NonNullable<Parameters<typeof sessionFixture>[0]>["activeThread"];
}) {
  const sessionActor = createChatSessionActor(withStableItems(sessionFixture(activeThread ? { activeThread } : undefined), items));
  return {
    sessionActor,
    effects: { compactThread: vi.fn<ThreadCommandEffects["compactThread"]>().mockResolvedValue(completed(undefined)) },
    mutations: {
      archiveThread: vi.fn<ThreadCommandsHost["mutations"]["archiveThread"]>().mockResolvedValue(true),
      renameThread: vi.fn<ThreadCommandsHost["mutations"]["renameThread"]>().mockResolvedValue(undefined),
      setThreadPinned: vi.fn<ThreadCommandsHost["mutations"]["setThreadPinned"]>().mockResolvedValue(undefined),
    },
    ensureConnected: vi.fn<ThreadCommandsHost["ensureConnected"]>().mockResolvedValue(true),
    addSystemMessage: vi.fn(),
    setStatus: vi.fn(),
    openForkDraft: vi.fn<ThreadCommandsHost["openForkDraft"]>().mockImplementation(async (preparation, inNewPanel) => {
      if (!inNewPanel) sessionActor.send({ type: "panel.fork-draft-applied", preparation });
    }),
  } satisfies ThreadCommandsHost;
}
function completed<T>(value: T): EffectOutcome<T> {
  return { kind: "completed", value };
}
