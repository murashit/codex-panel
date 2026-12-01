import { type Editor, Notice } from "obsidian";
import type { TargetedKeyboardEvent, ComponentChild as UiNode } from "preact";
import { createActor } from "xstate";
import { isComposerSendKey, type SendShortcut } from "../../domain/input/send-shortcut";
import { DiffLineList } from "../../shared/ui/diff-view";
import { listenDomEscapeKey, listenDomEvent, listenOutsideDomEvent } from "../../shared/ui/events.dom";
import { IconButton } from "../../shared/ui/icon.dom";
import { unmountUiRoot } from "../../shared/ui/preact-root.dom";
import { renderObsidianUiRoot } from "../../shared/ui/preact-root.obsidian";
import { syncTextareaHeight } from "../../shared/ui/textarea-autogrow.measure";
import { textareaCursorAtVisualBoundary } from "../../shared/ui/textarea-caret.measure";
import { buildSelectionDiffLines } from "./diff";
import { selectionRewriteMachine } from "./machine";
import type { GenerateSelectionRewrite, SelectionRewriteRuntimeSettings } from "./port";
import { positionSelectionRewritePopover } from "./position.dom";
import type { SelectionRewriteInput } from "./prompt";

import type { RewriteTarget } from "./target.obsidian";

type SelectionRewriteInstructionHistoryDirection = -1 | 1;

const POPOVER_MARGIN = 8;
const MAX_INSTRUCTION_HISTORY = 20;
const instructionHistory: string[] = [];

interface RewriteStatus {
  text: string;
  active: boolean;
}

function isSelectionRewriteActionKey(event: KeyboardEvent): boolean {
  return event.key === "Enter" && !event.isComposing && !event.shiftKey && !event.altKey;
}

export interface SelectionRewritePopoverOptions {
  editor: Editor;
  target: RewriteTarget;
  runtimeSettings: () => SelectionRewriteRuntimeSettings;
  sendShortcut: () => SendShortcut;
  input: SelectionRewriteInput;
  generateRewrite: GenerateSelectionRewrite;
  viewDocument: Document;
  viewWindow: Window;
}

type Cleanup = () => void;

interface SelectionRewriteElements {
  root: HTMLElement;
  instruction: HTMLTextAreaElement | null;
  applyButton: HTMLButtonElement | null;
}

export interface SelectionRewritePopoverHandle {
  close(): void;
}

export function openSelectionRewritePopover(options: SelectionRewritePopoverOptions): SelectionRewritePopoverHandle {
  let popover: SelectionRewritePopover | null = new SelectionRewritePopover(options, () => {
    popover = null;
  });
  popover.open();
  return { close: () => popover?.close() };
}

class SelectionRewritePopover {
  private readonly workflow;
  private elements: SelectionRewriteElements | null = null;
  private readonly cleanups: Cleanup[] = [];
  private historyCursor: number | null = null;
  private historyDraft = "";
  private instructionDraft = "";
  constructor(
    private readonly options: SelectionRewritePopoverOptions,
    private readonly onClose: () => void,
  ) {
    this.workflow = createActor(selectionRewriteMachine, { input: options });
  }

  open(): void {
    const elements = this.createElements();
    this.elements = elements;

    const position = () => {
      this.position();
    };
    const close = () => {
      this.close();
    };
    this.cleanups.push(
      listenDomEvent(this.options.viewWindow, "resize", position),
      listenDomEvent(this.options.viewWindow, "scroll", position, true),
      listenDomEscapeKey(this.options.viewDocument, (event) => {
        event.preventDefault();
        close();
      }),
      listenOutsideDomEvent(elements.root, "pointerdown", close, true),
    );

    this.workflow.subscribe((state) => {
      this.renderView();
      if (state.matches("editing")) this.syncInstructionHeight();
      if (state.matches("preview")) this.focusApplyButton();
      this.position();
    });
    this.workflow.start();
    elements.instruction?.focus();
  }

  close(): void {
    const elements = this.elements;
    if (!elements) return;
    this.elements = null;
    this.workflow.stop();
    for (const cleanup of this.cleanups.splice(0)) cleanup();
    unmountUiRoot(elements.root);
    elements.root.remove();
    this.options.target.release();
    this.onClose();
  }

  private generate(): void {
    if (!this.elements || this.workflow.getSnapshot().matches("generating")) return;
    if (!this.options.target.resolve()) {
      this.reportChangedSelection();
      return;
    }
    const instruction = this.instructionDraft.trim();
    if (!instruction) {
      new Notice("Enter a rewrite instruction first.");
      this.elements.instruction?.focus();
      return;
    }

    rememberInstruction(instruction);
    this.historyCursor = null;
    this.historyDraft = "";
    this.workflow.send({ type: "generate", instruction });
  }

  private createElements(): SelectionRewriteElements {
    const root = this.options.viewDocument.body.createDiv({ cls: "codex-panel-selection-rewrite" });
    root.setAttr("role", "dialog");
    return { root, instruction: null, applyButton: null };
  }

  private apply(): void {
    const replacement = this.workflow.getSnapshot().context.replacementText;
    if (replacement === null) return;

    const { editor } = this.options;
    const input = this.options.input;
    const range = this.options.target.resolve();
    if (!range || editor.getRange(range.from, range.to) !== input.originalText) {
      this.reportChangedSelection();
      return;
    }

    editor.replaceRange(replacement, range.from, range.to, "codex-panel-rewrite");
    this.close();
  }

  private reportChangedSelection(): void {
    const message = "Selection changed. Select the text again and reopen Rewrite selection.";
    new Notice(message);
    this.workflow.send({ type: "warning", message });
  }

  private focusApplyButton(): void {
    if (!this.elements?.applyButton || this.elements.applyButton.disabled) return;
    this.elements.applyButton.focus({ preventScroll: true });
  }

  private syncInstructionHeight(): void {
    const instruction = this.elements?.instruction ?? null;
    syncTextareaHeight(instruction, {
      minHeightFallback: 26,
      maxHeightFallback: instruction ? Math.min(180, instruction.win.innerHeight * 0.3) : 180,
    });
  }

  private position(): void {
    if (!this.elements) return;
    if (!positionSelectionRewritePopover(this.elements.root, this.options.editor, this.options.viewWindow, POPOVER_MARGIN)) this.close();
  }

  private renderView(): void {
    const elements = this.elements;
    if (!elements) return;
    const snapshot = this.workflow.getSnapshot();
    const state = snapshot.context;
    const replacement = state.replacementText;
    const generating = snapshot.matches("generating");
    const hasReplacement = replacement !== null;
    const streamPreview = state.streamText.trim();
    const diffLines = replacement === null ? null : buildSelectionDiffLines(this.options.input.originalText, replacement);
    renderObsidianUiRoot(
      elements.root,
      <>
        <div className="codex-panel-selection-rewrite__prompt-row">
          <div className="codex-panel-ui__text-input-frame codex-panel-selection-rewrite__composer-frame">
            <textarea
              ref={(el) => {
                elements.instruction = el;
              }}
              className="codex-panel-ui__text-input codex-panel-selection-rewrite__instruction"
              disabled={generating}
              onInput={(event) => {
                this.instructionDraft = event.currentTarget.value;
                this.historyDraft = this.historyCursor === null ? "" : this.instructionDraft;
                this.refreshInstruction();
              }}
              onKeyDown={(event) => {
                this.handleInstructionKey(event);
              }}
              placeholder="How should Codex rewrite this selection?"
              value={this.instructionDraft}
            />
            <IconButton
              icon="sparkles"
              label={hasReplacement ? "Regenerate" : "Generate"}
              className="clickable-icon codex-panel-ui__icon-button codex-panel-selection-rewrite__icon-button"
              disabled={generating || !this.instructionDraft.trim()}
              onClick={() => {
                this.generate();
              }}
            />
          </div>
        </div>
        <SelectionRewriteStatus status={{ text: state.message, active: generating }} />
        <pre className={`codex-panel-selection-rewrite__stream-preview${streamPreview ? "" : " is-hidden"}`}>{streamPreview}</pre>
        <div className={`codex-panel-selection-rewrite__result${hasReplacement ? "" : " is-hidden"}`}>
          <div className="codex-panel-selection-rewrite__diff">
            {diffLines ? <DiffLineList lines={diffLines} className="codex-panel-selection-rewrite__diff-body" /> : null}
          </div>
          <div className="codex-panel-selection-rewrite__result-actions">
            <IconButton
              buttonRef={(el) => {
                elements.applyButton = el;
              }}
              icon="check"
              label="Apply"
              className={`clickable-icon codex-panel-ui__icon-button codex-panel-selection-rewrite__icon-button${
                hasReplacement ? "" : " is-hidden"
              }`}
              disabled={generating || !hasReplacement}
              onClick={() => {
                this.apply();
              }}
              onKeyDown={(event) => {
                if (isSelectionRewriteActionKey(event)) {
                  event.preventDefault();
                  this.apply();
                }
              }}
            />
          </div>
        </div>
        {state.debugText ? (
          <details className="codex-panel-selection-rewrite__debug">
            <summary tabIndex={-1}>Debug output</summary>
            <pre>{state.debugText}</pre>
          </details>
        ) : null}
      </>,
    );
  }

  private refreshInstruction() {
    this.renderView();
    this.syncInstructionHeight();
    this.position();
  }

  private handleInstructionKey(event: TargetedKeyboardEvent<HTMLTextAreaElement>) {
    if (this.handleInstructionHistoryKeyDown(event.currentTarget, event)) return;
    const hasReplacement = this.workflow.getSnapshot().context.replacementText !== null;
    if (!(hasReplacement ? isSelectionRewriteActionKey(event) : isComposerSendKey(event, this.options.sendShortcut()))) return;
    event.preventDefault();
    event.stopPropagation();
    this.generate();
  }

  private handleInstructionHistoryKeyDown(instruction: HTMLTextAreaElement, event: TargetedKeyboardEvent<HTMLTextAreaElement>): boolean {
    const direction = selectionRewriteInstructionHistoryDirection(event, instruction);
    if (direction === null || !this.navigateInstructionHistory(direction)) return false;

    event.preventDefault();
    event.stopPropagation();
    this.refreshInstruction();
    this.focusInstructionEnd();
    return true;
  }

  private navigateInstructionHistory(direction: SelectionRewriteInstructionHistoryDirection): boolean {
    if (instructionHistory.length === 0) return false;

    if (this.historyCursor === null) {
      if (direction === 1) return false;
      this.historyCursor = instructionHistory.length;
      this.historyDraft = this.instructionDraft;
    }

    const next = this.historyCursor + direction;
    if (next < 0) return false;
    this.historyCursor = next < instructionHistory.length ? next : null;
    this.instructionDraft = instructionHistory[next] ?? this.historyDraft;
    if (this.historyCursor === null) this.historyDraft = "";
    return true;
  }

  private focusInstructionEnd(): void {
    const instruction = this.elements?.instruction;
    if (!instruction) return;
    const cursor = instruction.value.length;
    instruction.focus({ preventScroll: true });
    instruction.setSelectionRange(cursor, cursor);
  }
}

function selectionRewriteInstructionHistoryDirection(
  event: TargetedKeyboardEvent<HTMLTextAreaElement>,
  instruction: HTMLTextAreaElement,
): SelectionRewriteInstructionHistoryDirection | null {
  if (event.isComposing || event.metaKey || event.altKey || event.shiftKey) return null;

  const direction = selectionRewriteInstructionHistoryKeyDirection(event);
  if (direction === null) return null;
  if (!selectionRewriteInstructionCursorOnLogicalBoundary(direction, instruction)) return null;
  return textareaCursorAtVisualBoundary(direction, instruction) ? direction : null;
}

function selectionRewriteInstructionHistoryKeyDirection(
  event: TargetedKeyboardEvent<HTMLTextAreaElement>,
): SelectionRewriteInstructionHistoryDirection | null {
  if (!event.ctrlKey) {
    if (event.key === "ArrowUp") return -1;
    if (event.key === "ArrowDown") return 1;
    return null;
  }

  const key = event.key.toLowerCase();
  if (key === "p") return -1;
  if (key === "n") return 1;
  return null;
}

function selectionRewriteInstructionCursorOnLogicalBoundary(
  direction: SelectionRewriteInstructionHistoryDirection,
  instruction: HTMLTextAreaElement,
): boolean {
  if (instruction.selectionStart !== instruction.selectionEnd) return false;
  return direction === -1
    ? !instruction.value.slice(0, instruction.selectionStart).includes("\n")
    : !instruction.value.slice(instruction.selectionEnd).includes("\n");
}

function SelectionRewriteStatus({ status }: { status: RewriteStatus }): UiNode {
  const { text, active } = status;
  if (!text && !active) return <div className="codex-panel-selection-rewrite__status" />;
  return (
    <div className={`codex-panel-selection-rewrite__status${active ? " is-active" : ""}`}>
      <span>{text}</span>
      {active ? (
        <span className="codex-panel-ui__activity-dots">
          <span>.</span>
          <span>.</span>
          <span>.</span>
        </span>
      ) : null}
    </div>
  );
}

function rememberInstruction(instruction: string): void {
  const existingIndex = instructionHistory.indexOf(instruction);
  if (existingIndex !== -1) instructionHistory.splice(existingIndex, 1);
  instructionHistory.push(instruction);
  if (instructionHistory.length > MAX_INSTRUCTION_HISTORY) {
    instructionHistory.splice(0, instructionHistory.length - MAX_INSTRUCTION_HISTORY);
  }
}
