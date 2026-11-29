import { createActor } from "xstate";
import type { ChatSessionSnapshot } from "./model";
import { sessionMachine } from "./session-machine";

export function createChatSessionActor(snapshot?: ChatSessionSnapshot) {
  return createActor(sessionMachine, snapshot ? { snapshot } : {}).start();
}
export type ChatSessionActor = ReturnType<typeof createChatSessionActor>;
export type ChatSessionSource = Pick<ChatSessionActor, "select">;

// Actor.send drains its mailbox synchronously unless it is called from a subscriber.
// Capture the decision made for this event, even if another event replaces its owner.
export function sessionReply<T>(fallback: T) {
  let value = fallback;
  let received = false;
  return {
    resolve: (result: T) => {
      received = true;
      value = result;
    },
    get value() {
      return value;
    },
    async afterDispatch<R>(run: (result: T) => R | Promise<R>): Promise<R> {
      if (!received) await Promise.resolve();
      return run(value);
    },
  };
}
