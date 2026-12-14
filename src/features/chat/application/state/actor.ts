import { createActor } from "xstate";
import type { SessionOperation } from "./events";
import type { ChatSessionSnapshot } from "./model";
import { sessionMachine } from "./session-machine";

export function createChatSessionActor(snapshot?: ChatSessionSnapshot) {
  return createActor(sessionMachine, snapshot ? { snapshot } : {}).start();
}
export type ChatSessionActor = ReturnType<typeof createChatSessionActor>;
export type ChatSessionSource = Pick<ChatSessionActor, "select">;

export function sessionReply<T>(fallback: T) {
  let value: T | undefined;
  return {
    resolve: (result: T) => {
      value = result;
    },
    get result() {
      return value ?? Promise.resolve().then(() => value ?? fallback);
    },
  };
}

export function requestOperation(actor: ChatSessionActor, event: SessionOperation) {
  const state = actor.getSnapshot();
  if (state.status !== "active" || !state.can(event)) return false;
  const reply = sessionReply(false);
  actor.send({ ...event, onAccepted: reply.resolve });
  return reply.result;
}
