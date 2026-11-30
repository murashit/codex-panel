import { assign, createActor, fromPromise, setup, toPromise } from "xstate";
import type { RuntimeServiceTierRequest, RuntimeSettingsPatch } from "../../../../domain/runtime/settings";
import { runtimeConfigOrDefault } from "../../../../domain/runtime/settings";
import type { ThreadForkOptions, ThreadForkRuntimeOverrides } from "../../../../domain/threads/fork";
import type { Thread, ThreadActivationSnapshot } from "../../../../domain/threads/model";
import type { RuntimeSettingsSnapshot } from "../../domain/runtime/state";
import { permissionProfileRequestForThreadStart, serviceTierRequestForThreadStart } from "../../domain/runtime/thread-settings-patch";
import type { EffectOutcome } from "../effect-outcome";
import { type ChatSessionActor, sessionReply } from "../state/actor";
import { resumedThreadAction } from "../state/events";
import {
  type ActiveThreadTarget,
  activeThreadId,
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

type ThreadStartOutcome =
  | { readonly kind: "not-started" }
  | { readonly kind: "created-activated"; readonly target: ActiveThreadTarget }
  | { readonly kind: "created-not-activated" };

export interface ThreadStartCommandHost {
  sessionActor: ChatSessionActor;
  effects: ThreadStartEffects;
  withThreadActivation<T>(operation: () => Promise<T>): Promise<T>;
  runtimeSnapshotForState: (state: ChatSessionSnapshot) => RuntimeSettingsSnapshot;
  recordStartedThread: (thread: Thread) => void;
  hydrateCreatedFork: (threadId: string) => Promise<void>;
  onThreadActivated: (hadTurns: boolean) => void;
}

export interface ThreadStartCommand {
  startThread: (preview?: string, recordStartedThread?: (thread: Thread) => void) => Promise<ThreadStartOutcome>;
}

export function createThreadStartCommand(host: ThreadStartCommandHost): ThreadStartCommand {
  let creation: { revision: number; promise: Promise<ThreadStartOutcome> } | null = null;
  return {
    startThread: (preview, recordStartedThread) => {
      const state = host.sessionActor.getSnapshot();
      if (creation?.revision === state.context.panelTargetRevision) {
        return creation.promise;
      }
      const threadId = activeThreadId(state);
      if (threadId)
        return Promise.resolve({ kind: "created-activated", target: { revision: state.context.panelTargetRevision, threadId } });
      const revision = state.context.panelTargetRevision;
      const start = { type: "panel.creation-started", revision } as const;
      if (!state.can(start)) return Promise.resolve({ kind: "not-started" });
      const receipt = sessionReply(false);
      const workflow = createActor(threadCreationWorkflow(host, state, receipt, preview, recordStartedThread));
      const promise = toPromise(workflow).finally(() => {
        if (creation?.promise === promise) creation = null;
        if (receipt.value) host.sessionActor.send({ type: "panel.operation-finished", revision });
      });
      creation = { revision, promise };
      host.sessionActor.send({
        ...start,
        onAccepted: receipt.resolve,
      });
      workflow.start();
      return promise;
    },
  };
}

function threadCreationWorkflow(
  host: ThreadStartCommandHost,
  requestState: ChatSessionSnapshot,
  receipt: ReturnType<typeof sessionReply<boolean>>,
  preview?: string,
  recordStartedThread = host.recordStartedThread,
) {
  const draft = forkDraft(requestState);
  const panelTarget = capturePanelTargetLease(requestState);
  const create = async (): Promise<ThreadStartOutcome> => {
    if (!panelTargetLeaseIsCurrent(host.sessionActor.getSnapshot(), panelTarget)) return { kind: "not-started" };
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
    if (effect.kind === "not-started") return { kind: "not-started" };
    const activation = effect.value;
    const fallbackPreview = preview?.trim();
    const thread =
      activation.thread.preview.trim().length > 0 || !fallbackPreview
        ? activation.thread
        : { ...activation.thread, preview: fallbackPreview };
    const patchedActivation = thread === activation.thread ? activation : { ...activation, thread };
    if (!sideChat && !thread.ephemeral) recordStartedThread(thread);
    const current = host.sessionActor.getSnapshot();
    if (!panelTargetLeaseIsCurrent(current, panelTarget)) {
      return { kind: "created-not-activated" };
    }

    const action = {
      ...resumedThreadAction({
        response: patchedActivation,
        preserveRequestedRuntimeSettings: activeThreadId(requestState) === null,
        preserveGoalEditor: requestState.matches("empty"),
        expectedPanelTargetRevision: panelTarget.revision,
      }),
      type: "active-thread.created" as const,
      ...(sideChat
        ? {
            lifetime: {
              kind: "ephemeral" as const,
              mode: "side-chat" as const,
              sourceThreadId: sideChat.sourceThreadId,
              sourceThreadTitle: sideChat.sourceThreadTitle,
            },
          }
        : {}),
    };
    host.sessionActor.send(action);
    const target = { revision: panelTarget.revision, threadId: action.thread.id };
    if (!activeThreadTargetIsCurrent(host.sessionActor.getSnapshot(), target)) {
      return { kind: "created-not-activated" };
    }
    return { kind: "created-activated", target };
  };
  // The subscription guard must span both the server call and local adoption.
  // History hydration runs after the guard releases.
  const isActivatedTarget = (outcome: ThreadStartOutcome) => {
    return outcome.kind === "created-activated" && activeThreadTargetIsCurrent(host.sessionActor.getSnapshot(), outcome.target);
  };
  const initialContext: { outcome: ThreadStartOutcome } = { outcome: { kind: "not-started" } };
  return setup({
    types: { context: initialContext, output: initialContext.outcome },
    actors: {
      create: fromPromise(() =>
        receipt.afterDispatch<ThreadStartOutcome>((accepted) => (accepted ? host.withThreadActivation(create) : { kind: "not-started" })),
      ),
      hydrate: fromPromise(({ input }: { input: string }) => host.hydrateCreatedFork(input)),
    },
  }).createMachine({
    id: "threadCreation",
    initial: "requesting",
    context: initialContext,
    output: ({ context }) => context.outcome,
    states: {
      requesting: {
        invoke: {
          src: "create",
          onDone: {
            target: "created",
            actions: assign({ outcome: ({ event }) => event.output }),
          },
        },
      },
      created: {
        always: [
          { guard: ({ context }) => context.outcome.kind !== "created-activated", target: "finished" },
          { guard: ({ context }) => !isActivatedTarget(context.outcome), target: "superseded" },
          { guard: () => draft?.kind === "persistent", target: "hydrating" },
          { target: "activated" },
        ],
      },
      hydrating: {
        invoke: {
          src: "hydrate",
          input: ({ context }) => {
            if (context.outcome.kind !== "created-activated") throw new Error("Missing created fork");
            return context.outcome.target.threadId;
          },
          onDone: [
            {
              guard: ({ context }) => isActivatedTarget(context.outcome),
              target: "activated",
            },
            { target: "superseded" },
          ],
        },
      },
      superseded: { entry: assign({ outcome: () => ({ kind: "created-not-activated" }) as const }), type: "final" },
      activated: {
        entry: () => {
          host.onThreadActivated(draft?.kind === "persistent");
        },
        type: "final",
      },
      finished: { type: "final" },
    },
  });
}
