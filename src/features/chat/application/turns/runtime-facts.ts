import type { TurnTranscriptSummary } from "../../../../domain/threads/transcript";
import type { PendingRequestId } from "../../domain/pending-requests/model";
import type { TurnOutcome } from "../../domain/runtime/turn-outcome";
import type {
  HookThreadStreamItem,
  ReviewResultThreadStreamItem,
  SystemThreadStreamItem,
  TaskProgressThreadStreamItem,
  ThreadStreamItem,
  UserThreadStreamDialogueItem,
} from "../../domain/thread-stream/items";
import type { AuthRecoveryProgress } from "./auth-recovery";

export type StreamUpdate =
  | { type: "thread-stream.assistant-delta-appended"; itemId: string; turnId: string; delta: string }
  | { type: "thread-stream.plan-delta-appended"; itemId: string; turnId: string; delta: string }
  | {
      type: "thread-stream.item-text-appended";
      itemId: string;
      turnId: string;
      label: string;
      delta: string;
      kind: "tool" | "hook" | "reasoning";
    }
  | {
      type: "thread-stream.tool-output-appended";
      itemId: string;
      turnId: string;
      delta: string;
      fallbackLabel: string;
    }
  | {
      type: "thread-stream.item-output-appended";
      itemId: string;
      turnId: string;
      delta: string;
      kind: "command" | "fileChange";
      fallbackText: string;
    }
  | { type: "thread-stream.turn-diff-updated"; turnId: string; diff: string };

export type TurnRuntimeFact =
  | {
      type: "auth-recovery.updated";
      turnId: string;
      progress: AuthRecoveryProgress;
    }
  | Exclude<StreamUpdate, { type: "thread-stream.item-text-appended" }>
  | (Extract<StreamUpdate, { type: "thread-stream.item-text-appended" }> & { source: "summary" | "body" })
  | {
      type: "itemStarted" | "itemContentUpdated";
      item: ThreadStreamItem;
    }
  | {
      type: "taskProgressUpdated";
      item: TaskProgressThreadStreamItem;
    }
  | {
      type: "thread-stream.user-message-observed";
      item: UserThreadStreamDialogueItem;
    }
  | {
      type: "itemCompleted";
      turnId: string;
      item: ThreadStreamItem;
    }
  | {
      type: "autoReviewUpdated";
      item: ReviewResultThreadStreamItem;
    }
  | {
      type: "turn.started";
      threadId: string;
      turnId: string;
    }
  | {
      type: "turn.completed";
      threadId: string;
      turnId: string;
      outcome: TurnOutcome;
      turnItems: readonly ThreadStreamItem[];
      completedTurnTranscriptSummary: TurnTranscriptSummary | null;
    }
  | {
      type: "hookRunObserved";
      item: HookThreadStreamItem;
    }
  | {
      type: "request.resolved";
      requestId: PendingRequestId;
    }
  | {
      type: "reviewWarning";
      item: ReviewResultThreadStreamItem;
    }
  | {
      type: "thread-stream.system-item-added";
      item: SystemThreadStreamItem;
    };
