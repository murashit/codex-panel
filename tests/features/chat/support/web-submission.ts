import type { PendingWebSubmission } from "../../../../src/features/chat/application/state/pending-submission";
import { userDialogueFixture } from "./dialogue";

export function pendingWebSubmissionFixture(
  targetThreadId: string | null,
  overrides: Partial<PendingWebSubmission> = {},
): PendingWebSubmission {
  return {
    id: "local-web",
    item: userDialogueFixture("local-web", "https://example.com/ summarize", {
      copyText: "https://example.com/ summarize",
      executionState: "running",
      contextAttachments: [{ label: "Web page", detail: "https://example.com/" }],
      provenance: { source: "localUser", channel: "preflight", interaction: "prompt", sourceId: "local-web" },
    }),
    targetThreadId,
    ...overrides,
  };
}
