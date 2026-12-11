interface PendingRequestQueueSource {
  readonly approvals: readonly unknown[];
  readonly pendingUserInputs: readonly unknown[];
  readonly pendingMcpElicitations: readonly unknown[];
}

export function hasPendingRequests(source: PendingRequestQueueSource): boolean {
  return source.approvals.length > 0 || source.pendingUserInputs.length > 0 || source.pendingMcpElicitations.length > 0;
}
