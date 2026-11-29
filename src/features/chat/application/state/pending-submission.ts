import { assign, initialTransition, type SnapshotFrom, setup, transition } from "xstate";
import type { UserThreadStreamDialogueItem } from "../../domain/thread-stream/items";
import type { ChatTransitionAction } from "./events";
import { activeThreadId, type ChatSessionSnapshot } from "./model";

export interface PendingWebSubmission {
  readonly id: string;
  readonly item: UserThreadStreamDialogueItem;
  readonly targetThreadId: string | null;
}

type SubmissionEvent =
  | Extract<ChatTransitionAction, { submissionId: string }>
  | { type: "thread/created"; threadId: string }
  | { type: "prompt/accepted"; submissionId: string };

const types: { context?: PendingWebSubmission; events?: SubmissionEvent; input?: PendingWebSubmission } = {};
const submissionMachine = setup({ types }).createMachine({
  id: "webSubmission",
  context: ({ input }) => input,
  initial: "cancellable",
  on: { "thread/created": { actions: assign({ targetThreadId: ({ event }) => event.threadId }) } },
  states: {
    cancellable: {
      on: {
        "web-submission.committed": { target: "committed", guard: ownsSubmission },
        "web-submission.cancelled": { target: "settled", guard: ownsSubmission },
      },
    },
    committed: {
      on: {
        "prompt/accepted": { target: "settled", guard: ownsSubmission },
        "web-submission.failed": { target: "settled", guard: ownsSubmission },
        "web-submission.steer-pending": { target: "settled", guard: ownsSubmission },
      },
    },
    settled: { type: "final" },
  },
});
function ownsSubmission({ context, event }: { context: PendingWebSubmission; event: { submissionId: string } }) {
  return context.id === event.submissionId;
}

export type SubmissionSnapshot = SnapshotFrom<typeof submissionMachine>;
export function beginSubmission(input: PendingWebSubmission) {
  return initialTransition(submissionMachine, input)[0];
}
export function advanceSubmission(snapshot: SubmissionSnapshot | null, event: SubmissionEvent) {
  if (!snapshot) return null;
  const next = transition(submissionMachine, snapshot, event)[0];
  return next.status === "done" ? null : next;
}

export function pendingSubmissionMatches(state: ChatSessionSnapshot, submissionId: string) {
  const pending = state.context.pendingSubmission?.context;
  return pending?.id === submissionId && pending.targetThreadId === activeThreadId(state);
}
