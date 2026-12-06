import type { ThreadStreamItem } from "../../../../../src/features/chat/domain/thread-stream/items";

export function toolItem(id: string, output: string): ThreadStreamItem {
  return {
    id,
    sourceItemId: id,
    kind: "tool",
    role: "tool",
    toolName: "tool",
    output,
  };
}
