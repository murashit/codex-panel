import { hasPendingRequests, type PendingRequest } from "./aggregate";

export function pendingRequestFocusSignature(requests: readonly PendingRequest[]): string {
  if (!hasPendingRequests(requests)) return "";
  return JSON.stringify(
    requests.map(({ type, value }) => {
      switch (type) {
        case "approval":
          return [type, value.requestId, value.kind];
        case "input":
          return [type, value.requestId];
        case "mcp":
          return [type, value.requestId, value.params.mode];
      }
    }),
  );
}
