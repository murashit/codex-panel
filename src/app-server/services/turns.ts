import type { TurnSteerRequest, TurnSubmission } from "../../domain/input/input";
import type { ClientResponseByMethod } from "../connection/client";
import { appServerTurnInputFromCodexInput } from "../protocol/request-input";
import type { AppServerRequestClient } from "./request-client";

export type AppServerSteerDispatch =
  | { readonly kind: "dispatched"; readonly completion: Promise<unknown> }
  | { readonly kind: "not-dispatched"; readonly error: unknown };

export function startTurn(client: AppServerRequestClient, request: TurnSubmission): Promise<ClientResponseByMethod["turn/start"]> {
  const { threadId, input, clientUserMessageId } = request;
  return client.request("turn/start", {
    threadId,
    clientUserMessageId,
    ...appServerTurnInputFromCodexInput(input, clientUserMessageId),
  });
}

export function steerTurn(client: AppServerRequestClient, request: TurnSteerRequest): AppServerSteerDispatch {
  const { threadId, turnId, input, clientUserMessageId } = request;
  try {
    return {
      kind: "dispatched",
      completion: client.request("turn/steer", {
        threadId,
        expectedTurnId: turnId,
        ...appServerTurnInputFromCodexInput(input, clientUserMessageId),
        clientUserMessageId,
      }),
    };
  } catch (error) {
    return { kind: "not-dispatched", error };
  }
}

export function interruptTurn(client: AppServerRequestClient, threadId: string, turnId: string): Promise<unknown> {
  return client.request("turn/interrupt", { threadId, turnId });
}
