import type { Thread } from "../../../../src/domain/threads/model";
import type { ActiveThreadResumedAction } from "../../../../src/features/chat/application/state/events";
import { panelThreadFixture } from "../../../support/panel-thread";
import { threadActivationFixture } from "../../../support/thread-activation";
export function resumedThreadFixture(
  thread: Thread | string,
  fields: Partial<Omit<ActiveThreadResumedAction, "type" | "thread">> = {},
): ActiveThreadResumedAction {
  return {
    ...threadActivationFixture(typeof thread === "string" ? panelThreadFixture({ id: thread }) : thread),
    type: "active-thread.resumed",
    ...fields,
  };
}
