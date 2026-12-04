import type { Thread } from "../../../../src/domain/threads/model";
import type { ChatSessionActor } from "../../../../src/features/chat/application/state/actor";
import type { ActiveThreadResumedAction } from "../../../../src/features/chat/application/state/events";
import { sideChatDraft } from "../../../../src/features/chat/application/threads/fork-draft";
import type { ThreadStreamItem } from "../../../../src/features/chat/domain/thread-stream/items";
import { panelThreadFixture } from "../../../support/panel-thread";
import { threadActivationFixture } from "../../../support/thread-activation";
export function resumedThreadFixture(
  thread: Thread | string,
  fields: Partial<Omit<ActiveThreadResumedAction, "type" | "thread">> = {},
): ActiveThreadResumedAction {
  return {
    ...threadActivationFixture(typeof thread === "string" ? panelThreadFixture({ id: thread }) : thread),
    type: "active-thread.resumed",
    ...fields,
  };
}

export function openSideChatFixture(session: ChatSessionActor, threadId: string, items: readonly ThreadStreamItem[] = []): void {
  const preparation = sideChatDraft("source", "Source");
  session.send({ type: "panel.fork-draft-applied", preparation: { ...preparation, display: { ...preparation.display, items } } });
  session.send({ type: "active-thread.created", ...threadActivationFixture(panelThreadFixture({ id: threadId, ephemeral: true })) });
}

export function applyPersistentForkFixture(sessionActor: ChatSessionActor) {
  sessionActor.send({
    type: "panel.fork-draft-applied",
    preparation: {
      draft: { kind: "persistent", sourceThreadId: "source", boundary: { kind: "through-turn", turnId: "turn" } },
      runtime: sessionActor.getSnapshot().context.runtime,
      display: { items: [], turnDiffs: new Map() },
    },
  });
}
