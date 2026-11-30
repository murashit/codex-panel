import { assign, createActor, setup } from "xstate";
import type { ComposerInputSnapshot } from "../composer/input-snapshot";
import {
  type ChatSessionSnapshot,
  capturePanelTargetLease,
  type PanelTargetLease,
  panelTargetLeaseIsCurrent,
  panelThreadId,
} from "../state/model";

export interface ComposerSubmissionAdoption {
  readonly isCurrent: () => boolean;
  readonly adoptPanelTarget: (targetThreadId: string | null, replacementDraft?: string) => void;
}

export interface ComposerSubmissionClaim extends ComposerSubmissionAdoption {
  readonly text: string;
  readonly inputSnapshot: ComposerInputSnapshot;
  readonly settle: (outcome: "accepted" | "failed", replacementDraft?: string) => void;
}

type TargetAdoption = { targetThreadId: string | null; replacementDraft?: string };

const types: {
  input?: PanelTargetLease;
  context?: { lease: PanelTargetLease; adoption: TargetAdoption | null };
  events?: { type: "expect"; adoption: TargetAdoption } | { type: "adopt"; state: ChatSessionSnapshot } | { type: "settle" };
} = {};
const claimMachine = setup({ types }).createMachine({
  context: ({ input }) => ({ lease: input, adoption: null }),
  initial: "held",
  on: { expect: { target: ".awaitingTarget", actions: assign({ adoption: ({ event }) => event.adoption }) }, settle: ".settled" },
  states: {
    held: {},
    awaitingTarget: {
      on: {
        adopt: {
          target: "held",
          guard: ({ context, event }) => context.adoption?.targetThreadId === panelThreadId(event.state),
          actions: assign({ lease: ({ event }) => capturePanelTargetLease(event.state), adoption: null }),
        },
      },
    },
    settled: { type: "final" },
  },
});
export class SubmissionInput implements ComposerSubmissionClaim {
  private readonly claim;
  constructor(
    readonly text: string,
    readonly inputSnapshot: ComposerInputSnapshot,
    private readonly state: () => ChatSessionSnapshot,
    private readonly finish: (outcome: "accepted" | "failed" | "discarded", replacementDraft?: string) => void,
  ) {
    this.claim = createActor(claimMachine, { input: capturePanelTargetLease(state()) }).start();
  }

  readonly isCurrent = (): boolean =>
    this.claim.getSnapshot().status === "active" && panelTargetLeaseIsCurrent(this.state(), this.claim.getSnapshot().context.lease);

  readonly adoptPanelTarget = (targetThreadId: string | null, replacementDraft?: string): void => {
    this.claim.send({
      type: "expect",
      adoption: replacementDraft === undefined ? { targetThreadId } : { targetThreadId, replacementDraft },
    });
  };

  reconcilePanelTarget(): TargetAdoption | null {
    const snapshot = this.claim.getSnapshot();
    const state = this.state();
    if (snapshot.status === "done" || panelTargetLeaseIsCurrent(state, snapshot.context.lease)) return null;
    const event = { type: "adopt", state } as const;
    if (snapshot.can(event)) {
      this.claim.send(event);
      return snapshot.context.adoption;
    }
    this.settle("failed");
    return null;
  }

  readonly settle = (outcome: "accepted" | "failed", replacementDraft?: string): void => {
    if (this.claim.getSnapshot().status === "done") return;
    const current = this.isCurrent();
    this.claim.send({ type: "settle" });
    this.finish(current ? outcome : "discarded", replacementDraft);
  };
}
