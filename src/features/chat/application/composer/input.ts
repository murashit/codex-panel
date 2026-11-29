import type { Subscription } from "xstate";
import type { SkillMetadata } from "../../../../domain/runtime/catalog";
import type { RuntimePermissionProfileSummary } from "../../../../domain/runtime/permissions";
import { runtimeConfigOrDefault } from "../../../../domain/runtime/settings";
import type { Thread } from "../../../../domain/threads/model";
import { resolveRuntimeControls } from "../../domain/runtime/resolution";
import { activePanelOperationDecision } from "../panel-operation-policy";
import { type ChatRuntimeSharedResources, runtimeSnapshotForSession } from "../runtime/snapshot";
import { type ThreadCommandTarget, threadCommandTargetForDraft } from "../slash-commands/arguments";
import { activePanelOperationForSlashCommandSuggestion } from "../slash-commands/catalog";
import type { ChatSessionActor } from "../state/actor";
import { sessionReply } from "../state/actor";
import {
  activeThreadState,
  type ChatSessionSnapshot,
  capturePanelTargetLease,
  type PanelTargetLease,
  panelTargetLeasesMatch,
} from "../state/model";
import { type ComposerSubmissionClaim, SubmissionInput } from "../submission/input-claim";
import { ComposerAttachmentTransfers } from "./attachment-transfers";
import type { ComposerAttachment, ComposerAttachmentHandler } from "./attachments";
import {
  type ActiveNoteContextReference,
  activeNoteContextReferenceMarker,
  type ComposerContextReferenceProvider,
  type ComposerSelectionEmphasis,
  type SelectionContextReference,
  type SelectionContextSnapshot,
} from "./context-references";
import type { FuzzyMatcher } from "./fuzzy-search";
import type { ComposerInputSnapshot } from "./input-snapshot";
import type { NoteCandidateProvider } from "./note-context";
import { composerContextReferences } from "./prepared-input";
import { type ComposerSelection, collapsedComposerSelection } from "./selection";
import { captureSelectionContext, selectionContextMatches } from "./selection-context";
import {
  applyComposerSuggestionInsertion,
  type ComposerSuggestion,
  composerSuggestionSignature,
  nextComposerSuggestionIndex,
} from "./suggestion";
import { activeComposerSuggestions } from "./suggestions";

export interface ComposerInputOptions {
  fuzzyMatcher: FuzzyMatcher;
  noteCandidateProvider: NoteCandidateProvider;
  contextReferenceProvider: ComposerContextReferenceProvider;
  attachmentHandler: ComposerAttachmentHandler;
  sessionActor: ChatSessionActor;
  referenceActiveNoteOnSend: () => boolean;
  onAttachmentError: (message: string) => void;
  sharedResources: ChatRuntimeSharedResources & {
    skillsSnapshot(): readonly SkillMetadata[] | null;
    permissionProfilesSnapshot(): readonly RuntimePermissionProfileSummary[] | null;
    activeThreadsSnapshot(): readonly Thread[] | null;
    subscribe(listener: () => void): () => void;
  };
  view: {
    selection: () => ComposerSelection | null;
    setSelection: (selection: ComposerSelection | null) => void;
    focus: (options?: { force?: boolean }) => void;
  };
}

interface RetainedComposerSelection extends SelectionContextSnapshot {
  readonly emphasis: ComposerSelectionEmphasis | null;
}

export class ComposerInput {
  private readonly attachmentTransfers: ComposerAttachmentTransfers;
  private attachments: ComposerAttachment[] = [];
  private activeNoteContextSnapshots: ActiveNoteContextReference[] = [];
  private selectionContexts = new Map<string, RetainedComposerSelection>();
  private threadCommandTarget: ThreadCommandTarget | null = null;
  private get submissionInput() {
    return this.state.context.inputClaim;
  }
  private readonly stateSubscription: Subscription;
  private readonly unsubscribeSharedResources: () => void;
  private observedPanelTarget: PanelTargetLease;
  private observedDraft: string;

  constructor(private readonly options: ComposerInputOptions) {
    this.attachmentTransfers = new ComposerAttachmentTransfers({
      attachmentHandler: options.attachmentHandler,
      sessionActor: options.sessionActor,
      selection: options.view.selection,
      setSelection: options.view.setSelection,
      focus: () => {
        options.view.focus({ force: true });
      },
      onDraftReplaced: (draft, attachments) => {
        this.attachments = [...this.attachments, ...attachments];
        this.pruneDraftContext(draft);
      },
      onError: options.onAttachmentError,
    });
    const state = options.sessionActor.getSnapshot();
    this.observedPanelTarget = capturePanelTargetLease(state);
    this.observedDraft = state.context.composer.draft;
    this.stateSubscription = options.sessionActor.subscribe(() => {
      this.reconcilePanelTarget();
    });
    this.unsubscribeSharedResources = options.sharedResources.subscribe(() => {
      if (options.view.selection()) this.updateSuggestions();
    });
  }

  private get state(): ChatSessionSnapshot {
    return this.options.sessionActor.getSnapshot();
  }

  get editable(): boolean {
    return !this.state.context.pendingSubmission && activePanelOperationDecision(this.state, "submit").kind !== "blocked";
  }

  get draft(): string {
    return this.options.view.selection()?.value ?? this.state.context.composer.draft;
  }

  setDraft(
    text: string,
    options: {
      focus?: boolean;
      clearSuggestions?: boolean;
      preserveContext?: boolean;
      threadCommandTarget?: ThreadCommandTarget | null;
    } = {},
  ): void {
    if ("threadCommandTarget" in options) this.threadCommandTarget = options.threadCommandTarget ?? null;
    this.pruneThreadCommandTarget(text);
    if (!options.preserveContext) {
      this.pruneDraftContext(text);
    }
    this.options.sessionActor.send({
      type: "composer.draft-set",
      draft: text,
      ...(options.clearSuggestions === undefined ? {} : { clearSuggestions: options.clearSuggestions }),
    });
    if (options.focus) this.options.view.focus();
  }

  dispose(): void {
    this.submissionInput?.settle("accepted");
    this.stateSubscription.unsubscribe();
    this.unsubscribeSharedResources();
    this.attachmentTransfers.dispose();
    this.clearSelectionContexts();
    this.threadCommandTarget = null;
    this.options.noteCandidateProvider.dispose();
    this.options.contextReferenceProvider.dispose();
  }

  captureInputSnapshot(): ComposerInputSnapshot {
    const threadCommandTarget = threadCommandTargetForDraft(this.draft, this.threadCommandTarget);
    return {
      availableSkills: this.options.sharedResources.skillsSnapshot() ?? [],
      referenceActiveNoteOnSend: this.options.referenceActiveNoteOnSend(),
      contextReferences: this.options.contextReferenceProvider.contextReferences(),
      activeNoteSnapshots: [...this.activeNoteContextSnapshots],
      selectionSnapshots: this.selectionSnapshots(),
      attachments: [...this.attachments],
      ...(threadCommandTarget ? { threadCommandTarget } : {}),
    };
  }

  async claimSubmission(): Promise<ComposerSubmissionClaim | null> {
    if (this.submissionInput) return null;
    const text = this.draft;
    if (!text.trim()) return null;
    const inputSnapshot = this.captureInputSnapshot();
    return this.claimInput(text, inputSnapshot, true, true);
  }

  async claimTextSubmission(text: string, options: { restoreOnFailure?: boolean } = {}): Promise<ComposerSubmissionClaim | null> {
    if (this.submissionInput || !text.trim()) return null;
    return this.claimInput(
      text,
      {
        availableSkills: [],
        referenceActiveNoteOnSend: false,
        contextReferences: { activeNote: null, selection: null },
        activeNoteSnapshots: [],
        selectionSnapshots: [],
        attachments: [],
      },
      false,
      options.restoreOnFailure,
    );
  }

  private async claimInput(
    text: string,
    inputSnapshot: ComposerInputSnapshot,
    consumeDraft: boolean,
    restoreOnFailure = true,
  ): Promise<ComposerSubmissionClaim | null> {
    let claimedSelectionContexts = new Map<string, RetainedComposerSelection>();
    const claim = new SubmissionInput(
      text,
      inputSnapshot,
      () => this.state,
      (outcome, replacementDraft) => {
        try {
          if (outcome !== "failed" || !restoreOnFailure) {
            releaseSelectionContexts(claimedSelectionContexts);
            if (outcome === "accepted" && replacementDraft !== undefined) {
              this.setDraft(prependClaimedDraft(replacementDraft, this.draft), {
                focus: true,
                clearSuggestions: true,
                preserveContext: true,
              });
            }
            return;
          }

          const restoredDraft = prependClaimedDraft(text, this.draft);
          this.attachments = mergeByMarker(inputSnapshot.attachments, this.attachments, (attachment) => attachment.marker);
          this.activeNoteContextSnapshots = mergeByMarker(
            inputSnapshot.activeNoteSnapshots,
            this.activeNoteContextSnapshots,
            activeNoteContextReferenceMarker,
          );
          this.setDraft(restoredDraft, {
            focus: true,
            clearSuggestions: true,
            preserveContext: true,
            threadCommandTarget: inputSnapshot.threadCommandTarget ?? this.threadCommandTarget,
          });
          this.restoreClaimedSelectionContexts(claimedSelectionContexts);
        } finally {
          this.options.sessionActor.send({ type: "input.released", claim });
        }
      },
    );
    const receipt = sessionReply(false);
    this.options.sessionActor.send({
      type: "input.claimed",
      claim,
      revision: this.state.context.panelTargetRevision,
      ...(consumeDraft && { draft: this.state.context.composer.draft }),
      onAccepted: () => {
        if (consumeDraft) {
          claimedSelectionContexts = this.takeSelectionContexts();
          this.attachments = [];
          this.activeNoteContextSnapshots = [];
          this.threadCommandTarget = null;
        }
        receipt.resolve(true);
      },
    });
    return receipt.afterDispatch((accepted) => (accepted && this.submissionInput === claim && claim.isCurrent() ? claim : null));
  }

  isSubmissionPreparing(): boolean {
    return this.submissionInput !== null;
  }

  failActiveSubmissionClaim(): void {
    this.submissionInput?.settle("failed");
  }

  private reconcilePanelTarget(): void {
    const state = this.state;
    const panelTarget = capturePanelTargetLease(state);
    if (panelTargetLeasesMatch(panelTarget, this.observedPanelTarget)) {
      this.observedDraft = state.context.composer.draft;
      this.attachmentTransfers.reconcileDraft();
      return;
    }

    const carriedDraft = this.observedDraft;
    this.observedPanelTarget = panelTarget;
    this.observedDraft = state.context.composer.draft;

    const adoption = this.submissionInput?.reconcilePanelTarget();
    if (adoption) {
      const { replacementDraft } = adoption;
      const adoptedDraft = replacementDraft === undefined ? carriedDraft : prependClaimedDraft(replacementDraft, carriedDraft);
      this.pruneThreadCommandTarget(adoptedDraft);
      this.attachmentTransfers.reconcileDraft(adoptedDraft);
      return;
    }

    this.attachmentTransfers.reset();
    this.attachments = [];
    this.activeNoteContextSnapshots = [];
    this.clearSelectionContexts();
    this.threadCommandTarget = null;
  }

  updateSuggestions(): void {
    if (!this.editable) return;
    const { suggestions, selected, dismissedSignature } = this.inputSuggestionState();
    this.options.sessionActor.send({
      type: "composer.suggestions-set",
      suggestions,
      selected: dismissedSignature === null ? selected : this.state.context.composer.suggestSelected,
    });
  }

  editDraft(value: string): void {
    if (!this.editable) return;
    this.pruneThreadCommandTarget(value);
    this.pruneDraftContext(value);
    const suggestionState = this.inputSuggestionState();
    this.options.sessionActor.send({
      type: "composer.input-set",
      draft: value,
      suggestions: suggestionState.suggestions,
      selected: suggestionState.selected,
      dismissedSignature: suggestionState.dismissedSignature,
    });
  }

  private inputSuggestionState(): {
    suggestions: readonly ComposerSuggestion[];
    selected: number;
    dismissedSignature: string | null;
  } {
    const selection = this.options.view.selection();
    if (!selection) return { suggestions: [], selected: 0, dismissedSignature: null };
    const signature = this.suggestionSignature();
    const state = this.state;
    if (state.context.composer.suggestionsDismissedSignature === signature) {
      return { suggestions: [], selected: 0, dismissedSignature: signature };
    }
    const suggestions = this.activeSuggestions(selection.value.slice(0, selection.start), state);
    return {
      suggestions,
      selected: state.context.composer.suggestSelected >= suggestions.length ? 0 : state.context.composer.suggestSelected,
      dismissedSignature: null,
    };
  }

  private activeSuggestions(beforeCursor: string, state: ChatSessionSnapshot): readonly ComposerSuggestion[] {
    return activeComposerSuggestions(
      beforeCursor,
      () => this.options.noteCandidateProvider.candidates(),
      this.options.sharedResources.skillsSnapshot() ?? [],
      this.options.sharedResources.activeThreadsSnapshot() ?? [],
      this.options.sharedResources.modelsSnapshot() ?? [],
      this.currentModelForSuggestions(),
      {
        activeThreadId: activeThreadState(state)?.id ?? null,
        slashCommandAvailable: (command) => {
          if (activePanelOperationDecision(state, "submit").kind === "blocked") return false;
          if (command === "fast") {
            const snapshot = runtimeSnapshotForSession(state, this.options.sharedResources);
            const config = runtimeConfigOrDefault(this.options.sharedResources.runtimeConfigSnapshot());
            if (!resolveRuntimeControls(snapshot, config).fastMode.available) return false;
          }
          const operation = activePanelOperationForSlashCommandSuggestion(command);
          return !operation || activePanelOperationDecision(state, operation).kind === "allowed";
        },
        contextReferences: this.contextReferences(),
        dailyNoteReferences: () => this.options.noteCandidateProvider.dailyNoteReferences(),
        permissionProfiles: this.options.sharedResources.permissionProfilesSnapshot() ?? [],
        tagCandidates: () => this.options.noteCandidateProvider.tags(),
        fuzzyMatcher: this.options.fuzzyMatcher,
      },
    );
  }

  selectSuggestion(index: number): void {
    if (!this.editable) return;
    if (this.state.context.composer.suggestSelected === index) return;
    this.options.sessionActor.send({
      type: "composer.suggestions-set",
      suggestions: this.state.context.composer.suggestions,
      selected: index,
    });
  }

  insertSuggestion(suggestion: ComposerSuggestion | undefined, activation: "enter" | "tab" = "enter"): void {
    if (!this.editable) return;
    if (!suggestion) return;
    const source = this.options.view.selection();
    if (!source) return;

    if (suggestion.activeNoteContext) {
      const activeNote = this.options.contextReferenceProvider.contextReferences().activeNote;
      if (!activeNote) {
        this.updateSuggestions();
        return;
      }
      suggestion = { ...suggestion, activeNoteContext: activeNote, replacement: activeNoteContextReferenceMarker(activeNote) };
    }

    const selection = suggestion.selectionContext;
    if (selection?.range === null) {
      const current = this.options.contextReferenceProvider.contextReferences().selection;
      if (current?.range !== null || current.selectionId !== selection.selectionId || current.path !== selection.path) {
        this.updateSuggestions();
        return;
      }
    }

    const snapshot = selection
      ? captureSelectionContext(selection, [
          ...this.selectionSnapshots(),
          ...(this.submissionInput?.inputSnapshot.selectionSnapshots ?? []),
        ])
      : null;
    const insertion = applyComposerSuggestionInsertion(
      source.value,
      source.start,
      snapshot ? { ...suggestion, replacement: snapshot.marker } : suggestion,
      { activation },
    );
    this.threadCommandTarget = suggestion.threadCommandTarget ?? threadCommandTargetForDraft(insertion.value, this.threadCommandTarget);
    if (suggestion.activeNoteContext) this.rememberActiveNoteContextSnapshot(suggestion.activeNoteContext);
    if (snapshot && selection) this.rememberSelectionContextSnapshot(snapshot, selection);
    this.pruneActiveNoteContextSnapshots(insertion.value);
    this.pruneSelectionContextSnapshots(insertion.value);

    this.options.view.setSelection(collapsedComposerSelection(insertion.value, insertion.cursor));
    this.options.sessionActor.send({ type: "composer.draft-set", draft: insertion.value, clearSuggestions: true });
    this.options.view.focus({ force: true });
  }

  dismissSuggestions(): void {
    this.options.sessionActor.send({
      type: "composer.suggestions-set",
      suggestions: [],
      selected: 0,
      dismissedSignature: this.suggestionSignature(),
    });
  }

  private suggestionSignature(): string | null {
    const selection = this.options.view.selection();
    return selection ? composerSuggestionSignature(selection.value, selection.start) : null;
  }

  private currentModelForSuggestions(): string | null {
    const state = this.state;
    const config = runtimeConfigOrDefault(this.options.sharedResources.runtimeConfigSnapshot());
    return resolveRuntimeControls(runtimeSnapshotForSession(state, this.options.sharedResources), config).model.effective;
  }

  private contextReferences() {
    return composerContextReferences(this.captureInputSnapshot());
  }

  private rememberActiveNoteContextSnapshot(activeNote: ActiveNoteContextReference): void {
    const marker = activeNoteContextReferenceMarker(activeNote);
    this.activeNoteContextSnapshots = [
      ...this.activeNoteContextSnapshots.filter((snapshot) => activeNoteContextReferenceMarker(snapshot) !== marker),
      activeNote,
    ];
  }

  private rememberSelectionContextSnapshot(snapshot: SelectionContextSnapshot, selection: SelectionContextReference): void {
    const { marker } = snapshot;
    this.selectionContexts.get(marker)?.emphasis?.release();
    this.selectionContexts.delete(marker);
    const emphasis = this.options.contextReferenceProvider.retainSelectionEmphasis(selection);
    this.selectionContexts.set(marker, { ...snapshot, emphasis });
  }

  private pruneSelectionContextSnapshots(text: string): void {
    const retained = new Set(selectionContextMatches(text, this.selectionSnapshots()).matches.map((match) => match.snapshot.marker));
    for (const [marker, selection] of this.selectionContexts) {
      if (retained.has(marker)) continue;
      selection.emphasis?.release();
      this.selectionContexts.delete(marker);
    }
  }

  private selectionSnapshots(): SelectionContextSnapshot[] {
    return [...this.selectionContexts.values()].map(({ reference, marker }) => ({ reference, marker }));
  }

  private clearSelectionContexts(): void {
    releaseSelectionContexts(this.selectionContexts);
  }

  private takeSelectionContexts(): Map<string, RetainedComposerSelection> {
    const contexts = this.selectionContexts;
    this.selectionContexts = new Map();
    for (const selection of contexts.values()) selection.emphasis?.setEnabled(false);
    return contexts;
  }

  private restoreClaimedSelectionContexts(claimed: Map<string, RetainedComposerSelection>): void {
    const current = this.selectionContexts;
    const restored = new Map<string, RetainedComposerSelection>();
    for (const [marker, selection] of claimed) {
      const currentSelection = current.get(marker);
      if (currentSelection) {
        selection.emphasis?.release();
        restored.set(marker, currentSelection);
      } else {
        selection.emphasis?.setEnabled(true);
        restored.set(marker, selection);
      }
    }
    for (const [marker, selection] of current) {
      if (!restored.has(marker)) restored.set(marker, selection);
    }
    this.selectionContexts = restored;
    claimed.clear();
    current.clear();
  }

  private pruneAttachments(draft: string): void {
    this.attachments = this.attachments
      .filter((attachment) => draft.includes(attachment.marker))
      .sort((left, right) => draft.indexOf(left.marker) - draft.indexOf(right.marker));
  }

  private pruneActiveNoteContextSnapshots(text: string): void {
    this.activeNoteContextSnapshots = this.activeNoteContextSnapshots.filter((activeNote) =>
      text.includes(activeNoteContextReferenceMarker(activeNote)),
    );
  }

  private pruneThreadCommandTarget(text: string): void {
    this.threadCommandTarget = threadCommandTargetForDraft(text, this.threadCommandTarget);
  }

  private pruneDraftContext(text: string): void {
    this.pruneAttachments(text);
    this.pruneActiveNoteContextSnapshots(text);
    this.pruneSelectionContextSnapshots(text);
  }

  navigateSuggestions(direction: 1 | -1): void {
    const state = this.state.context.composer;
    this.selectSuggestion(nextComposerSuggestionIndex(state.suggestSelected, state.suggestions.length, direction));
  }

  transferAttachments(files: readonly File[]): void {
    if (this.editable) this.attachmentTransfers.transfer(files);
  }

  attachmentSaveBlocksSubmit(canInterrupt: boolean): boolean {
    return this.attachmentTransfers.blocksSubmission(canInterrupt);
  }
}

function mergeByMarker<T>(claimed: readonly T[], current: readonly T[], marker: (value: T) => string): T[] {
  const merged = new Map<string, T>();
  for (const value of claimed) merged.set(marker(value), value);
  for (const value of current) merged.set(marker(value), value);
  return [...merged.values()];
}

function releaseSelectionContexts(contexts: Map<string, RetainedComposerSelection>): void {
  for (const selection of contexts.values()) selection.emphasis?.release();
  contexts.clear();
}

function prependClaimedDraft(claimed: string, current: string): string {
  return current.trim().length > 0 ? `${claimed}\n\n${current}` : claimed;
}
