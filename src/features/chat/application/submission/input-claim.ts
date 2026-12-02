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

export class SubmissionInput implements ComposerSubmissionClaim {
  private lease: PanelTargetLease | null;
  private adoption: TargetAdoption | null = null;

  constructor(
    readonly text: string,
    readonly inputSnapshot: ComposerInputSnapshot,
    private readonly state: () => ChatSessionSnapshot,
    private readonly finish: (outcome: "accepted" | "failed" | "discarded", replacementDraft?: string) => void,
  ) {
    this.lease = capturePanelTargetLease(state());
  }

  readonly isCurrent = (): boolean => this.lease !== null && panelTargetLeaseIsCurrent(this.state(), this.lease);

  readonly adoptPanelTarget = (targetThreadId: string | null, replacementDraft?: string): void => {
    if (this.lease) this.adoption = { targetThreadId, replacementDraft };
  };

  reconcilePanelTarget(): TargetAdoption | null {
    const state = this.state();
    if (!this.lease || panelTargetLeaseIsCurrent(state, this.lease)) return null;
    const adoption = this.adoption;
    if (adoption && adoption.targetThreadId === panelThreadId(state)) {
      this.lease = capturePanelTargetLease(state);
      this.adoption = null;
      return adoption;
    }
    this.settle("failed");
    return null;
  }

  readonly settle = (outcome: "accepted" | "failed", replacementDraft?: string): void => {
    if (!this.lease) return;
    const current = this.isCurrent();
    this.lease = null;
    this.finish(current ? outcome : "discarded", replacementDraft);
  };
}
