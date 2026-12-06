import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";

export function commandItem(id: string, statusLabel: string): Extract<ThreadStreamItem, { kind: "command" }> {
  return {
    id,
    sourceItemId: id,
    kind: "command",
    role: "tool",
    commandTarget: { kind: "command", commandLine: "npm test" },
    command: "npm test",
    cwd: "/vault",
    statusLabel,
  };
}
