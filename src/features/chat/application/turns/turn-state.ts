import { assign, initialTransition, type SnapshotFrom, setup, transition } from "xstate";
export const STATUS_TURN_RUNNING = "Turn running...";

type TurnEvent =
  | { type: "turn.optimistic-started"; anchorItemId: string }
  | { type: "turn.started"; turnId: string }
  | { type: "turn.start-acknowledged"; turnId: string; anchorItemId: string }
  | { type: "turn.start-failed"; anchorItemId: string }
  | { type: "turn.completed"; turnId: string };

const machine = setup<{ id: string | null }, TurnEvent>({}).createMachine({
  id: "turn",
  initial: "idle",
  context: { id: null },
  on: {
    "turn.started": { target: ".running", actions: assign({ id: ({ event }) => event.turnId }) },
  },
  states: {
    idle: {
      entry: assign({ id: null }),
      on: { "turn.optimistic-started": { target: "starting", actions: assign({ id: ({ event }) => event.anchorItemId }) } },
    },
    starting: {
      on: {
        "turn.start-acknowledged": {
          target: "running",
          guard: ({ context, event }) => context.id === event.anchorItemId,
          actions: assign({ id: ({ event }) => event.turnId }),
        },
        "turn.start-failed": { target: "idle", guard: ({ context, event }) => context.id === event.anchorItemId },
      },
    },
    running: {
      on: {
        "turn.start-acknowledged": { target: "running", guard: ({ context, event }) => context.id === event.turnId },
        "turn.completed": { target: "idle", guard: ({ context, event }) => context.id === event.turnId },
      },
    },
  },
});

export type ChatTurnLifecycleState = SnapshotFrom<typeof machine>;
export const idleTurn = initialTransition(machine)[0];
export function transitionTurn(snapshot: ChatTurnLifecycleState, event: TurnEvent) {
  return transition(machine, snapshot, event)[0];
}
export function restoredTurn(turnId: string) {
  return transitionTurn(idleTurn, { type: "turn.started", turnId });
}
export interface ChatTurnLifecycleOwner {
  readonly lifecycle: ChatTurnLifecycleState;
}
export function chatTurnBusy({ lifecycle }: ChatTurnLifecycleOwner) {
  return !lifecycle.matches("idle");
}
export function activeTurnId({ lifecycle }: ChatTurnLifecycleOwner) {
  return lifecycle.matches("running") ? lifecycle.context.id : null;
}
