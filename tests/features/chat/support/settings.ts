import type { PendingRuntimeIntentState } from "../../../../src/features/chat/domain/runtime/state";

export const reservedRuntimeSettings = {
  model: { kind: "set", value: "gpt-5.5" },
  permissionProfile: { kind: "set", value: ":workspace" },
  reasoningEffort: { kind: "set", value: "high" },
  fastMode: { kind: "set", value: "enabled" },
  approvalsReviewer: { kind: "set", value: "auto_review" },
  collaborationMode: { kind: "set", value: "plan" },
} satisfies PendingRuntimeIntentState;
