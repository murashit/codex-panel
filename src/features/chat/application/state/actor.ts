import { createActor } from "xstate";
import type { ChatSessionSnapshot } from "./model";
import { sessionMachine } from "./session-machine";

export function createChatSessionActor(snapshot?: ChatSessionSnapshot) {
  return createActor(sessionMachine, snapshot ? { snapshot } : {}).start();
}
export type ChatSessionActor = ReturnType<typeof createChatSessionActor>;
export type ChatSessionSource = Pick<ChatSessionActor, "select">;

export function sessionReply<T>(fallback: T) {
  let value = fallback;
  let received = false;
  return {
    resolve: (result: T) => {
      received = true;
      value = result;
    },
    async afterDispatch<R>(run: (result: T) => R | Promise<R>): Promise<R> {
      if (!received) await Promise.resolve();
      return run(value);
    },
  };
}
