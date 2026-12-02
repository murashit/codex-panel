import { vi } from "vitest";
import { createLocalIdSource } from "../../../../../src/features/chat/application/local-id-source";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { SubmissionHost } from "../../../../../src/features/chat/application/submission/submission-workflow";
import { panelThreadFixture } from "../../../../support/panel-thread";
import { threadActivationFixture } from "../../../../support/thread-activation";

export function submissionFixture(overrides: Partial<SubmissionHost> = {}) {
  const sessionActor = overrides.sessionActor ?? createChatSessionActor();
  const startTurn = vi.fn().mockResolvedValue({ kind: "completed", value: { turnId: "turn" } });
  const steerTurn = vi.fn().mockResolvedValue({ kind: "completed", value: undefined });
  const interruptTurn = vi.fn().mockResolvedValue(true);
  const host: SubmissionHost = {
    forkReplacement: {
      beginPublication: () => ({ attach: vi.fn(), finish: vi.fn() }),
      latestTurnId: vi.fn().mockResolvedValue(null),
      archiveSource: vi.fn().mockResolvedValue(false),
      notify: vi.fn(),
    },
    sessionActor,
    ensureConnected: vi.fn().mockResolvedValue(true),
    turnPort: {
      startTurn,
      steerTurn,
      interruptTurn,
    },
    ensureRestoredThreadLoaded: vi.fn().mockResolvedValue(true),
    startThread: vi.fn().mockImplementation(async () => {
      sessionActor.send({ ...threadActivationFixture(panelThreadFixture({ id: "thread" })), type: "active-thread.created" });
      return { threadId: "thread", revision: sessionActor.getSnapshot().context.panelTargetRevision };
    }),
    applyPendingThreadSettings: vi.fn().mockResolvedValue(true),
    setStatus: vi.fn(),
    addSystemMessage: vi.fn(),
    ...overrides,
    localItemIds: overrides.localItemIds ?? createLocalIdSource(),
  };
  return { host, startTurn, sessionActor, steerTurn, interruptTurn };
}
