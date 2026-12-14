import type { Thread } from "../../../../src/domain/threads/model";
import type { ChatSessionActor } from "../../../../src/features/chat/application/state/actor";
import type { ActiveThreadResumedAction } from "../../../../src/features/chat/application/state/events";
import type { ChatSessionSnapshot } from "../../../../src/features/chat/application/state/model";
import { sideChatDraft } from "../../../../src/features/chat/application/threads/fork-draft";
import type { ThreadStreamItem } from "../../../../src/features/chat/domain/thread-stream/items";
import { ThreadTranscript } from "../../../../src/features/chat/domain/thread-stream/transcript";
import { panelThreadFixture } from "../../../support/panel-thread";
import { transitionSession } from "./state";
import { threadActivationFixture } from "./thread-activation";
import { transcriptFromItems } from "./transcript";

type ResumeFields = Partial<Omit<ActiveThreadResumedAction, "type" | "resumeId" | "revision" | "thread">>;

export function resumeEvents(state: ChatSessionSnapshot, thread: Thread | string, fields?: ResumeFields) {
  const data = threadActivationFixture(thread);
  const threadId = data.thread.id;
  const revision = state.context.panelTargetRevision;
  const attempt = { id: Symbol(threadId), threadId, open: async () => true, reply: () => {} };
  return [
    { type: "resume.requested", intent: "select", revision, attempt },
    { ...data, ...fields, type: "active-thread.resumed", revision, resumeId: attempt.id },
  ] as const;
}

export function resumeState(state: ChatSessionSnapshot, thread: string, fields?: ResumeFields) {
  return resumeEvents(state, thread, fields).reduce(transitionSession, state);
}

export function resumeSession(session: ChatSessionActor, thread: Thread | string = "thread", fields?: ResumeFields) {
  for (const event of resumeEvents(session.getSnapshot(), thread, fields)) session.send(event);
}

export function createSessionThread(session: ChatSessionActor, thread: Thread | string = "thread") {
  const revision = session.getSnapshot().context.panelTargetRevision;
  session.send({ type: "creation.requested", revision });
  session.send({ ...threadActivationFixture(thread), type: "active-thread.created", revision });
}

export function reopenWhen(session: ChatSessionActor, thread: string, when: (snapshot: ChatSessionSnapshot) => boolean) {
  const trigger = session.subscribe((snapshot) => {
    if (!when(snapshot)) return;
    trigger.unsubscribe();
    const cleared = session.subscribe((next) => {
      if (!next.matches({ display: "empty" })) return;
      cleared.unsubscribe();
      resumeSession(session, thread);
    });
    session.send({ type: "active-thread.cleared" });
  });
}

export function openSideChatFixture(session: ChatSessionActor, threadId: string, items: readonly ThreadStreamItem[] = []): void {
  const preparation = sideChatDraft("source", "Source");
  session.send({
    type: "panel.fork-draft-applied",
    preparation: { ...preparation, display: { ...preparation.display, history: transcriptFromItems(items) } },
  });
  createSessionThread(session, panelThreadFixture({ id: threadId, ephemeral: true }));
}

export function applyPersistentForkFixture(sessionActor: ChatSessionActor) {
  sessionActor.send({
    type: "panel.fork-draft-applied",
    preparation: {
      draft: { kind: "persistent", sourceThreadId: "source", boundary: { kind: "through-turn", turnId: "turn" } },
      runtime: sessionActor.getSnapshot().context.runtime,
      display: { history: new ThreadTranscript() },
    },
  });
}
