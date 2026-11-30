import { computed } from "@preact/signals";
import type { ObserveThreadListActivity } from "../../../../domain/threads/activity";
import type { ThreadRenameEditor } from "../../../threads/ui/thread-rename-editor";
import { activePanelOperationDecision } from "../../application/panel-operation-policy";
import type { ChatSessionSource } from "../../application/state/actor";
import { activeThreadId } from "../../application/state/model";
import { selectChatPanelComposer } from "../composer/view-projection";
import type { ChatThreadGoalQueries } from "../contracts";
import { selectChatPanelGoal } from "../goal/view-projection";
import { chatRenameState } from "../session/rename-editor";
import { selectChatPanelThreadStream } from "../thread-stream/view-projection";
import { selectChatPanelToolbar } from "../toolbar/view-projection";
import {
  type ChatToolInventoryDisplayQueries,
  type chatResourceSignals,
  observeArchiveBlockedThreadIds,
  observeMcpRegistrations,
  observeThreadGoalResource,
  observeToolInventoryResource,
  resourceFor,
} from "./display-resources";
import { displaySelection, observeSelection } from "./state-selector";

export function createPanelDisplay(
  actor: ChatSessionSource,
  resources: ReturnType<typeof chatResourceSignals>,
  observeThreadListActivity: ObserveThreadListActivity,
  renameEditor: Pick<ThreadRenameEditor, "drafts">,
  inventory: ChatToolInventoryDisplayQueries,
  goals: ChatThreadGoalQueries,
) {
  const session = observeSelection(actor.select((state) => state));
  const rename = computed(() => chatRenameState(renameEditor.drafts.value));
  const toolTarget = computed(() => {
    const state = session.value;
    return state.context.connection.phase.kind === "connected" && state.context.ui.toolbarPanel === "status-panel"
      ? activeThreadId(state)
      : undefined;
  });
  const tools = resourceFor(toolTarget, (id) => observeToolInventoryResource(inventory, id));
  const goalTarget = computed(() => {
    const state = session.value;
    return state.context.connection.phase.kind === "connected" && activePanelOperationDecision(state, "goal-read").kind === "allowed"
      ? activeThreadId(state)
      : null;
  });
  const goalResource = resourceFor(goalTarget, (id) => observeThreadGoalResource(goals, id));
  const stream = displaySelection(() => selectChatPanelThreadStream(session.value));
  const registrationId = computed(() => stream.value.mcpRegistrationThreadId);
  const diagnostics = computed(() => ({
    probes: {
      models: resources.models.value.probe,
      skills: resources.skills.value.probe,
      permissionProfiles: resources.profiles.value,
      rateLimits: resources.limits.value.probe,
    },
  }));
  return {
    session,
    rename,
    threads: resources.threads,
    stream,
    blocked: observeArchiveBlockedThreadIds(observeThreadListActivity),
    registrations: resourceFor(registrationId, (id) => observeMcpRegistrations(inventory, id)),
    goalResource,
    goal: displaySelection(() => selectChatPanelGoal(session.value, goalResource.value.goal)),
    composer: displaySelection(() =>
      selectChatPanelComposer(session.value, { runtimeConfig: resources.config.value, models: resources.models.value.value }),
    ),
    toolbar: displaySelection(() =>
      selectChatPanelToolbar(
        session.value,
        {
          activeThreads: resources.threads.value,
          runtimeConfig: resources.config.value,
          models: resources.models.value.value,
          skills: resources.skills.value.value,
          rateLimit: resources.limits.value.value,
          metadataDiagnostics: diagnostics.value,
          toolInventory: tools.value,
        },
        rename.value,
      ),
    ),
  };
}

export type PanelDisplay = ReturnType<typeof createPanelDisplay>;
