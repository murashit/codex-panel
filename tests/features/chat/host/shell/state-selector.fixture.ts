import { signal } from "@preact/signals";
import { onTestFinished } from "vitest";
import { createChatSessionActor } from "../../../../../src/features/chat/application/state/actor";
import { createPanelDisplay } from "../../../../../src/features/chat/host/shell/panel-display";
import { noThreadActivity } from "../../../../support/thread-mutations";
import { chatSharedSourcesFixture } from "../../support/shared-sources";

export function panelDisplay() {
  const actor = createChatSessionActor();
  const sources = chatSharedSourcesFixture();
  const display = createPanelDisplay(
    actor,
    sources.resources,
    noThreadActivity,
    { drafts: signal(new Map()) },
    sources.toolInventoryQueries,
    sources.threadGoalQueries,
  );
  onTestFinished(() => {
    actor.stop();
  });
  return { actor, display };
}
