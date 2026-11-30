import { assign, fromPromise, setup } from "xstate";
import { errorMessage } from "../../domain/text/error-message";
import { SelectionRewriteOutputError, type SelectionRewritePort, type SelectionRewriteRuntimeSettings } from "./port";
import { buildSelectionRewritePrompt, type SelectionRewriteInput } from "./prompt";

interface RewriteInput {
  port: SelectionRewritePort;
  input: SelectionRewriteInput;
  runtimeSettings: SelectionRewriteRuntimeSettings;
}
type Progress = { type: "activity"; message: string } | { type: "preview"; text: string };
interface RewriteContext extends RewriteInput {
  instruction: string;
  message: string;
  streamText: string;
  replacementText: string | null;
  debugText: string | null;
}
const types: {
  context?: RewriteContext;
  input?: RewriteInput;
  events?: Progress | { type: "generate"; instruction: string } | { type: "warning"; message: string };
} = {};
const empty = { message: "", streamText: "", debugText: null, replacementText: null };
export const selectionRewriteMachine = setup({
  types,
  actors: {
    generate: fromPromise<string, { request: RewriteContext; progress: (event: Progress) => void }>(
      async ({ input: { request, progress }, signal, self }) => {
        const result = await request.port.generate({
          prompt: buildSelectionRewritePrompt(request.input, request.instruction),
          runtimeSettings: request.runtimeSettings,
          signal,
          onActivity: (activity) => {
            if (self.getSnapshot().status === "active" && !signal.aborted)
              progress({ type: "activity", message: activity === "reasoning" ? "Reasoning" : "Writing replacement" });
          },
          onPreview: (text) => {
            if (self.getSnapshot().status === "active" && !signal.aborted) progress({ type: "preview", text });
          },
        });
        return result.replacementText;
      },
    ),
  },
}).createMachine({
  context: ({ input }) => ({ ...input, ...empty, instruction: "" }),
  initial: "editing",
  on: {
    generate: {
      target: ".generating",
      actions: assign(({ event }) => ({ ...empty, instruction: event.instruction, message: "Generating" })),
    },
    warning: { actions: assign({ message: ({ event }) => event.message }) },
  },
  states: {
    editing: {},
    preview: {},
    failed: {},
    generating: {
      on: {
        generate: {},
        activity: { actions: assign({ message: ({ event }) => event.message }) },
        preview: { actions: assign({ streamText: ({ event }) => event.text, message: "Writing replacement" }) },
      },
      invoke: {
        src: "generate",
        input: ({ context, self }) => ({
          request: context,
          progress: (event) => {
            self.send(event);
          },
        }),
        onDone: { target: "preview", actions: assign(({ event }) => ({ ...empty, replacementText: event.output })) },
        onError: {
          target: "failed",
          actions: assign(({ event }) => ({
            ...empty,
            message: errorMessage(event.error),
            debugText: event.error instanceof SelectionRewriteOutputError ? event.error.rawText : null,
          })),
        },
      },
    },
  },
});
