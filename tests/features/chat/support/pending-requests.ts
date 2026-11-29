import { vi } from "vitest";
import type { ServerRequest } from "../../../../src/app-server/connection/rpc-messages";
import { createChatInboundHandler } from "../../../../src/features/chat/app-server/inbound/handler";
import { createLocalIdSource } from "../../../../src/features/chat/application/local-id-source";
import { type ChatSessionActor, createChatSessionActor } from "../../../../src/features/chat/application/state/actor";
import { createPendingRequestActions } from "../../../../src/features/chat/host/thread-stream/pending-request-actions";
import { sessionFixture, transitionSession } from "./state";

export function pendingRequestFixture(
  options: { sessionActor?: ChatSessionActor; composerHasFocus?: () => boolean; focusComposer?: () => void } = {},
) {
  const sessionActor =
    options.sessionActor ??
    createChatSessionActor(
      transitionSession(sessionFixture({ activeThread: { id: "thread-active" } }), {
        type: "turn.started",
        threadId: "thread-active",
        turnId: "turn-active",
      }),
    );
  const handler = createChatInboundHandler(
    sessionActor,
    {
      maybeNameThread: () => {},
      executeDynamicTool: () => ({ success: false, contentItems: [] }),
    },
    createLocalIdSource(),
  );
  const focusComposer = options.focusComposer ?? vi.fn();
  const pendingRequests = createPendingRequestActions({
    sessionActor,
    requests: handler.pendingRequests,
    composerHasFocus: options.composerHasFocus ?? (() => false),
    focusComposer,
  });
  return {
    sessionActor,
    handler,
    focusComposer,
    pendingRequests,
    receive: (request: ServerRequest) => {
      const responder = { respond: vi.fn(), reject: vi.fn() };
      handler.handleServerRequest(request, responder);
      return responder;
    },
  };
}
