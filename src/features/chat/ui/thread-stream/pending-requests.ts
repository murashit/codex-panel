import { type McpServerRegistration, mcpServerRegistrationLabel } from "../../../../domain/runtime/tool-inventory";
import type { McpElicitationFieldIssue } from "../../domain/pending-requests/mcp-elicitation";
import { type ApprovalAction, approvalActionKind, type PendingMcpElicitation } from "../../domain/pending-requests/model";
import { pendingRequestFocusSignature } from "../../domain/pending-requests/signatures";
import type { PendingRequestBlockSnapshot } from "./model";

interface PendingRequestBlockSnapshotSource {
  registrations?: readonly McpServerRegistration[] | null;
  requests: PendingRequestBlockSnapshot["requests"];
  approvalDetails: ReadonlySet<string>;
}

export interface PendingRequestBlockProjection {
  readonly signature: string;
  readonly snapshot: PendingRequestBlockSnapshot;
}

export function projectPendingRequestBlock(source: PendingRequestBlockSnapshotSource): PendingRequestBlockProjection | null {
  const signature = pendingRequestFocusSignature(source.requests);
  return signature ? { signature, snapshot: pendingRequestBlockSnapshotFromState(source) } : null;
}

export function pendingRequestBlockSnapshotFromState(source: PendingRequestBlockSnapshotSource): PendingRequestBlockSnapshot {
  const mcpScopes = new Map<string, Set<string | null>>();
  for (const { name, environmentId } of source.registrations ?? []) {
    const scopes = mcpScopes.get(name);
    if (scopes) scopes.add(environmentId);
    else mcpScopes.set(name, new Set([environmentId]));
  }
  return { requests: source.requests, approvalDetails: source.approvalDetails, mcpScopes };
}

export function approvalActionClassName(action: ApprovalAction): string {
  const kind = approvalActionKind(action);
  if (kind === "accept") return "mod-cta";
  if (kind === "decline" || kind === "decline-rule") return "mod-warning";
  return "";
}

export function mcpRequestTitle(
  { serverName, environmentId }: PendingMcpElicitation["params"],
  mcpScopes: PendingRequestBlockSnapshot["mcpScopes"],
): string {
  const scopes = mcpScopes.get(serverName);
  const label =
    scopes && scopes.size > 1 && scopes.has(environmentId) ? mcpServerRegistrationLabel({ name: serverName, environmentId }) : serverName;
  return `MCP request from ${label}`;
}

export function mcpElicitationValidationMessage(issue: McpElicitationFieldIssue | undefined): string {
  if (!issue) return "";
  switch (issue.kind) {
    case "required":
      return "Enter a value.";
    case "number":
      return "Enter a finite number.";
    case "integer":
      return "Enter a whole number.";
    case "selection":
      return "Choose from the available options.";
    case "minLength":
      return `Enter at least ${String(issue.limit)} character${issue.limit === 1 ? "" : "s"}.`;
    case "maxLength":
      return `Enter no more than ${String(issue.limit)} character${issue.limit === 1 ? "" : "s"}.`;
    case "minimum":
      return `Enter a value of at least ${String(issue.limit)}.`;
    case "maximum":
      return `Enter a value no greater than ${String(issue.limit)}.`;
    case "minItems":
      return `Select at least ${String(issue.limit)} option${issue.limit === 1n ? "" : "s"}.`;
    case "maxItems":
      return `Select no more than ${String(issue.limit)} option${issue.limit === 1n ? "" : "s"}.`;
  }
}
