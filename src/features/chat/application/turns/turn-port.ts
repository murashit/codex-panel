import type { TurnSteerRequest, TurnSubmission } from "../../../../domain/input/input";
import type { EffectOutcome } from "../effect-outcome";

interface ChatTurnStartResult {
  turnId: string;
}

type ChatTurnSteerOutcome =
  | EffectOutcome<void>
  | { readonly kind: "failed"; readonly error: unknown }
  | { readonly kind: "delivery-unknown" };

export interface ChatTurnPort {
  startTurn(request: TurnSubmission): Promise<EffectOutcome<ChatTurnStartResult>>;
  steerTurn(request: TurnSteerRequest): Promise<ChatTurnSteerOutcome>;
  interruptTurn(threadId: string, turnId: string): Promise<boolean>;
}
