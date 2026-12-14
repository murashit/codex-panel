import type { Thread, ThreadActivationSnapshot } from "../../../../src/domain/threads/model";
import { panelThreadFixture } from "../../../support/panel-thread";

export function threadActivationFixture(
  thread: Thread | string,
  overrides: Partial<ThreadActivationSnapshot> = {},
): ThreadActivationSnapshot {
  return {
    thread: typeof thread === "string" ? panelThreadFixture({ id: thread }) : thread,
    canAcceptDirectInput: null,
    collaborationMode: null,
    model: null,
    modelProvider: "openai",
    reasoningEffort: null,
    serviceTier: null,
    approvalsReviewer: null,
    approvalPolicy: null,
    sandboxPolicy: null,
    activePermissionProfile: null,
    approvalPolicyKnown: true,
    sandboxPolicyKnown: true,
    permissionProfileKnown: true,
    ...overrides,
  };
}
