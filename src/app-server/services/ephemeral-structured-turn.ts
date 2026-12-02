import { type ActorRefFrom, assign, createActor, fromPromise, setup, toPromise } from "xstate";
import { isObjectValue } from "../../domain/objects/object-value";
import { AppServerClient, type AppServerClientHandlers } from "../connection/client";
import { codexPanelAppServerInitializeParams } from "../connection/client-profile";
import type { ClientRequestParams, ServerNotification } from "../connection/rpc-messages";
import { lastAgentMessageText, type TurnRecord } from "../protocol/turn";
import type { AppServerRequestClient } from "./request-client";
import { type RuntimeOverride, type RuntimeOverrideSettings, validatedRuntimeOverrideForClient } from "./runtime-overrides";
import { startEphemeralThread } from "./threads";

type StructuredTurnOutputSchema = NonNullable<ClientRequestParams<"turn/start">["outputSchema"]>;

type StructuredTurnProgressEvent = { type: "agent-message-delta"; delta: string } | { type: "reasoning-activity" };

export interface EphemeralStructuredTurnClient {
  request: AppServerRequestClient["request"];
  connect(): Promise<unknown>;
  disconnect(): void;
}

type EphemeralStructuredTurnClientFactory = (
  codexPath: string,
  cwd: string,
  handlers: AppServerClientHandlers,
) => EphemeralStructuredTurnClient;

interface RunEphemeralStructuredTurnOptions {
  codexPath: string;
  cwd: string;
  serviceName: string;
  developerInstructions: string;
  prompt: string;
  outputSchema: StructuredTurnOutputSchema;
  timeoutMs: number;
  serverRequestRejectionMessage: string;
  exitedMessage: string;
  timedOutMessage: string;
  abortMessage?: string;
  runtimeSettings: RuntimeOverrideSettings;
  signal?: AbortSignal | undefined;
  onProgress?: (event: StructuredTurnProgressEvent) => void;
}

export type EphemeralStructuredTurnRunner = (
  options: Omit<RunEphemeralStructuredTurnOptions, "codexPath" | "cwd">,
) => Promise<string | null>;

export async function runEphemeralStructuredTurn(
  options: RunEphemeralStructuredTurnOptions,
  clientFactory: EphemeralStructuredTurnClientFactory = (codexPath, cwd, handlers) =>
    new AppServerClient({ codexPath, cwd, handlers, initializeParams: codexPanelAppServerInitializeParams() }),
): Promise<string | null> {
  if (options.signal?.aborted) throw ephemeralStructuredTurnAbortError(options.abortMessage);
  let actor: ActorRefFrom<ReturnType<typeof structuredTurnMachine>> | undefined;
  const send = (event: StructuredTurnEvent): void => {
    if (actor?.getSnapshot().status === "active") actor.send(event);
  };
  const client: EphemeralStructuredTurnClient = clientFactory(options.codexPath, options.cwd, {
    onNotification: (notification) => {
      const event = notificationEvent(notification);
      if (event) send(event);
    },
    onServerRequest: (_request, responder) => {
      responder.reject(-32601, options.serverRequestRejectionMessage);
    },
    onLog: () => undefined,
    onExit: () => {
      // The client rejects pending RPCs before announcing its exit. Preserve that diagnostic.
      queueMicrotask(() => {
        send({ type: "exit" });
      });
    },
  });
  const cancel = () => {
    send({ type: "abort" });
  };
  try {
    options.signal?.addEventListener("abort", cancel, { once: true });
    if (options.signal?.aborted) throw ephemeralStructuredTurnAbortError(options.abortMessage);
    actor = createActor(structuredTurnMachine(options, client));
    const done = toPromise(actor);
    actor.start();
    const result = await done;
    if (result instanceof Error) throw result;
    return result;
  } finally {
    actor?.stop();
    options.signal?.removeEventListener("abort", cancel);
    client.disconnect();
  }
}

type NotificationEvent = { threadId: string; turnId: string } & (
  | { type: "progress"; progress: StructuredTurnProgressEvent }
  | { type: "answer"; text: string }
  | { type: "completion"; turn: TurnRecord }
);

function notificationEvent(notification: ServerNotification): NotificationEvent | undefined {
  switch (notification.method) {
    case "item/agentMessage/delta":
      return { type: "progress", ...notification.params, progress: { type: "agent-message-delta", delta: notification.params.delta } };
    case "item/reasoning/summaryTextDelta":
    case "item/reasoning/textDelta":
    case "item/reasoning/summaryPartAdded":
      return { type: "progress", ...notification.params, progress: { type: "reasoning-activity" } };
    case "item/completed": {
      const text = lastAgentMessageText([notification.params.item]);
      return text ? { type: "answer", ...notification.params, text } : undefined;
    }
    case "turn/completed":
      return { type: "completion", ...notification.params, turnId: notification.params.turn.id };
    default:
      return undefined;
  }
}

type StructuredTurnEvent = NotificationEvent | { type: "abort" } | { type: "exit" };

interface TurnContext {
  threadId: string;
  turnId: string | null;
  runtime: RuntimeOverride;
  lastAnswer: string | null;
  result?: string | null | Error | undefined;
}
function matchesTurn({ context, event }: { context: TurnContext; event: NotificationEvent }) {
  return (
    context.result === undefined && context.threadId === event.threadId && (context.turnId === null || context.turnId === event.turnId)
  );
}

function structuredTurnMachine(options: RunEphemeralStructuredTurnOptions, client: EphemeralStructuredTurnClient) {
  const types: {
    context?: TurnContext;
    events?: StructuredTurnEvent;
    output?: string | null | Error;
  } = {};
  return setup({
    types,
    delays: { deadline: options.timeoutMs },
    actors: {
      prepare: fromPromise<Pick<TurnContext, "threadId" | "runtime">>(async ({ signal }) => {
        await client.connect();
        const scoped: AppServerRequestClient = {
          request(method, params, requestOptions) {
            signal.throwIfAborted();
            return client.request(method, params, requestOptions);
          },
        };
        const runtime = await validatedRuntimeOverrideForClient(scoped, options.runtimeSettings);
        const { thread } = await startEphemeralThread(scoped, options);
        return { threadId: thread.id, runtime };
      }),
      start: fromPromise(({ input }: { input: Pick<TurnContext, "threadId" | "runtime"> }) =>
        client.request("turn/start", {
          threadId: input.threadId,
          cwd: options.cwd,
          input: [{ type: "text", text: options.prompt, text_elements: [] }],
          outputSchema: options.outputSchema,
          ...input.runtime,
        }),
      ),
    },
  }).createMachine({
    id: "structuredTurn",
    context: () => ({ threadId: "", turnId: null, runtime: {}, lastAnswer: null }),
    initial: "preparing",
    output: ({ context }) => context.result ?? null,
    after: { deadline: { target: ".finished", actions: assign({ result: () => new Error(options.timedOutMessage) }) } },
    on: {
      abort: { target: ".finished", actions: assign({ result: () => ephemeralStructuredTurnAbortError(options.abortMessage) }) },
      exit: {
        target: ".finished",
        guard: ({ context }) => context.result === undefined,
        actions: assign({ result: () => new Error(options.exitedMessage) }),
      },
    },
    states: {
      preparing: { invoke: { src: "prepare", onDone: { target: "turn", actions: assign(({ event }) => event.output) } } },
      turn: {
        always: { guard: ({ context }) => context.turnId !== null && context.result !== undefined, target: "finished" },
        invoke: {
          src: "start",
          input: ({ context: { threadId, runtime } }) => ({ threadId, runtime }),
          onDone: {
            actions: assign(({ context, event }) => {
              const { turn } = event.output;
              return {
                turnId: turn.id,
                result: structuredTurnResult(turn, context),
              };
            }),
          },
        },
        on: {
          progress: {
            guard: matchesTurn,
            actions: ({ event }) => {
              try {
                options.onProgress?.(event.progress);
              } catch {
                // A preview observer can fail independently of the app-server turn.
              }
            },
          },
          answer: { guard: matchesTurn, actions: assign({ lastAnswer: ({ event }) => event.text }) },
          completion: {
            guard: matchesTurn,
            actions: assign({ result: ({ context, event }) => structuredTurnResult(event.turn, context) }),
          },
        },
      },
      finished: { type: "final" },
    },
  });
}

export function structuredStringOutput(field: string, length: { minLength?: number; maxLength?: number } = {}) {
  return {
    schema: {
      type: "object",
      properties: { [field]: { type: "string", ...length } },
      required: [field],
      additionalProperties: false,
    } satisfies StructuredTurnOutputSchema,
    read(text: string | null): string | null {
      if (!text) return null;
      try {
        const output: unknown = JSON.parse(text);
        return isObjectValue(output) && typeof output[field] === "string" ? output[field] : null;
      } catch {
        return null;
      }
    },
  };
}

function structuredTurnResult(turn: TurnRecord, context: TurnContext): TurnContext["result"] {
  switch (turn.status) {
    case "inProgress":
      return context.result;
    case "completed":
      return turn.items.length ? lastAgentMessageText(turn.items) : context.lastAnswer;
    case "failed":
    case "interrupted":
      return new Error(turn.error?.message.trim() || `Codex turn ${turn.status}.`);
  }
}

function ephemeralStructuredTurnAbortError(message: string | undefined): Error {
  return new Error(message ?? "Ephemeral structured turn cancelled.");
}
