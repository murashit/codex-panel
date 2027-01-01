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

type TargetAdoption = { targetThreadId: string | null; replacementDraft?: string | undefined };

interface ClaimTarget {
  readonly lease: PanelTargetLease;
  readonly adoption?: TargetAdoption;
}

function targetDecision(target: ClaimTarget, state: ChatSessionSnapshot) {
  if (panelTargetLeaseIsCurrent(state, target.lease)) return "retain";
  if (target.adoption && target.adoption.targetThreadId === panelThreadId(state)) return target.adoption;
  return "discard";
}

export class SubmissionInput implements ComposerSubmissionClaim {
  readonly id = Symbol();
  private target: ClaimTarget | null;

  constructor(
    readonly text: string,
    readonly inputSnapshot: ComposerInputSnapshot,
    private readonly state: () => ChatSessionSnapshot,
    private readonly finish: (outcome: "accepted" | "failed" | "discarded", replacementDraft?: string) => void,
  ) {
    this.target = { lease: capturePanelTargetLease(state()) };
  }

  readonly isCurrent = (): boolean => this.target !== null && panelTargetLeaseIsCurrent(this.state(), this.target.lease);

  readonly adoptPanelTarget = (targetThreadId: string | null, replacementDraft?: string): void => {
    if (this.target) this.target = { ...this.target, adoption: { targetThreadId, replacementDraft } };
  };

  reconcilePanelTarget(): TargetAdoption | null {
    if (!this.target) return null;
    const state = this.state();
    const decision = targetDecision(this.target, state);
    if (decision === "retain") return null;
    if (decision === "discard") {
      this.settle("failed");
      return null;
    }
    this.target = { lease: capturePanelTargetLease(state) };
    return decision;
  }

  readonly settle = (outcome: "accepted" | "failed", replacementDraft?: string): void => {
    if (!this.target) return;
    const current = this.isCurrent();
    this.target = null;
    this.finish(current ? outcome : "discarded", replacementDraft);
  };
}
