import { type ActorRefFrom, createActor, fromPromise, setup, stateIn } from "xstate";
import type { AppServerClient } from "../../../../app-server/connection/client";
import type { ServerNotification } from "../../../../app-server/connection/rpc-messages";
import { acknowledgeThreadReceipt, readThreadReceipt, threadReadReceipt } from "../../../../app-server/services/threads";
import type { ChatSessionActor } from "../../application/state/actor";
import { activeThreadId } from "../../application/state/model";

interface ThreadReadStateHost {
  sessionActor: ChatSessionActor;
  currentClient(): AppServerClient | null;
  isForeground(): boolean;
}

type Receipt = Awaited<ReturnType<typeof readThreadReceipt>>;
function receiptMachine(host: ThreadReadStateHost, client: AppServerClient, threadId: string, targetRevision: number) {
  const receipt = () => host.sessionActor.getSnapshot().context.threadReadReceipt;
  const publish = (value: Receipt) => {
    if (host.currentClient() === client) host.sessionActor.send({ type: "active-thread.read-receipt-set", receipt: value });
  };
  const publishResult = ({ event }: { event: { output: Receipt } }) => {
    publish(event.output);
  };
  const scope = { client, threadId, targetRevision };
  const types: { context?: typeof scope; events?: { type: "activate" } | { type: "observed"; receipt: Receipt } } = {};
  return setup({
    types,
    actors: {
      read: fromPromise(() => readThreadReceipt(client, threadId)),
      acknowledge: fromPromise(async () => {
        const current = receipt();
        if (!current) throw new Error("Missing acknowledgement revision");
        return acknowledgeThreadReceipt(client, threadId, current.revision);
      }),
    },
    guards: { canAcknowledge: () => host.currentClient() === client && host.isForeground() && receipt()?.unread === true },
  }).createMachine({
    context: scope,
    initial: "loading",
    on: {
      observed: {
        target: ".loaded",
        actions: ({ event }) => {
          publish(event.receipt);
        },
      },
      activate: { guard: "canAcknowledge", target: ".acknowledging" },
    },
    states: {
      loading: {
        initial: "waiting",
        states: { waiting: { on: { activate: "activated" } }, activated: { on: { activate: {} } } },
        invoke: {
          src: "read",
          onDone: { target: "loaded", actions: publishResult },
          onError: [{ guard: stateIn({ loading: "activated" }), target: "loaded" }, { target: "idle" }],
        },
      },
      loaded: { always: [{ guard: "canAcknowledge", target: "acknowledging" }, { target: "idle" }] },
      acknowledging: {
        on: {
          activate: {},
          observed: { guard: ({ event }) => event.receipt?.unread === true && event.receipt.revision === receipt()?.revision },
        },
        invoke: { src: "acknowledge", onDone: { target: "idle", actions: publishResult }, onError: "refreshing" },
      },
      refreshing: { invoke: { src: "read", onDone: { target: "idle", actions: publishResult }, onError: "idle" } },
      idle: {},
    },
  });
}
export function createSessionThreadReadState(host: ThreadReadStateHost) {
  const { sessionActor } = host;
  let subscriptionActive = true;
  let actor: ActorRefFrom<ReturnType<typeof receiptMachine>> | undefined;

  function sync() {
    if (!subscriptionActive) return;
    const state = sessionActor.getSnapshot();
    const client = host.currentClient();
    const threadId = activeThreadId(state);
    const targetRevision = state.context.panelTargetRevision;
    const scope = actor?.getSnapshot().context;
    if (scope && scope.client === client && scope.threadId === threadId && scope.targetRevision === targetRevision) return;
    actor?.stop();
    actor = undefined;
    if (!client || !threadId) return;
    actor = createActor(receiptMachine(host, client, threadId, targetRevision));
    actor.start();
  }
  const subscription = sessionActor.subscribe(sync);
  sync();
  return {
    activate: () => {
      sync();
      actor?.send({ type: "activate" });
    },
    receive: (notification: Extract<ServerNotification, { method: "thread/readState/changed" }>["params"]) => {
      sync();
      if (actor?.getSnapshot().context.threadId === notification.threadId)
        actor.send({ type: "observed", receipt: threadReadReceipt(notification.readState) });
    },
    dispose: () => {
      subscriptionActive = false;
      subscription.unsubscribe();
      actor?.stop();
      actor = undefined;
    },
  };
}

export type SessionThreadReadState = ReturnType<typeof createSessionThreadReadState>;
