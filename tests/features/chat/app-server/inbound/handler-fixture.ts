import type { ServerRequest } from "../../../../../src/app-server/connection/rpc-messages";
import {
  type ChatInboundHandler,
  type ChatInboundHandlerEffects,
  createChatInboundHandler,
} from "../../../../../src/features/chat/app-server/inbound/handler";
import { createLocalIdSource } from "../../../../../src/features/chat/application/local-id-source";
import { type ChatSessionActor, createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import type { ChatSessionSnapshot } from "../../../../../src/features/chat/application/state/model";
import { sessionFixture } from "../../support/state";

export type TestChatInboundHandler = Omit<ChatInboundHandler, "handleServerRequest"> & {
  handleServerRequest(request: ServerRequest): boolean;
  currentState(): ChatSessionSnapshot;
  sessionActor: ChatSessionActor;
};

export function handlerForState(
  state = sessionFixture(),
  actions: Partial<ChatInboundHandlerEffects> & {
    respondToServerRequest?: (id: string | number, result: unknown) => void;
    rejectServerRequest?: (id: string | number, code: number, message: string) => void;
  } = {},
): TestChatInboundHandler {
  const store = createChatSessionActor(state);
  const handler = createChatInboundHandler(
    store,
    {
      maybeNameThread: () => undefined,
      executeDynamicTool: () => {
        throw new Error("Unexpected dynamic tool call");
      },
      ...actions,
    },
    createLocalIdSource({ nowMs: () => 1, seed: "test" }),
  );
  return {
    ...handler,
    handleServerRequest: (request) =>
      handler.handleServerRequest(request, {
        respond: (result) => actions.respondToServerRequest?.(request.id, result),
        reject: (code, message) => actions.rejectServerRequest?.(request.id, code, message),
      }),
    currentState: () => store.getSnapshot(),
    sessionActor: store,
  };
}
