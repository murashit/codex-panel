import type { RuntimeServiceTierRequest, RuntimeSettingsPatch } from "../../../../domain/runtime/settings";
import { runtimeConfigOrDefault } from "../../../../domain/runtime/settings";
import type { ThreadForkOptions, ThreadForkRuntimeOverrides } from "../../../../domain/threads/fork";
import type { Thread, ThreadActivationSnapshot } from "../../../../domain/threads/model";
import type { RuntimeSettingsSnapshot } from "../../domain/runtime/state";
import { permissionProfileRequestForThreadStart, serviceTierRequestForThreadStart } from "../../domain/runtime/thread-settings-patch";
import type { EffectOutcome } from "../effect-outcome";
import { type ChatSessionActor, sessionReply } from "../state/actor";
import {
  type ActiveThreadTarget,
  activeThreadTargetIsCurrent,
  type ChatSessionSnapshot,
  capturePanelTargetLease,
  forkDraft,
  newConversationEphemeral,
  panelTargetLeaseIsCurrent,
} from "../state/model";
import { forkRuntimeSettings } from "./fork-draft";

interface ThreadStartRequest {
  ephemeral?: boolean;
  serviceTier?: RuntimeServiceTierRequest;
  permissions?: RuntimeSettingsPatch["permissions"];
}

export interface ThreadStartEffects {
  forkSideChat: (
    sourceThreadId: string,
    runtime: ThreadForkRuntimeOverrides,
    isCurrent: () => boolean,
  ) => Promise<EffectOutcome<ThreadActivationSnapshot>>;

  forkThread(threadId: string, options: ThreadForkOptions): Promise<EffectOutcome<ThreadActivationSnapshot>>;
  startThread(request: ThreadStartRequest): Promise<EffectOutcome<ThreadActivationSnapshot>>;
}

export interface ThreadStartCommandHost {
  sessionActor: ChatSessionActor;
  effects: ThreadStartEffects;
  withThreadActivation<T>(operation: () => Promise<T>): Promise<T>;
  runtimeSnapshotForState: (state: ChatSessionSnapshot) => RuntimeSettingsSnapshot;
  recordStartedThread: (thread: Thread) => void;
  hydrateCreatedFork: (threadId: string) => Promise<void>;
  onThreadActivated: () => void;
}

export type StartThread = (preview?: string, recordStartedThread?: (thread: Thread) => void) => Promise<ActiveThreadTarget | null>;

export function createThreadStartCommand(host: ThreadStartCommandHost): StartThread {
  return (preview, recordStartedThread) => {
    const state = host.sessionActor.getSnapshot();
    const revision = state.context.panelTargetRevision;
    const request = { type: "creation.requested", revision } as const;
    if (state.status !== "active" || !state.can(request)) return Promise.resolve(null);
    const receipt = sessionReply(false);
    host.sessionActor.send({ ...request, onAccepted: receipt.resolve });
    return receipt.afterDispatch((accepted) =>
      accepted
        ? createAndActivateThread(host, state, preview, recordStartedThread).finally(() => {
            const finish = { type: "creation.finished", revision } as const;
            if (host.sessionActor.getSnapshot().can(finish)) host.sessionActor.send(finish);
          })
        : null,
    );
  };
}

async function createAndActivateThread(
  host: ThreadStartCommandHost,
  requestState: ChatSessionSnapshot,
  preview?: string,
  recordStartedThread = host.recordStartedThread,
): Promise<ActiveThreadTarget | null> {
  const draft = forkDraft(requestState);
  const panelTarget = capturePanelTargetLease(requestState);
  const target = await host.withThreadActivation(async () => {
    if (!panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), panelTarget)) return null;
    const runtimeSnapshot = host.runtimeSnapshotForState(requestState);
    const runtimeConfig = runtimeConfigOrDefault(runtimeSnapshot.runtimeConfig);
    const active = requestState.context.runtime.active;
    const sideChat = draft?.kind === "side-chat" ? draft : null;
    const effect = sideChat
      ? await host.effects.forkSideChat(sideChat.sourceThreadId, forkRuntimeSettings(active), () =>
          panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), panelTarget),
        )
      : draft?.kind === "persistent"
        ? await host.effects.forkThread(draft.sourceThreadId, {
            position: draft.boundary,
            deferGoalContinuation: true,
            runtime: forkRuntimeSettings(active),
          })
        : await host.effects.startThread({
            ...(newConversationEphemeral(requestState) ? { ephemeral: true } : {}),
            serviceTier: serviceTierRequestForThreadStart(runtimeSnapshot, runtimeConfig),
            permissions: permissionProfileRequestForThreadStart(runtimeSnapshot, runtimeConfig),
          });
    if (effect.kind === "not-started") return null;
    const activation = effect.value;
    const fallbackPreview = preview?.trim();
    const thread =
      activation.thread.preview.trim().length > 0 || !fallbackPreview
        ? activation.thread
        : { ...activation.thread, preview: fallbackPreview };
    if (!sideChat && !thread.ephemeral) recordStartedThread(thread);
    if (!panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), panelTarget)) return null;
    host.sessionActor.send({ ...activation, thread, type: "active-thread.created", expectedPanelTargetRevision: panelTarget.revision });
    return { revision: panelTarget.revision, threadId: thread.id };
  });
  if (!target) return null;
  const isCurrent = () => activeThreadTargetIsCurrent(host.sessionActor.getSnapshot(), target);
  if (!isCurrent()) return null;
  if (draft?.kind === "persistent") {
    // The subscription guard covers creation and adoption. Hydrate after releasing it.
    await host.hydrateCreatedFork(target.threadId);
    if (!isCurrent()) return null;
  }
  host.onThreadActivated();
  return target;
}
