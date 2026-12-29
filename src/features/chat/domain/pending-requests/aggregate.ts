import type { PendingApproval, PendingMcpElicitation, PendingRequestId, PendingUserInput } from "./model";

export type PendingRequest =
  | { type: "approval"; value: PendingApproval }
  | { type: "input"; value: PendingUserInput }
  | { type: "mcp"; value: PendingMcpElicitation };

export function hasPendingRequests(requests: readonly unknown[]): boolean {
  return requests.length > 0;
}

export function findPendingRequest<T extends PendingRequest["type"]>(requests: readonly PendingRequest[], type: T, id: PendingRequestId) {
  return requests.find((item): item is Extract<PendingRequest, { type: T }> => item.type === type && item.value.requestId === id);
}
