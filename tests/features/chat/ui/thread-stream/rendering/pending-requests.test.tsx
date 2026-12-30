// @vitest-environment jsdom

import { describe, expect, it, vi } from "vitest";
import { createChatSessionActor } from "../../../../../../src/features/chat/application/state/actor";
import { localUserDialogueItemFromInput } from "../../../../../../src/features/chat/application/submission/local-user-dialogue";
import type { PendingUserInput } from "../../../../../../src/features/chat/domain/pending-requests/model";
import { pendingRequestFocusSignature } from "../../../../../../src/features/chat/domain/pending-requests/signatures";
import { appServerAgentMessageFixture, appServerTurnFixture, appServerUserMessageFixture } from "../../../../../support/app-server-records";
import { changeInputValue, popoutWindow, textContents } from "../../../../../support/dom";
import { expectPresent } from "../../../../../support/expect-present";
import {
  commandApprovalRequestFixture,
  mcpFormRequestFixture,
  permissionsApprovalRequestFixture,
  userInputRequestFixture,
} from "../../../../../support/server-requests";
import { pendingRequestFixture } from "../../../support/pending-requests";
import { sessionFixture, pendingApprovals, pendingInputs, pendingElicitations } from "../../../support/state";
import { sessionStreamItems } from "../../../support/thread-stream";
import {
  projectThreadStream,
  serverRequestActionsFixture,
  threadStreamDependenciesFixture,
} from "../../../support/thread-stream-dependencies";
import { setupThreadStreamRendering } from "./setup";

setupThreadStreamRendering();

import {
  actEvent,
  pendingApproval,
  pendingUserInput,
  projectedThreadStream,
  renderPendingRequestNode,
  renderThreadStreamBlockElement,
  renderThreadStreamBlocksInAct,
  unmountUiRootInAct,
} from "./test-helpers";

describe("panel pending request rendering", () => {
  it("orders mixed cards without merging typed IDs or dropping an edited question on replay", () => {
    const parent = document.createElement("div");
    const { sessionActor, handler, receive, pendingRequests } = pendingRequestFixture();
    const render = () => renderPendingRequestNode(parent, sessionActor.getSnapshot().context.requests, new Set(), pendingRequests.actions);
    const question = (id: number | string, label: string) =>
      userInputRequestFixture(id, {
        isBlocking: true,
        questions: [{ id: "note", header: "Note", question: label, isOther: false, isSecret: false, options: null }],
      });
    const prompts = () => textContents(parent, ".codex-panel__user-input-prompt");
    try {
      receive(mcpFormRequestFixture(3, { type: "object", properties: { note: { type: "string", title: "Note" } } }));
      const original = receive(question("7", "First"));
      receive(question(7, "Second"));
      render();
      const field = expectPresent(parent.querySelector<HTMLInputElement>(".codex-panel__user-input-text"));
      changeInputValue(field, "keep me");
      receive(commandApprovalRequestFixture(7, { threadId: "thread-active", turnId: "turn-active", command: "check" }));
      const replay = receive(question("7", "Replacement"));
      render();
      expect(
        parent.querySelector(
          ".codex-panel__approval + .codex-panel__user-input + .codex-panel__user-input + .codex-panel__mcp-elicitation",
        ),
      ).not.toBeNull();
      expect(prompts()).toEqual(["First", "Second"]);
      expect(parent.querySelector(".codex-panel__user-input-text")).toBe(field);
      handler.handleNotification({ method: "serverRequest/resolved", params: { threadId: "thread-active", requestId: 7 } });
      render();
      expect(parent.querySelector(".codex-panel__approval")).toBeNull();
      expect(prompts()).toEqual(["First"]);
      pendingRequests.actions.resolveUserInput("7");
      expect(original.respond).not.toHaveBeenCalled();
      expect(replay.respond).toHaveBeenCalledExactlyOnceWith({ answers: { note: { answers: ["keep me"] } } });
    } finally {
      unmountUiRootInAct(parent);
      handler.clearServerRequests("close");
      sessionActor.stop();
    }
  });

  it("keeps a human answer with its work when the turn completes before its start acknowledgement", () => {
    const parent = document.createElement("div");
    const fixture = pendingRequestFixture({
      sessionActor: createChatSessionActor(sessionFixture({ activeThread: { id: "thread-active" } })),
    });
    const { handler, sessionActor, receive } = fixture;
    sessionActor.send({
      type: "turn.optimistic-started",
      target: { threadId: "thread-active", revision: sessionActor.getSnapshot().context.panelTargetRevision },
      item: localUserDialogueItemFromInput({
        id: "local-prompt",
        clientId: "prompt",
        text: "Run tests",
        codexInput: [],
      }),
    });
    handler.handleNotification({
      method: "turn/started",
      params: {
        threadId: "thread-active",
        turn: appServerTurnFixture({ id: "turn-active", status: "inProgress", itemsView: "full", items: [] }),
      },
    });
    const response = receive(
      commandApprovalRequestFixture(81, {
        threadId: "thread-active",
        turnId: "turn-active",
        kind: "humanCommand",
        availableDecisions: ["accept", "decline", "cancel"],
        command: "npm test",
      }),
    );
    renderPendingWorkflow(parent, fixture);
    expect(textContents(parent, ".codex-panel__pending-request-body")).toContain("npm test");
    const buttons = [...parent.querySelectorAll<HTMLButtonElement>(".codex-panel__pending-request-actions button")];
    expect(buttons.map((item) => item.textContent)).toEqual(["Allow once", "Deny", "Cancel"]);
    actEvent(() => buttons.find((item) => item.textContent === "Allow once")?.click());
    renderPendingWorkflow(parent, fixture);
    expect(parent.querySelector(".codex-panel__pending-request-block")).toBeNull();
    expect(parent.textContent).toContain("Allowed: npm test");
    expect(response.respond).toHaveBeenCalledExactlyOnceWith({ decision: "accept" });
    handler.handleNotification({
      method: "turn/completed",
      params: {
        threadId: "thread-active",
        turn: appServerTurnFixture({
          id: "turn-active",
          status: "completed",
          itemsView: "full",
          items: [
            appServerUserMessageFixture("server-prompt", "Run tests", { clientId: "prompt" }),
            appServerAgentMessageFixture("answer", "Done"),
          ],
        }),
      },
    });
    renderPendingWorkflow(parent, fixture);
    const record = expectPresent(parent.querySelector(".codex-panel__stream-item--approval-result"));
    const group = expectPresent(record.closest(".codex-panel__activity-group"));
    expect(group.closest("[data-codex-panel-block-key]")?.nextElementSibling?.getAttribute("data-codex-panel-block-key")).toBe(
      "item:answer",
    );
    expect(sessionStreamItems(sessionActor.getSnapshot())).toMatchObject([
      { id: "server-prompt" },
      { kind: "approvalResult", turnId: "turn-active", approval: { status: "allowed", scope: "command" } },
      { id: "answer" },
    ]);
  });

  it("keeps a failed human response actionable and sends the retry choice through the replayed responder", () => {
    const parent = document.createElement("div");
    const { sessionActor, receive, pendingRequests } = pendingRequestFixture();
    const request = commandApprovalRequestFixture(81, {
      threadId: "thread-active",
      turnId: "turn-active",
      kind: "humanCommand",
      availableDecisions: ["accept", "decline", "cancel"],
    });
    const original = receive(request);
    original.respond.mockImplementationOnce(() => {
      throw new Error("transport unavailable");
    });
    const render = () => renderPendingRequestNode(parent, sessionActor.getSnapshot().context.requests, new Set(), pendingRequests.actions);
    render();
    actEvent(() => parent.querySelector<HTMLButtonElement>(".codex-panel__pending-request-actions button")?.click());
    render();
    expect(textContents(parent, ".codex-panel__pending-request-actions button:enabled")).toEqual(["Allow once", "Deny", "Cancel"]);
    expect(sessionStreamItems(sessionActor.getSnapshot()).filter((item) => item.kind === "approvalResult")).toEqual([]);

    const replayed = receive(request);
    render();
    const buttons = [...parent.querySelectorAll<HTMLButtonElement>(".codex-panel__pending-request-actions button")];
    actEvent(() => buttons.find((item) => item.textContent === "Deny")?.click());
    expect(original.respond).toHaveBeenCalledExactlyOnceWith({ decision: "accept" });
    expect(replayed.respond).toHaveBeenCalledExactlyOnceWith({ decision: "decline" });
    expect(pendingApprovals(sessionActor.getSnapshot())).toEqual([]);
    expect(sessionStreamItems(sessionActor.getSnapshot()).filter((item) => item.kind === "approvalResult")).toMatchObject([
      { approval: { status: "denied" } },
    ]);
  });

  it("preserves draft selection and consumed autofocus across updates and remounts, and focuses a replacement request", () => {
    const parent = document.createElement("div");
    const composer = document.createElement("textarea");
    document.body.append(composer, parent);
    const sessionActor = createChatSessionActor();
    const { handler, pendingRequests: requests } = pendingRequestFixture({
      sessionActor,
      composerHasFocus: () => document.activeElement === composer,
      focusComposer: () => composer.focus(),
    });
    const freeform = pendingUserInput({ options: null });
    const input = { ...freeform, params: { ...freeform.params, isBlocking: false } };
    const question = expectPresent(input.params.questions[0]);
    const render = () => {
      const state = sessionActor.getSnapshot().context.requests;
      renderPendingRequestNode(parent, state, new Set(), requests.actions, {
        consumeAutoFocus: requests.consumeAutoFocus,
        autoFocusSignature: pendingRequestFocusSignature(state),
      });
    };
    try {
      composer.focus();
      sessionActor.send({ type: "request.user-input-queued", input });
      render();
      const field = expectPresent(parent.querySelector<HTMLInputElement>(".codex-panel__user-input-text"));
      expect(document.activeElement).toBe(field);
      sessionActor.send({
        type: "request.user-input-draft-set",
        questionId: question.id,
        requestId: input.requestId,
        autoResolutionAtMs: null,
        value: "draft answer",
      });
      render();
      expect(field.value).toBe("draft answer");
      field.setSelectionRange(2, 5);
      sessionActor.send({
        type: "request.user-input-draft-set",
        questionId: question.id,
        value: "draft answer",
        requestId: input.requestId,
        autoResolutionAtMs: Date.now() + 60_000,
      });
      render();
      expect(document.activeElement).toBe(field);
      expect([field.selectionStart, field.selectionEnd]).toEqual([2, 5]);
      composer.focus();
      unmountUiRootInAct(parent);
      render();
      expect(document.activeElement).toBe(composer);
      sessionActor.send({ type: "request.resolved", requestId: input.requestId });
      sessionActor.send({ type: "request.user-input-queued", input: { ...input, requestId: 1001 } });
      render();
      expect(document.activeElement).toBe(parent.querySelector(".codex-panel__user-input-text"));
      composer.focus();
      sessionActor.send({ type: "request.approval-queued", approval: pendingApproval() });
      render();
      expect(parent.contains(document.activeElement)).toBe(true);
    } finally {
      handler.clearServerRequests();
      unmountUiRootInAct(parent);
      parent.remove();
      composer.remove();
    }
  });

  it("submits independent answers from panels displaying the same request", () => {
    const request = userInputRequestFixture(99, {
      isBlocking: true,
      questions: [
        {
          id: "scope",
          header: "Scope",
          question: "How broad?",
          isSecret: false,
          isOther: false,
          options: [
            { label: "Narrow", description: "Small change" },
            { label: "Broad", description: "Large change" },
          ],
        },
      ],
    });
    const panels = ["panel-a", "panel-b"].map((panelId) => {
      const parent = document.createElement("div");
      const fixture = pendingRequestFixture();
      const response = fixture.receive(request);
      renderPendingWorkflow(parent, fixture, panelId);
      return { parent, response };
    });
    const first = expectPresent(panels[0]);
    const second = expectPresent(panels[1]);
    actEvent(() => expectPresent(second.parent.querySelector<HTMLInputElement>('input[value="Broad"]')).click());
    expect(first.parent.querySelector<HTMLInputElement>("input:checked")?.value).toBe("Narrow");
    expect(second.parent.querySelector<HTMLInputElement>("input:checked")?.value).toBe("Broad");
    for (const { parent } of panels) {
      const submit = expectPresent(parent.querySelector<HTMLButtonElement>(".mod-cta"));
      expect(submit.textContent).toBe("Submit");
      actEvent(() => submit.click());
    }
    expect(first.response.respond).toHaveBeenCalledExactlyOnceWith({ answers: { scope: { answers: ["Narrow"] } } });
    expect(second.response.respond).toHaveBeenCalledExactlyOnceWith({ answers: { scope: { answers: ["Broad"] } } });
  });

  it("renders optional input inline and reveals its countdown only for the final 30 seconds", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000);
    const parent = document.createElement("div");
    const blockingInput = pendingUserInput();
    const input: PendingUserInput = {
      ...blockingInput,
      params: { ...blockingInput.params, isBlocking: false },
    };
    const actions = serverRequestActionsFixture();
    const countdownSeconds = 30;
    for (const remainingMs of [120_000, 75_000]) {
      const autoResolutionAtMs = Date.now() + remainingMs;
      renderPendingRequestNode(parent, [{ type: "input", value: { ...input, autoResolutionAtMs } }], new Set(), actions);
      expect(parent.querySelector(".codex-panel__pending-request-body")?.textContent).toBe("Optional — Codex will continue automatically.");
      expect(textContents(parent, ".codex-panel__pending-request-button")).toEqual(["Submit", "Skip"]);
      actEvent(() => {
        vi.advanceTimersByTime(remainingMs - countdownSeconds * 1000);
      });
      expect(parent.querySelector(".codex-panel__pending-request-body")?.textContent).toBe(
        `Optional — Codex will continue without an answer in ${countdownSeconds} seconds.`,
      );
    }

    renderPendingRequestNode(parent, [{ type: "input", value: { ...input, autoResolutionAtMs: null } }], new Set(), actions);
    expect(parent.querySelector(".codex-panel__pending-request-body")?.textContent).toBe("Optional — submit an answer or skip.");
    expect(textContents(parent, ".codex-panel__pending-request-button")).toEqual(["Submit", "Skip"]);

    actEvent(() => {
      parent.querySelectorAll<HTMLButtonElement>(".codex-panel__pending-request-button").item(1).click();
    });
    expect(actions.skipUserInput).toHaveBeenCalledWith(input.requestId);
    expect(actions.cancelUserInput).not.toHaveBeenCalled();
  });

  it.each([
    { isSecret: false, type: "text" },
    { isSecret: true, type: "password" },
  ])("selects and edits the other answer from controlled $type drafts", ({ isSecret, type }) => {
    const input = pendingUserInput({ isOther: true, isSecret });
    const { parent, drafts, render } = controlledOtherInput(document.createElement("div"), input);

    render();
    const radios = [...parent.querySelectorAll<HTMLInputElement>(".codex-panel__user-input-radio")];
    expect(radios.map((radio) => radio.checked)).toEqual([true, false]);
    expect(parent.querySelector<HTMLInputElement>(".codex-panel__user-input-other-text")?.type).toBe(type);
    expect(parent.querySelector<HTMLInputElement>(".codex-panel__user-input-other-text")?.tabIndex).toBe(-1);

    actEvent(() => {
      expectPresent(radios.at(1)).click();
    });

    expect(drafts()?.draft).toBe("");

    render();
    const rerenderedRadios = [...parent.querySelectorAll<HTMLInputElement>(".codex-panel__user-input-radio")];
    expect(rerenderedRadios.map((radio) => radio.checked)).toEqual([false, true]);
    expect(parent.querySelector<HTMLInputElement>(".codex-panel__user-input-other-text")?.tabIndex).toBe(0);

    actEvent(() => {
      changeInputValue(expectPresent(parent.querySelector<HTMLInputElement>(".codex-panel__user-input-other-text")), "Custom scope");
    });

    expect(drafts()?.otherDraft).toBe("Custom scope");
    expect(drafts()?.draft).toBe("Custom scope");
    render();
    expect([...parent.querySelectorAll<HTMLInputElement>(".codex-panel__user-input-radio")].map((radio) => radio.checked)).toEqual([
      false,
      true,
    ]);
  });

  it.each(["main document", "iframe"])("commits other Plan mode IME answers in the %s", (target) => {
    const targetDocument = target === "iframe" ? popoutWindow().document : document;
    const targetWindow = expectPresent(targetDocument.defaultView);
    const parent = targetDocument.createElement("div");
    targetDocument.body.appendChild(parent);
    const { drafts, render } = controlledOtherInput(parent);
    try {
      render();
      const otherInput = expectPresent(parent.querySelector<HTMLInputElement>(".codex-panel__user-input-other-text"));
      expect(otherInput.ownerDocument).toBe(targetDocument);
      expect(otherInput instanceof HTMLInputElement).toBe(target === "main document");

      actEvent(() => {
        otherInput.dispatchEvent(new targetWindow.CompositionEvent("compositionstart", { bubbles: true }));
        otherInput.value = "にほん";
        otherInput.dispatchEvent(new targetWindow.InputEvent("input", { bubbles: true, isComposing: true }));
      });
      render();
      expect(otherInput.value).toBe("にほん");
      expect(drafts()?.otherDraft).toBeUndefined();
      expect(drafts()?.draft).toBe("");
      expect(parent.querySelector<HTMLInputElement>('.codex-panel__user-input-radio[value="__other__"]')?.checked).toBe(true);

      actEvent(() => {
        otherInput.value = "日本";
        otherInput.dispatchEvent(new targetWindow.CompositionEvent("compositionend", { bubbles: true, data: "日本" }));
      });
      render();
      expect(otherInput.value).toBe("日本");
      expect(drafts()?.otherDraft).toBe("日本");
      expect(drafts()?.draft).toBe("日本");

      actEvent(() => {
        otherInput.value = "日本!";
        otherInput.dispatchEvent(new targetWindow.InputEvent("input", { bubbles: true, data: "!" }));
      });
      render();
      expect(otherInput.value).toBe("日本!");
      expect(drafts()?.otherDraft).toBe("日本!");
      expect(drafts()?.draft).toBe("日本!");
    } finally {
      unmountUiRootInAct(parent);
      parent.remove();
    }
  });

  it("keeps the approval and its expanded details when the user cancels a simultaneous input request", () => {
    const parent = document.createElement("div");
    const fixture = pendingRequestFixture();
    const approval = fixture.receive(permissionsApprovalRequestFixture(42, { threadId: "thread-active", turnId: "turn-active" }));
    const input = fixture.receive(userInputRequestFixture(99, { isBlocking: true }));
    renderPendingWorkflow(parent, fixture);
    expect(parent.querySelectorAll(".codex-panel__pending-request-block")).toHaveLength(1);
    expect(textContents(parent, ".codex-panel__pending-request-title")).toEqual(["Permission approval", "Codex needs input"]);
    expect(parent.querySelector(".codex-panel__approval .codex-panel__pending-request-body")?.textContent).toContain("Need network");
    expect(textContents(parent, ".codex-panel__pending-request-button")).toEqual([
      "Allow",
      "Allow session",
      "Deny",
      "Cancel",
      "Submit",
      "Cancel",
    ]);
    const details = expectPresent(parent.querySelector<HTMLDetailsElement>(".codex-panel__approval-details"));
    const summary = expectPresent(details.querySelector("summary"));
    expect(summary.tabIndex).toBe(-1);
    expect(summary.textContent).toBe("Request details");
    actEvent(() => {
      details.open = true;
      details.dispatchEvent(new Event("toggle"));
      expectPresent(
        [...parent.querySelectorAll<HTMLButtonElement>(".codex-panel__user-input button")].find(
          (button) => button.textContent === "Cancel",
        ),
      ).click();
    });
    expect(input.reject).toHaveBeenCalledExactlyOnceWith(-32000, "User cancelled input request.");
    expect(approval.respond).not.toHaveBeenCalled();
    unmountUiRootInAct(parent);
    renderPendingWorkflow(parent, fixture);
    expect(parent.querySelector(".codex-panel__user-input")).toBeNull();
    expect(parent.querySelector<HTMLDetailsElement>(".codex-panel__approval-details")?.open).toBe(true);
  });

  it.each([
    { isSecret: false, type: "text" },
    { isSecret: true, type: "password" },
  ])("focuses and routes $type input when pending requests ask for autofocus", ({ isSecret, type }) => {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const input = pendingUserInput({ options: null, isSecret });
    const setUserInputDraft = vi.fn();

    renderPendingRequestNode(
      parent,
      [
        { type: "approval", value: pendingApproval() },
        { type: "input", value: input },
      ],

      new Set(),
      { ...serverRequestActionsFixture(), setUserInputDraft },
      { consumeAutoFocus: () => true },
    );

    const inputElement = parent.querySelector<HTMLInputElement>(".codex-panel__user-input-text");
    expect(document.activeElement).toBe(inputElement);
    expect(inputElement?.type).toBe(type);
    changeInputValue(expectPresent(inputElement), "Answer");
    expect(setUserInputDraft).toHaveBeenCalledWith(input.requestId, "scope", "Answer");
  });

  it("focuses the selected Plan mode option before the other text field", () => {
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const input = pendingUserInput({ isOther: true });

    renderPendingRequestNode(parent, [{ type: "input", value: input }], new Set(), serverRequestActionsFixture(), {
      consumeAutoFocus: () => true,
    });

    expect(document.activeElement).toBe(parent.querySelector(".codex-panel__user-input-radio:checked"));
    expect(document.activeElement).not.toBe(parent.querySelector(".codex-panel__user-input-other-text"));
  });

  it("focuses the approval action when pending approval asks for autofocus", () => {
    const parent = document.createElement("div");
    document.body.appendChild(parent);

    renderPendingRequestNode(parent, [{ type: "approval", value: pendingApproval() }], new Set(), serverRequestActionsFixture(), {
      consumeAutoFocus: () => true,
    });

    expect(document.activeElement).toBe(parent.querySelector(".codex-panel__pending-request-button.mod-cta"));
  });

  it("sends the network rule selected on a command approval", () => {
    const parent = document.createElement("div");
    const fixture = pendingRequestFixture();
    const rule = {
      applyNetworkPolicyAmendment: { network_policy_amendment: { host: "registry.npmjs.org", action: "allow" } },
    } as const;
    const response = fixture.receive(
      commandApprovalRequestFixture(43, {
        threadId: "thread-active",
        turnId: "turn-active",
        availableDecisions: [rule, "decline"],
      }),
    );
    renderPendingWorkflow(parent, fixture);
    const buttons = parent.querySelectorAll<HTMLButtonElement>(".codex-panel__pending-request-button");
    expect([...buttons].map((button) => button.textContent)).toEqual(["Allow network rule", "Deny"]);
    actEvent(() => expectPresent(buttons[0]).click());
    expect(response.respond).toHaveBeenCalledExactlyOnceWith({ decision: rule });
  });

  it("renders submitted user input separately from approvals", () => {
    const { blocks, context } = projectedThreadStream({
      items: [
        {
          id: "user-input-submitted-1",
          kind: "userInputResult",
          role: "tool",
          text: "Input submitted for 1 question.",
          turnId: "turn",
          executionState: "completed",
          questions: [{ id: "scope", header: "Scope", question: "How broad?", answer: "Narrow" }],
        },
      ],
    });

    const element = renderThreadStreamBlockElement(expectPresent(blocks[0]), context);

    expect(element.querySelector(".codex-panel__stream-item-role")?.textContent).toBe("Input");
    expect(element.querySelector(".codex-panel__stream-item-content")?.textContent).toBe("Input submitted for 1 question.");
    expect(element.textContent).not.toContain("Approval");
    expect(element.querySelector("details summary")?.textContent).toBe("Question: Scope");
    expect(element.querySelector(".codex-panel__meta-grid")?.textContent).toContain("AnswerNarrow");
  });

  it("renders manual approval results with completion state and details", () => {
    const { blocks, context } = projectedThreadStream({
      items: [
        {
          id: "approval-1",
          kind: "approvalResult",
          role: "tool",
          text: "Allowed for this session: Need access",
          turnId: "turn",
          executionState: "completed",
          approval: {
            status: "allowed for session",
            scope: "session",
            request: "Permission approval",
            auditFacts: [],
          },
        },
      ],
    });

    const element = renderThreadStreamBlockElement(expectPresent(blocks[0]), context);

    expect(element.classList.contains("codex-panel__stream-item--approval-result")).toBe(true);
    expect(element.classList.contains("codex-panel__detail")).toBe(true);
    expect(element.classList.contains("codex-panel__execution--completed")).toBe(true);
    expect(element.querySelector(".codex-panel__stream-item-content")).toBeNull();
    expect(element.querySelector(".codex-panel__detail-header")?.textContent).toBe("approval");
    expect(element.querySelector(".codex-panel__stream-summary")?.textContent).toBe("Allowed for this session: Need access");
    expect(element.querySelector("details summary")?.textContent).toBe("approval");
    expect(element.querySelector(".codex-panel__meta-grid")?.textContent).toContain("statusallowed for session");
    expect(element.querySelector(".codex-panel__meta-grid")?.textContent).toContain("scopesession");
  });

  it("associates MCP field labels with their own panel when the same request is shown twice", () => {
    const request = mcpFormRequestFixture(51, {
      type: "object",
      properties: { title: { type: "string", title: "Title" } },
    });
    for (const panelId of ["panel-a", "panel-b"]) {
      const fixture = pendingRequestFixture();
      fixture.receive(request);
      const parent = document.createElement("div");
      renderPendingWorkflow(parent, fixture, panelId);
      const label = expectPresent(parent.querySelector<HTMLLabelElement>(".codex-panel__mcp-elicitation-label"));
      expect(label.control).toBe(expectPresent(parent.querySelector(".codex-panel__mcp-elicitation-input")));
    }
  });

  it("keeps an invalid MCP form editable and submits the corrected control values", () => {
    const parent = document.createElement("div");
    const fixture = pendingRequestFixture();
    const response = fixture.receive(
      mcpFormRequestFixture(
        52,
        {
          type: "object",
          required: ["title", "labels"],
          properties: {
            title: { type: "string", title: "Title", default: "Hi", minLength: 3, maxLength: 5 },
            labels: {
              type: "array",
              title: "Labels",
              items: { type: "string", enum: ["bug", "docs"] },
              minItems: 1n,
              default: ["outdated"],
            },
            notify: { type: "boolean", title: "Notify", default: false },
            priority: { type: "string", title: "Priority", enum: ["low", "high"], default: "low" },
            estimate: { type: "number", title: "Estimate", default: 1.5, minimum: 3.25 },
            count: { type: "integer", title: "Count", default: 1 },
          },
        },
        { serverName: "issue-tracker" },
      ),
    );
    renderPendingWorkflow(parent, fixture);
    expect(parent.querySelector(".codex-panel__pending-request-title")?.textContent).toContain("issue-tracker");
    const title = expectPresent(parent.querySelector<HTMLInputElement>('input[type="text"]'));
    const [estimateInput, countInput] = parent.querySelectorAll<HTMLInputElement>('input[type="number"]');
    const estimate = expectPresent(estimateInput);
    const count = expectPresent(countInput);
    const label = expectPresent(parent.querySelector<HTMLInputElement>('input[value="docs"]'));
    const labelControls = [...expectPresent(label.closest("fieldset")).querySelectorAll("input")];
    const submit = () =>
      actEvent(() => expectPresent(parent.querySelector<HTMLButtonElement>(".codex-panel__pending-request-button.mod-cta")).click());
    expect(title.value).toBe("Hi");
    expect(estimate.value).toBe("1.5");
    expect(label.checked).toBe(false);
    expect(parent.querySelector<HTMLInputElement>('input[value="low"]')?.checked).toBe(true);
    submit();
    expect(title.validity.customError).toBe(true);
    expect(title.validationMessage).toBe("Enter at least 3 characters.");
    expect(estimate.validationMessage).toBe("Enter a value of at least 3.25.");
    expect(labelControls.some((control) => !control.validity.valid)).toBe(true);
    expect(response.respond).not.toHaveBeenCalled();
    expect(fixture.focusComposer).not.toHaveBeenCalled();

    changeInputValue(title, "Ready");
    actEvent(() => label.click());
    renderPendingWorkflow(parent, fixture);
    expect(title.validationMessage).toBe("");
    expect(estimate.validity.customError).toBe(true);
    submit();
    expect(response.respond).not.toHaveBeenCalled();
    changeInputValue(estimate, "3.5");
    changeInputValue(count, "2");
    actEvent(() => {
      expectPresent(parent.querySelector<HTMLInputElement>('input[value="high"]')).click();
      expectPresent([...parent.querySelectorAll<HTMLInputElement>('input[type="checkbox"]')].find((input) => input.value === "on")).click();
    });
    renderPendingWorkflow(parent, fixture);
    expect(title.value).toBe("Ready");
    expect(estimate.value).toBe("3.5");
    expect(label.checked).toBe(true);
    expect(parent.querySelector<HTMLInputElement>('input[value="high"]')?.checked).toBe(true);
    expect(title.validity.valid).toBe(true);
    expect(estimate.validationMessage).toBe("");
    expect(labelControls.every((control) => control.validity.valid)).toBe(true);
    submit();
    expect(response.respond).toHaveBeenCalledExactlyOnceWith({
      action: "accept",
      content: { title: "Ready", labels: ["docs"], notify: true, priority: "high", estimate: 3.5, count: 2 },
      _meta: null,
    });
    expect(pendingElicitations(fixture.sessionActor.getSnapshot())).toEqual([]);
    expect(fixture.focusComposer).toHaveBeenCalledOnce();
  });

  it("lets the user decline an MCP request without supplying its required answer", () => {
    const parent = document.createElement("div");
    const fixture = pendingRequestFixture();
    const response = fixture.receive(
      mcpFormRequestFixture(52, {
        type: "object",
        required: ["title"],
        properties: { title: { type: "string", title: "Title", minLength: 1 } },
      }),
    );
    renderPendingWorkflow(parent, fixture);
    actEvent(() => expectPresent([...parent.querySelectorAll("button")].find((button) => button.textContent === "Decline")).click());
    expect(response.respond).toHaveBeenCalledExactlyOnceWith({ action: "decline", content: null, _meta: null });
  });

  it("updates checkbox groups and clears an empty-valued single choice", () => {
    const parent = document.createElement("div");
    const fixture = pendingRequestFixture();
    const response = fixture.receive(
      mcpFormRequestFixture(51, {
        type: "object",
        properties: {
          choice: { type: "string", title: "Choice", oneOf: [{ const: "", title: "Empty label" }] },
          labels: { type: "array", title: "Labels", items: { type: "string", enum: ["bug", "docs"] }, default: ["bug"] },
        },
      }),
    );
    renderPendingWorkflow(parent, fixture);
    expect(parent.querySelector('input[type="radio"]:checked')).toBeNull();
    actEvent(() => expectPresent(parent.querySelector<HTMLInputElement>('input[value=""]')).click());
    renderPendingWorkflow(parent, fixture);
    expect(parent.querySelector<HTMLInputElement>('input[type="radio"]:checked')?.value).toBe("");
    actEvent(() =>
      expectPresent([...parent.querySelectorAll("button")].find((button) => button.textContent === "Clear selection")).click(),
    );
    renderPendingWorkflow(parent, fixture);
    expect(parent.querySelector('input[type="radio"]:checked')).toBeNull();
    expect([...parent.querySelectorAll("button")].some((button) => button.textContent === "Clear selection")).toBe(false);

    actEvent(() => expectPresent(parent.querySelector<HTMLInputElement>('input[value="docs"]')).click());
    renderPendingWorkflow(parent, fixture);
    expect([...parent.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')].map((input) => input.value)).toEqual([
      "bug",
      "docs",
    ]);
    actEvent(() => expectPresent(parent.querySelector<HTMLInputElement>('input[value="bug"]')).click());
    renderPendingWorkflow(parent, fixture);
    expect([...parent.querySelectorAll<HTMLInputElement>('input[type="checkbox"]:checked')].map((input) => input.value)).toEqual(["docs"]);
    actEvent(() => expectPresent(parent.querySelector<HTMLButtonElement>(".codex-panel__pending-request-button.mod-cta")).click());
    expect(response.respond).toHaveBeenCalledExactlyOnceWith({ action: "accept", content: { labels: ["docs"] }, _meta: null });
  });
});

function controlledOtherInput(parent = document.createElement("div"), input = pendingUserInput({ isOther: true })) {
  const { sessionActor, pendingRequests } = pendingRequestFixture();
  sessionActor.send({ type: "request.user-input-queued", input });
  const drafts = () => pendingInputs(sessionActor.getSnapshot())[0]?.params.questions[0];
  const render = () => {
    const state = sessionActor.getSnapshot().context.requests;
    renderPendingRequestNode(parent, state, new Set(), pendingRequests.actions);
  };
  return { parent, drafts, render };
}

function renderPendingWorkflow(parent: HTMLElement, fixture: ReturnType<typeof pendingRequestFixture>, panelId = "test-panel"): void {
  const dependencies = threadStreamDependenciesFixture({ panelId, requests: fixture.pendingRequests });
  renderThreadStreamBlocksInAct(parent, projectThreadStream(fixture.sessionActor.getSnapshot(), dependencies));
}
