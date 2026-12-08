import { type AssistantThreadStreamDialogueItem, RUNNING_EXECUTION_STATE, type ThreadStreamItem } from "./items";

export interface DialogueDelta {
  readonly dialogueKind: AssistantThreadStreamDialogueItem["dialogueKind"];
  readonly itemId: string;
  readonly turnId: string;
  readonly delta: string;
}

export function appendDialogueDelta(
  current: ThreadStreamItem | null,
  { dialogueKind, itemId, turnId, delta }: DialogueDelta,
): ThreadStreamItem {
  const matching = matchingSourceItem(current, itemId);
  if (matching) {
    if (matching.kind !== "dialogue" || matching.role !== "assistant") return matching;
    if (matching.dialogueKind === "proposedPlan" && dialogueKind === "assistantResponse") return matching;
    return { ...matching, dialogueKind, text: matching.text + delta, turnId: matching.turnId ?? turnId, dialogueState: "streaming" };
  }
  return {
    ...streamingSource(itemId, turnId),
    kind: "dialogue",
    role: "assistant",
    dialogueKind,
    text: delta,
    dialogueState: "streaming",
  };
}

export function appendTextStreamingDelta(
  current: ThreadStreamItem | null,
  itemId: string,
  turnId: string,
  label: string,
  delta: string,
  kind: "tool" | "hook" | "reasoning",
): ThreadStreamItem {
  const matching = matchingSourceItem(current, itemId);
  if (matching) {
    if (matching.kind !== kind) return matching;
    return { ...matching, text: `${matching.text ?? ""}${delta}`, turnId: matching.turnId ?? turnId };
  }
  return { ...streamingSource(itemId, turnId), kind, role: "tool", text: `${label}: ${delta}` };
}

export function appendToolOutputStreamingDelta(
  current: ThreadStreamItem | null,
  itemId: string,
  turnId: string,
  delta: string,
  fallbackLabel: string,
  options: { readonly allowReasoning?: boolean } = {},
): ThreadStreamItem {
  const matching = matchingSourceItem(current, itemId);
  if (matching) {
    if (matching.kind !== "tool" && matching.kind !== "hook" && !(options.allowReasoning && matching.kind === "reasoning")) {
      return matching;
    }
    return { ...matching, output: `${matching.output ?? ""}${delta}`, turnId: matching.turnId ?? turnId };
  }
  return { ...streamingSource(itemId, turnId), kind: "tool", role: "tool", toolName: fallbackLabel, output: delta };
}

function matchingSourceItem(current: ThreadStreamItem | null, itemId: string): ThreadStreamItem | null {
  if (!current) return null;
  return current.id === itemId || current.sourceItemId === itemId ? current : null;
}

const STREAMED_COMMAND_RUNNING_TEXT = "Command running";
export const STREAMED_MCP_PROGRESS_LABEL = "mcp progress";
const UNKNOWN_STREAMED_COMMAND_CWD = "(unknown)";

function streamingSource(id: string, turnId: string) {
  return {
    id,
    turnId,
    sourceItemId: id,
    provenance: { source: "appServer", channel: "notification", event: "streamingDelta", sourceItemId: id },
  } as const;
}

export function streamedCommandOutputItem(params: { id: string; turnId: string; output: string }): ThreadStreamItem {
  return {
    ...streamingSource(params.id, params.turnId),
    role: "tool",
    output: params.output,
    statusLabel: "Running",
    executionState: RUNNING_EXECUTION_STATE,
    kind: "command",
    commandTarget: { kind: "command", commandLine: STREAMED_COMMAND_RUNNING_TEXT },
    command: STREAMED_COMMAND_RUNNING_TEXT,
    cwd: UNKNOWN_STREAMED_COMMAND_CWD,
  };
}
