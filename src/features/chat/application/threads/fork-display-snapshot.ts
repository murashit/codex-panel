import type { ThreadForkPosition } from "../../../../domain/threads/fork";
import { ThreadTranscript } from "../../domain/thread-stream/transcript";
import type { ChatThreadStreamState } from "../state/thread-stream";
import { threadTranscript } from "../state/thread-stream";

export type ForkDisplayBoundary = { readonly kind: "latest" } | ThreadForkPosition;

export interface ForkDisplaySnapshot {
  readonly historyCursor?: string | null;
  readonly history: ThreadTranscript;
  readonly turnDiffs: ReadonlyMap<string, string>;
}

export function captureForkDisplaySnapshot(state: ChatThreadStreamState, boundary: ForkDisplayBoundary): ForkDisplaySnapshot {
  const turns = threadTranscript(state).turns;
  const index = boundary.kind === "latest" ? turns.length : turns.findIndex((turn) => turn.id === boundary.turnId);
  const end = boundary.kind === "through-turn" ? index + 1 : Math.max(0, index);
  const history = new ThreadTranscript(turns.slice(0, end));
  const retained = new Set(history.entries.map((turn) => turn.id));
  return {
    history,
    historyCursor: index < 0 ? null : state.historyCursor,
    turnDiffs: new Map([...state.turnDiffs].filter(([id]) => retained.has(id))),
  };
}
