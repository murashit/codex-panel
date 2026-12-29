import type { InputHTMLAttributes, TargetedCompositionEvent, ComponentChild as UiNode } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";
import { hasPendingRequests } from "../../domain/pending-requests/aggregate";
import { contentForPendingMcpElicitation } from "../../domain/pending-requests/mcp-elicitation";
import type {
  PendingMcpElicitationField,
  PendingApproval,
  PendingMcpElicitation,
  PendingRequestId,
  PendingUserInput,
  PendingUserInputQuestion,
} from "../../domain/pending-requests/model";
import { approvalDetailsDisclosureId, defaultPendingApprovalOptions, userInputAnswer } from "../../domain/pending-requests/model";
import type { PendingRequestBlockActions, PendingRequestBlockContext } from "./context";
import type { PendingRequestBlockSnapshot } from "./model";
import { approvalActionClassName, mcpRequestTitle, mcpElicitationValidationMessage } from "./pending-requests";
import { createStatusStreamItemClassName } from "./status";

const OPTIONAL_INPUT_COUNTDOWN_VISIBLE_MS = 30_000;

function focusPendingRequestControl(container: HTMLElement | null): void {
  if (!container) return;
  for (const selector of [
    ".codex-panel__user-input-radio:checked",
    ".codex-panel__user-input-text",
    ".codex-panel__mcp-elicitation-input",
    ".codex-panel__mcp-elicitation-checkbox",
    ".codex-panel__mcp-elicitation-radio:checked",
    ".codex-panel__mcp-elicitation-radio",
    ".codex-panel__user-input-radio",
    ".codex-panel__pending-request-button.mod-cta",
    ".codex-panel__pending-request-button",
  ]) {
    const target = container.querySelector<HTMLElement>(selector);
    if (!target) continue;
    target.focus({ preventScroll: true });
    return;
  }
}

interface PendingRequestBlockProps extends PendingRequestBlockContext {
  snapshot: PendingRequestBlockSnapshot;
  autoFocusSignature: string;
}

export function pendingRequestBlockNode(input: PendingRequestBlockProps): UiNode {
  return <PendingRequestBlock {...input} />;
}

function PendingRequestBlock({
  snapshot: { requests, approvalDetails, mcpScopes },
  actions,
  consumeAutoFocus,
  autoFocusSignature,
  controlNamespace,
}: PendingRequestBlockProps): UiNode {
  const requestRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    if (!consumeAutoFocus()) return;
    focusPendingRequestControl(requestRef.current);
  }, [consumeAutoFocus, autoFocusSignature]);
  if (!hasPendingRequests(requests)) return null;
  return (
    <div ref={requestRef} className={createStatusStreamItemClassName("codex-panel__pending-request-block", "warning")}>
      <div className="codex-panel__stream-item-role">Codex request</div>
      {requests.map(({ type, value }) => {
        const key = JSON.stringify([type, value.requestId]);
        switch (type) {
          case "approval":
            return <ApprovalCard key={key} approval={value} approvalDetails={approvalDetails} actions={actions} />;
          case "input":
            return <UserInputCard key={key} input={value} actions={actions} controlNamespace={controlNamespace} />;
          case "mcp":
            return (
              <McpElicitationCard
                key={key}
                elicitation={value}
                title={mcpRequestTitle(value.params, mcpScopes)}
                actions={actions}
                controlNamespace={controlNamespace}
              />
            );
        }
      })}
    </div>
  );
}

function McpElicitationCard({
  elicitation,
  title,
  actions,
  controlNamespace,
}: {
  elicitation: PendingMcpElicitation;
  title: string;
  actions: PendingRequestBlockActions;
  controlNamespace: string;
}): UiNode {
  const { params, requestId } = elicitation;
  const result = contentForPendingMcpElicitation(elicitation);
  const formRef = useRef<HTMLFormElement | null>(null);
  const accept = () => {
    if (params.mode === "form" && formRef.current && !formRef.current.reportValidity()) return;
    actions.resolveMcpElicitation(requestId, "accept");
  };
  return (
    <PendingRequestCard className="codex-panel__mcp-elicitation">
      <div className="codex-panel__pending-request-info">
        <div className="codex-panel__pending-request-title">{title}</div>
        <div className="codex-panel__pending-request-body">{params.message}</div>
        {params.mode === "url" && params.url ? (
          <a className="codex-panel__mcp-elicitation-url" href={params.url} target="_blank" rel="noreferrer">
            {params.url}
          </a>
        ) : (
          <form
            ref={formRef}
            className="codex-panel__mcp-elicitation-form"
            onSubmit={(event) => {
              event.preventDefault();
              accept();
            }}
          >
            <div className="codex-panel__mcp-elicitation-fields">
              {params.mode === "form" &&
                params.fields.map((field) => (
                  <McpElicitationField
                    key={field.id}
                    field={field}
                    validationMessage={mcpElicitationValidationMessage(result.valid ? undefined : result.issues.get(field.id))}
                    requestId={requestId}
                    actions={actions}
                    controlNamespace={controlNamespace}
                  />
                ))}
            </div>
          </form>
        )}
      </div>
      <div className="codex-panel__pending-request-actions">
        <ActionButton label="Accept" className="mod-cta" onClick={accept} />
        <ActionButton
          label="Decline"
          className=""
          onClick={() => {
            actions.resolveMcpElicitation(requestId, "decline");
          }}
        />
        <ActionButton
          label="Cancel"
          className=""
          onClick={() => {
            actions.resolveMcpElicitation(requestId, "cancel");
          }}
        />
      </div>
    </PendingRequestCard>
  );
}

function ApprovalCard({
  approval,
  approvalDetails,
  actions,
}: {
  approval: PendingApproval;
  approvalDetails: ReadonlySet<string>;
  actions: PendingRequestBlockActions;
}): UiNode {
  return (
    <PendingRequestCard className="codex-panel__approval">
      <div className="codex-panel__pending-request-info">
        <div className="codex-panel__pending-request-title">{approval.title}</div>
        {approval.kind === "humanCommand" ? (
          <div className="codex-panel__pending-request-body">This command requires human approval.</div>
        ) : null}
        <div className="codex-panel__pending-request-body">{approval.summary}</div>
        <ApprovalDetails approval={approval} approvalDetails={approvalDetails} actions={actions} />
      </div>
      <div className="codex-panel__pending-request-actions">
        {(approval.actionOptions ?? defaultPendingApprovalOptions()).map((option) => (
          <ActionButton
            key={option.id}
            label={option.label}
            className={approvalActionClassName(option.action)}
            onClick={() => {
              actions.resolveApproval(approval.requestId, option.action);
            }}
          />
        ))}
      </div>
    </PendingRequestCard>
  );
}

function ApprovalDetails({
  approval,
  approvalDetails,
  actions,
}: {
  approval: PendingApproval;
  approvalDetails: ReadonlySet<string>;
  actions: PendingRequestBlockActions;
}): UiNode {
  const detailId = approvalDetailsDisclosureId(approval.requestId);
  return (
    <details
      className="codex-panel__approval-details"
      open={approvalDetails.has(detailId)}
      onToggle={(event) => {
        actions.setApprovalDetailsExpanded(approval.requestId, event.currentTarget.open);
      }}
    >
      <summary tabIndex={-1}>Request details</summary>
      <dl className="codex-panel__meta-grid">
        {approval.details.map((row) => (
          <MetaPair key={`${row.key}:${row.value}`} name={row.key} value={row.value} />
        ))}
      </dl>
    </details>
  );
}

function UserInputCard({
  input,
  actions,
  controlNamespace,
}: {
  input: PendingUserInput;
  actions: PendingRequestBlockActions;
  controlNamespace: string;
}): UiNode {
  const body = useUserInputBody(input);
  return (
    <PendingRequestCard className="codex-panel__user-input">
      <div className="codex-panel__pending-request-info">
        <div className="codex-panel__pending-request-title">Codex needs input</div>
        <div className="codex-panel__pending-request-body">{body}</div>
        <UserInputQuestions input={input} actions={actions} controlNamespace={controlNamespace} />
      </div>
      <div className="codex-panel__pending-request-actions">
        <ActionButton
          label="Submit"
          className="mod-cta"
          onClick={() => {
            actions.resolveUserInput(input.requestId);
          }}
        />
        {input.params.isBlocking ? (
          <ActionButton
            label="Cancel"
            className=""
            onClick={() => {
              actions.cancelUserInput(input.requestId);
            }}
          />
        ) : (
          <ActionButton
            label="Skip"
            className=""
            onClick={() => {
              actions.skipUserInput(input.requestId);
            }}
          />
        )}
      </div>
    </PendingRequestCard>
  );
}

function useUserInputBody(input: PendingUserInput): string {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (input.autoResolutionAtMs === null) return;
    const updateNow = () => {
      setNowMs(Date.now());
    };
    updateNow();
    let countdownTimer: number | null = null;
    const beginCountdown = () => {
      updateNow();
      countdownTimer = window.setInterval(updateNow, 1_000);
    };
    const revealTimer = window.setTimeout(
      beginCountdown,
      Math.max(0, input.autoResolutionAtMs - OPTIONAL_INPUT_COUNTDOWN_VISIBLE_MS - Date.now()),
    );
    return () => {
      window.clearTimeout(revealTimer);
      if (countdownTimer !== null) window.clearInterval(countdownTimer);
    };
  }, [input.autoResolutionAtMs]);
  if (input.autoResolutionAtMs === null) {
    if (!input.params.isBlocking) return "Optional — submit an answer or skip.";
    const count = input.params.questions.length;
    return `Answer ${String(count)} question${count === 1 ? "" : "s"} to continue.`;
  }
  const remainingSeconds = Math.max(0, Math.ceil((input.autoResolutionAtMs - nowMs) / 1_000));
  if (remainingSeconds > OPTIONAL_INPUT_COUNTDOWN_VISIBLE_MS / 1_000) {
    return "Optional — Codex will continue automatically.";
  }
  return `Optional — Codex will continue without an answer in ${String(remainingSeconds)} second${remainingSeconds === 1 ? "" : "s"}.`;
}

function PendingRequestCard({ className, children }: { className: string; children: UiNode }): UiNode {
  return <div className={`codex-panel__pending-request-card ${className}`}>{children}</div>;
}

function UserInputQuestions({
  input,
  actions,
  controlNamespace,
}: {
  input: PendingUserInput;
  actions: PendingRequestBlockActions;
  controlNamespace: string;
}): UiNode {
  return (
    <>
      {input.params.questions.map((question) => {
        const current = userInputAnswer(question);
        return (
          <div key={question.id} className="codex-panel__user-input-question">
            {question.header ? <div className="codex-panel__user-input-header">{question.header}</div> : null}
            <div className="codex-panel__user-input-prompt">{question.question}</div>
            <div className="codex-panel__user-input-answer">
              {question.options && question.options.length > 0 ? (
                <>
                  {question.options.map((option) => {
                    const groupName = userInputRadioGroupName(controlNamespace, input.requestId, question.id);
                    return (
                      <label key={option.label} className="codex-panel__user-input-option">
                        <input
                          className="codex-panel__user-input-radio"
                          type="radio"
                          name={groupName}
                          value={option.label}
                          checked={current === option.label}
                          onChange={(event) => {
                            if (event.currentTarget.checked) actions.setUserInputDraft(input.requestId, question.id, option.label);
                          }}
                        />
                        <span className="codex-panel__user-input-option-label">{option.label}</span>
                        {option.description ? (
                          <span className="codex-panel__user-input-option-description">{option.description}</span>
                        ) : null}
                      </label>
                    );
                  })}
                  {question.isOther ? (
                    <OtherUserInputOption
                      groupName={userInputRadioGroupName(controlNamespace, input.requestId, question.id)}
                      current={current}
                      optionLabels={new Set(question.options.map((option) => option.label))}
                      question={question}
                      requestId={input.requestId}
                      actions={actions}
                    />
                  ) : null}
                </>
              ) : (
                <FreeformUserInput
                  requestId={input.requestId}
                  isSecret={question.isSecret}
                  current={current}
                  question={question}
                  actions={actions}
                />
              )}
            </div>
          </div>
        );
      })}
    </>
  );
}

function McpElicitationField({
  field,
  validationMessage,
  requestId,
  actions,
  controlNamespace,
}: {
  field: PendingMcpElicitationField;
  validationMessage: string;
  requestId: PendingRequestId;
  actions: PendingRequestBlockActions;
  controlNamespace: string;
}): UiNode {
  const fieldRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    fieldRef.current?.querySelector("input")?.setCustomValidity(validationMessage);
  }, [validationMessage]);
  const labelId = mcpElicitationFieldElementId(controlNamespace, "label", requestId, field.id);
  const controlId = mcpElicitationFieldElementId(controlNamespace, "control", requestId, field.id);
  const emptySelection = (field.type === "single-select" || field.type === "multi-select") && field.options.length === 0;
  const labelContent = (
    <>
      <span>{field.title}</span>
      {field.required && !emptySelection ? <span className="codex-panel__mcp-elicitation-required">Required</span> : null}
    </>
  );
  return (
    <div ref={fieldRef} className="codex-panel__mcp-elicitation-field">
      {mcpElicitationFieldHasSingleControl(field) ? (
        <label id={labelId} className="codex-panel__mcp-elicitation-label" htmlFor={controlId}>
          {labelContent}
        </label>
      ) : (
        <div id={labelId} className="codex-panel__mcp-elicitation-label">
          {labelContent}
        </div>
      )}
      {field.description ? <div className="codex-panel__mcp-elicitation-description">{field.description}</div> : null}
      {emptySelection ? (
        <div className="codex-panel__mcp-elicitation-description">No options available.</div>
      ) : (
        <McpElicitationFieldControl
          field={field}
          requestId={requestId}
          actions={actions}
          controlId={controlId}
          labelId={labelId}
          controlNamespace={controlNamespace}
        />
      )}
    </div>
  );
}

function McpElicitationFieldControl({
  field,
  requestId,
  actions,
  controlId,
  labelId,
  controlNamespace,
}: {
  field: PendingMcpElicitationField;
  requestId: PendingRequestId;
  actions: PendingRequestBlockActions;
  controlId: string;
  labelId: string;
  controlNamespace: string;
}): UiNode {
  switch (field.type) {
    case "boolean":
      return (
        <label className="codex-panel__mcp-elicitation-option">
          <input
            id={controlId}
            className="codex-panel__mcp-elicitation-checkbox"
            type="checkbox"
            checked={field.value}
            onChange={(event) => {
              actions.setMcpElicitationField(requestId, field.id, { type: field.type, value: event.currentTarget.checked });
            }}
          />
          <span>Enabled</span>
        </label>
      );
    case "single-select":
      return (
        <fieldset className="codex-panel__mcp-elicitation-options" aria-labelledby={labelId}>
          {field.options.map((option) => (
            <label key={option.value} className="codex-panel__mcp-elicitation-option">
              <input
                className="codex-panel__mcp-elicitation-radio"
                type="radio"
                name={controlName(controlNamespace, "mcp", typeof requestId, String(requestId), field.id)}
                value={option.value}
                checked={field.value === option.value}
                onChange={(event) => {
                  if (event.currentTarget.checked)
                    actions.setMcpElicitationField(requestId, field.id, { type: field.type, value: option.value });
                }}
              />
              <span>{option.label}</span>
            </label>
          ))}
          {!field.required && field.value !== null ? (
            <ActionButton
              label="Clear selection"
              className=""
              onClick={() => {
                actions.setMcpElicitationField(requestId, field.id, { type: field.type, value: null });
              }}
            />
          ) : null}
        </fieldset>
      );
    case "multi-select": {
      const selected = new Set(field.value);
      return (
        <fieldset className="codex-panel__mcp-elicitation-options" aria-labelledby={labelId}>
          {field.options.map((option) => {
            return (
              <label key={option.value} className="codex-panel__mcp-elicitation-option">
                <input
                  className="codex-panel__mcp-elicitation-checkbox"
                  type="checkbox"
                  value={option.value}
                  checked={selected.has(option.value)}
                  onChange={(event) => {
                    const next = new Set(selected);
                    if (event.currentTarget.checked) {
                      next.add(option.value);
                    } else {
                      next.delete(option.value);
                    }
                    actions.setMcpElicitationField(requestId, field.id, { type: field.type, value: [...next] });
                  }}
                />
                <span>{option.label}</span>
              </label>
            );
          })}
        </fieldset>
      );
    }
    default: {
      const inputTypeProps = (
        field.type === "number" || field.type === "integer" ? { type: "number", step: "any" } : { type: "text" }
      ) satisfies InputHTMLAttributes;
      return (
        <input
          {...inputTypeProps}
          id={controlId}
          className="codex-panel__mcp-elicitation-input"
          value={field.value}
          onInput={(event) => {
            actions.setMcpElicitationField(requestId, field.id, { type: field.type, value: event.currentTarget.value });
          }}
        />
      );
    }
  }
}

function mcpElicitationFieldHasSingleControl(field: PendingMcpElicitationField): boolean {
  return field.type !== "single-select" && field.type !== "multi-select";
}

function mcpElicitationFieldElementId(namespace: string, kind: "control" | "label", requestId: PendingRequestId, fieldId: string): string {
  return controlName(namespace, "mcp", kind, typeof requestId, String(requestId), fieldId);
}

function userInputRadioGroupName(namespace: string, requestId: PendingRequestId, questionId: string): string {
  return controlName(namespace, "user-input", typeof requestId, String(requestId), questionId);
}

function controlName(namespace: string, ...parts: string[]): string {
  return ["codex-panel", namespace, ...parts].map(encodeURIComponent).join("-");
}

function OtherUserInputOption({
  groupName,
  current,
  optionLabels,
  question,
  requestId,
  actions,
}: {
  groupName: string;
  current: string;
  optionLabels: ReadonlySet<string>;
  question: PendingUserInputQuestion;
  requestId: PendingRequestId;
  actions: PendingRequestBlockActions;
}): UiNode {
  const otherValue = question.otherDraft ?? "";
  const [inputValue, setInputValue] = useState(otherValue);
  const composingRef = useRef(false);
  const otherSelected = question.draft !== undefined && current === otherValue && !optionLabels.has(current);
  const inputTypeProps = (question.isSecret ? { type: "password" } : { type: "text" }) satisfies InputHTMLAttributes;
  useEffect(() => {
    if (!composingRef.current) setInputValue(otherValue);
  }, [otherValue]);
  const selectOther = () => {
    actions.setUserInputDraft(requestId, question.id, otherValue);
  };
  const commitOtherValue = (value: string) => {
    actions.setUserInputDraft(requestId, question.id, value, true);
  };
  const compositionProps = {
    oncompositionstart: () => {
      composingRef.current = true;
      selectOther();
    },
    oncompositionend: (event: TargetedCompositionEvent<HTMLInputElement>) => {
      const target = event.currentTarget;
      composingRef.current = false;
      setInputValue(target.value);
      commitOtherValue(target.value);
    },
  };
  return (
    <label className="codex-panel__user-input-option">
      <input
        className="codex-panel__user-input-radio"
        type="radio"
        name={groupName}
        value="__other__"
        checked={otherSelected}
        onClick={(event) => {
          if (event.currentTarget.checked) selectOther();
        }}
        onChange={(event) => {
          if (event.currentTarget.checked) selectOther();
        }}
      />
      <span className="codex-panel__user-input-option-label">Other</span>
      <input
        {...inputTypeProps}
        className="codex-panel__user-input-text codex-panel__user-input-other-text"
        value={inputValue}
        tabIndex={otherSelected ? 0 : -1}
        placeholder="Other answer"
        onFocus={selectOther}
        onInput={(event) => {
          setInputValue(event.currentTarget.value);
          const nativeEvent = event as Event & { isComposing?: boolean };
          if (nativeEvent.isComposing !== true && !composingRef.current) commitOtherValue(event.currentTarget.value);
        }}
        {...compositionProps}
      />
    </label>
  );
}

function FreeformUserInput({
  requestId,
  isSecret,
  current,
  question,
  actions,
}: {
  requestId: PendingRequestId;
  isSecret: boolean;
  current: string;
  question: PendingUserInputQuestion;
  actions: PendingRequestBlockActions;
}): UiNode {
  const inputTypeProps = (isSecret ? { type: "password" } : { type: "text" }) satisfies InputHTMLAttributes;
  return (
    <input
      {...inputTypeProps}
      className="codex-panel__user-input-text"
      value={current}
      onInput={(event) => {
        actions.setUserInputDraft(requestId, question.id, event.currentTarget.value);
      }}
    />
  );
}

function MetaPair({ name, value }: { name: string; value: string }): UiNode {
  return (
    <>
      <dt>{name}</dt>
      <dd>{value}</dd>
    </>
  );
}

function ActionButton({ label, className, onClick }: { label: string; className: string; onClick: () => void }): UiNode {
  return (
    <button className={`codex-panel__pending-request-button ${className}`.trim()} type="button" onClick={onClick}>
      {label}
    </button>
  );
}
