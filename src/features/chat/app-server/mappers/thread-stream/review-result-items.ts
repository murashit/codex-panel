import type { ServerNotification } from "../../../../../app-server/connection/rpc-messages";
import { pathRelativeToRoot } from "../../../../../domain/files/paths";
import type { ExecutionState, ReviewResultThreadStreamItem, ThreadStreamAuditFact } from "../../../domain/thread-stream/items";
import { asRecordOrNull, nonEmptyString, nullableString } from "../../value-readers";
import { type ExecutionStateByStatus, executionStateFromStatus, RUNNING_EXECUTION_STATE } from "./execution-state";
import { permissionRows } from "./permission-rows";

const AUTO_REVIEW_STATES: ExecutionStateByStatus = {
  inProgress: RUNNING_EXECUTION_STATE,
  approved: "completed",
  denied: "failed",
  timedOut: "failed",
  aborted: "failed",
};

type AutoReviewNotification = Extract<
  ServerNotification,
  { method: "item/autoApprovalReview/started" | "item/autoApprovalReview/completed" }
>["params"];

export function createReviewResultItem(id: string, text: string): ReviewResultThreadStreamItem {
  const parsed = parseAutomaticApprovalReviewMessage(text);
  if (parsed) {
    return {
      id,
      kind: "reviewResult",
      role: "tool",
      text: parsed.summary,
      reviewKind: "message",
      provenance: { source: "panel", channel: "notice", reason: "parsedAutoReview", sourceId: id },
      executionState: autoReviewExecutionState(parsed.status),
      review: { auditFacts: parsed.rows, originalMessage: text },
    };
  }
  return {
    id,
    kind: "reviewResult",
    role: "tool",
    text,
    reviewKind: "message",
    provenance: { source: "panel", channel: "notice", reason: "reviewMessage", sourceId: id },
    review: { auditFacts: [], originalMessage: text },
  };
}

export function createAutoReviewResultItem(params: AutoReviewNotification): ReviewResultThreadStreamItem {
  const completed = "decisionSource" in params;
  const status = params.review.status;
  const { label, facts } = presentReviewAction(params.action);
  const text = completed ? `Auto-review ${status}: ${label}` : `Auto-review started: ${label}`;
  const assessmentMessage = completed ? autoReviewAssessmentMessage(params.review) : null;
  const rows = [
    { key: "status", value: status },
    ...(completed ? [{ key: "source", value: params.decisionSource }] : []),
    ...(params.review.riskLevel ? [{ key: "risk", value: params.review.riskLevel }] : []),
    ...(params.review.userAuthorization ? [{ key: "authorization", value: params.review.userAuthorization }] : []),
    ...facts,
    ...(params.targetItemId ? [{ key: "target", value: params.targetItemId }] : []),
    ...(params.review.rationale ? [{ key: "rationale", value: params.review.rationale }] : []),
  ];
  return {
    id: `review-${params.reviewId}`,
    kind: "reviewResult",
    role: "tool",
    text,
    reviewKind: "automaticResult",
    turnId: params.turnId,
    provenance: { source: "appServer", channel: "notification", event: "autoReview", sourceItemId: params.reviewId },
    executionState: completed ? autoReviewExecutionState(status) : RUNNING_EXECUTION_STATE,
    review: { auditFacts: rows, ...(assessmentMessage === null ? {} : { assessmentMessage }) },
  };
}

function parseAutomaticApprovalReviewMessage(
  text: string,
): { status: string; summary: string; rows: { key: string; value: string }[] } | null {
  const match =
    /^Automatic approval review (approved|denied) \(risk: (low|medium|high|critical), authorization: (unknown|low|medium|high)\): ([\s\S]*)$/.exec(
      text,
    );
  if (!match) return null;
  const [, status, risk, authorization, message] = match;
  if (status === undefined || risk === undefined || authorization === undefined || message === undefined) return null;
  return {
    status,
    summary: message ? `Auto-review ${status}: ${message}` : `Auto-review ${status}`,
    rows: [
      { key: "status", value: status },
      { key: "risk", value: risk },
      { key: "authorization", value: authorization },
      { key: "message", value: message },
    ],
  };
}

function autoReviewAssessmentMessage(review: AutoReviewNotification["review"]): string | null {
  if (
    (review.status !== "approved" && review.status !== "denied") ||
    review.riskLevel === null ||
    !["low", "medium", "high", "critical"].includes(review.riskLevel) ||
    review.userAuthorization === null ||
    !["unknown", "low", "medium", "high"].includes(review.userAuthorization) ||
    review.rationale === null
  )
    return null;
  // The completed assessment and warning share this exact upstream template, not an event identity.
  return `Automatic approval review ${review.status} (risk: ${review.riskLevel}, authorization: ${review.userAuthorization}): ${review.rationale}`;
}

function presentReviewAction(action: AutoReviewNotification["action"]) {
  switch (action.type) {
    case "command":
      return actionPresentation(action.command, "command", { command: action.command, cwd: action.cwd, "action source": action.source });
    case "execve":
      return actionPresentation([action.program, ...action.argv].join(" "), "execve", {
        program: action.program,
        argv: action.argv.join(" "),
        cwd: action.cwd,
        "action source": action.source,
      });
    case "writeStdin":
      return actionPresentation(`write stdin to ${action.processId}`, "terminal input", {
        process: action.processId,
        input: action.stdin,
        cwd: action.cwd,
      });
    case "applyPatch":
      return actionPresentation(`apply patch (${String(action.files.length)} files)`, "apply patch", {
        cwd: action.cwd,
        files: action.files.length ? action.files.map((file) => pathRelativeToRoot(file, action.cwd)).join("\n") : "(none)",
      });
    case "networkAccess":
      return actionPresentation(`${action.protocol}://${action.host}:${String(action.port)}`, "network access", {
        target: action.target,
        protocol: action.protocol,
        host: action.host,
        port: String(action.port),
      });
    case "mcpToolCall":
      return actionPresentation(`${action.server}.${action.toolName}`, "MCP tool call", {
        server: action.server,
        tool: action.toolName,
        title: action.toolTitle || null,
        connector: action.connectorName || null,
        "connector id": action.connectorId || null,
      });
    case "requestPermissions":
      return actionPresentation(
        action.reason ?? "permission request",
        "request permissions",
        { reason: action.reason || null },
        permissionRows(action.permissions),
      );
  }
  // A newer server can send an action outside the generated protocol union.
  const raw = asRecordOrNull(action satisfies never);
  const kind = nonEmptyString(raw?.["type"]) ?? "unknown action";
  const reason = nullableString(raw?.["reason"]);
  return actionPresentation(reason ?? kind, kind, { reason: reason || null }, permissionRows(raw?.["permissions"]));
}

function actionPresentation(label: string, action: string, details: Record<string, string | null>, extra: ThreadStreamAuditFact[] = []) {
  const facts = [{ key: "action", value: action }];
  for (const [key, value] of Object.entries(details)) {
    if (value !== null) facts.push({ key, value });
  }
  return { label, facts: facts.concat(extra) };
}

function autoReviewExecutionState(status: string): ExecutionState {
  return executionStateFromStatus(status, AUTO_REVIEW_STATES);
}
