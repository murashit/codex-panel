import { assertEvent, assign, fromPromise, setup } from "xstate";
import { errorMessage } from "../../domain/text/error-message";
import { type SelectionRewriteProposal, selectionRewriteProposal } from "./diff";
import {
  type GenerateSelectionRewrite,
  SelectionRewriteOutputError,
  type SelectionRewriteProgress,
  type SelectionRewriteRuntimeSettings,
} from "./port";
import { buildSelectionRewritePrompt, type SelectionRewriteInput } from "./prompt";

interface RewriteInput {
  generateRewrite: GenerateSelectionRewrite;
  input: SelectionRewriteInput;
  runtimeSettings: () => SelectionRewriteRuntimeSettings;
}
interface RewriteContext extends RewriteInput {
  message: string;
  streamText: string;
  proposal: SelectionRewriteProposal | null;
  debugText: string | null;
}
const types: {
  context?: RewriteContext;
  input?: RewriteInput;
  events?: SelectionRewriteProgress | { type: "generate"; instruction: string } | { type: "warning"; message: string };
} = {};
const empty = { message: "", streamText: "", debugText: null, proposal: null };
export const selectionRewriteMachine = setup({
  types,
  actors: {
    generate: fromPromise<string, { request: RewriteInput; instruction: string; progress: (event: SelectionRewriteProgress) => void }>(
      ({ input: { request, instruction, progress }, signal, self }) =>
        request.generateRewrite({
          prompt: buildSelectionRewritePrompt(request.input, instruction),
          runtimeSettings: request.runtimeSettings(),
          signal,
          onProgress: (event) => {
            if (self.getSnapshot().status === "active" && !signal.aborted) progress(event);
          },
        }),
    ),
  },
}).createMachine({
  context: ({ input }) => ({ ...input, ...empty }),
  initial: "editing",
  on: {
    generate: {
      target: ".generating",
      actions: assign({ ...empty, message: "Generating" }),
    },
    warning: { actions: assign({ message: ({ event }) => event.message }) },
  },
  states: {
    editing: {},
    preview: {},
    generating: {
      on: {
        generate: {},
        reasoning: { actions: assign({ message: "Reasoning" }) },
        preview: { actions: assign({ streamText: ({ event }) => event.text, message: "Writing replacement" }) },
      },
      invoke: {
        src: "generate",
        input: ({ context, event, self }) => {
          assertEvent(event, "generate");
          return { request: context, instruction: event.instruction, progress: self.send };
        },
        onDone: {
          target: "preview",
          actions: assign(({ context, event }) => ({
            ...empty,
            proposal: selectionRewriteProposal(context.input.originalText, event.output),
          })),
        },
        onError: {
          target: "editing",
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
