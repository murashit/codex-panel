import type { ChatSessionEvent } from "../state/events";
import type { ChatSessionSnapshot } from "../state/model";
import type { TurnRuntimeFact } from "./runtime-facts";
import { activeTurnId } from "./turn-state";

type Completion = Extract<TurnRuntimeFact, { type: "turn.completed" }>;
interface TurnRuntimeProjection {
  events: readonly ChatSessionEvent[];
  completion?: Completion;
}

export function projectTurnRuntimeFact(state: ChatSessionSnapshot, fact: TurnRuntimeFact): TurnRuntimeProjection {
  switch (fact.type) {
    case "turn.completed":
      return state.can(fact) ? { events: [fact], completion: fact } : { events: [] };
    case "turn.started":
    case "auth-recovery.updated":
    case "request.resolved":
      return { events: [fact] };
    default: {
      const events = activityEvents(state, fact);
      if (state.context.activeTurn.authRecovery?.phase === "completed") events.unshift({ type: "auth-recovery.cleared" });
      return { events };
    }
  }
}

function activityEvents(
  state: ChatSessionSnapshot,
  fact: Exclude<TurnRuntimeFact, { type: "turn.completed" | "turn.started" | "auth-recovery.updated" | "request.resolved" }>,
): ChatSessionEvent[] {
  switch (fact.type) {
    case "itemStarted":
    case "itemContentUpdated":
    case "taskProgressUpdated":
    case "autoReviewUpdated":
    case "hookRunObserved":
      return [{ type: "thread-stream.item-upserted", item: fact.item }];
    case "itemCompleted": {
      const events: ChatSessionEvent[] = [{ type: "thread-stream.item-upserted", item: fact.item }];
      if (fact.item.kind === "reasoning") events.push({ type: "thread-stream.reasoning-completed", turnId: fact.turnId });
      return events;
    }
    case "reviewWarning": {
      const turnId = activeTurnId(state.context.activeTurn);
      return [{ type: "thread-stream.item-upserted", item: turnId ? { ...fact.item, turnId } : fact.item }];
    }
    default:
      return [fact];
  }
}
