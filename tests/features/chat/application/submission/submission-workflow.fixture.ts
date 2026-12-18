import { vi } from "vitest";
import { codexTextInput as textInput } from "../../../../../src/domain/input/input";
import type { EffectOutcome } from "../../../../../src/features/chat/application/effect-outcome";
import { submitComposer } from "../../../../../src/features/chat/application/submission/composer-submit-command";
import type { SubmissionHost } from "../../../../../src/features/chat/application/submission/submission-workflow";
import { ThreadTranscript } from "../../../../../src/features/chat/domain/thread-stream/transcript";
import { threadActivationFixture } from "../../support/thread-activation";
import { threadStartFixture } from "../../support/thread-start";
import { panelSlashHost } from "../slash-commands/panel-host.test-support";
import { submissionFixture } from "./submission.test-support";

export const completed = <T>(value: T): EffectOutcome<T> => ({ kind: "completed", value });

export const notStarted = <T>(): EffectOutcome<T> => ({ kind: "not-started" });

export function createHost(overrides: Partial<SubmissionHost> = {}, options: Parameters<typeof submissionFixture>[1] = {}) {
  const fixture = submissionFixture(overrides, options);
  return {
    ...fixture,
    host: {
      ...panelSlashHost(fixture.sessionActor),
      connectionAvailable: () => true,
      ...fixture.host,
      resolveFileReference: options.noteCandidateProvider?.resolveFileReference ?? (() => null),
      showLatest: vi.fn(),
    },
  };
}

export function sendWeb(host: ReturnType<typeof createHost>["host"]) {
  const input = host.composer;
  const text = "https://example.com/ summarize";
  input.setDraft(`/web ${text}`);
  const pending = { id: "", text };
  const sending = submitComposer({
    ...host,
    showLatest: () => {
      const reservation = host.sessionActor.getSnapshot().context.pendingSubmission;
      if (reservation) pending.id = reservation.id;
    },
    readWebUrl: async () => ({
      text,
      input: [
        ...textInput(text),
        {
          type: "additionalContext",
          key: "codex_panel_web_context",
          kind: "untrusted",
          value: "Web page context for the current user input:\nSource: https://example.com/\n\nReadable article",
        },
      ],
    }),
  });
  return { pending, sending };
}

export function setup(archiveSourceOnSend = true) {
  const { host, sessionActor, startTurn } = createHost();
  const publication = { attach: vi.fn(), finish: vi.fn() };
  const archiveSource = vi.fn().mockResolvedValue(true);
  const latestTurnId = vi.fn().mockResolvedValue("source-last");
  const notify = vi.fn();
  const forkThread = vi.fn().mockResolvedValue(completed(threadActivationFixture("forked", { canAcceptDirectInput: true })));
  const activation = {
    recordStartedThread: vi.fn(),
    hydrateCreatedFork: vi.fn().mockResolvedValue(undefined),
    onThreadActivated: vi.fn(),
  };
  host.startThread = threadStartFixture(sessionActor, { forkThread }, activation);
  host.forkReplacement = { beginPublication: () => publication, latestTurnId, archiveSource, notify };
  sessionActor.send({
    type: "panel.fork-draft-applied",
    preparation: {
      draft: {
        kind: "persistent",
        sourceThreadId: "source",
        initialPrompt: "edited prompt",
        boundary: { kind: "before-turn", turnId: "source-last" },
        ...(archiveSourceOnSend
          ? { replacement: { sourceThreadId: "source", sourceLatestTurnId: "source-last", saveMarkdown: false } }
          : {}),
      },
      runtime: sessionActor.getSnapshot().context.runtime,
      display: { history: new ThreadTranscript() },
    },
  });
  return { ...activation, host, sessionActor, startTurn, forkThread, archiveSource, latestTurnId, publication, notify };
}
