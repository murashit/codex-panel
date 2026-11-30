import { type AssistantThreadStreamDialogueItem, RUNNING_EXECUTION_STATE, type ThreadStreamItem, type ThreadStreamItemKind } from "./items";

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
    id: itemId,
    kind: "dialogue",
    role: "assistant",
    dialogueKind,
    text: delta,
    turnId,
    sourceItemId: itemId,
    provenance: { source: "appServer", channel: "notification", event: "streamingDelta", sourceItemId: itemId },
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
  return streamedTextThreadStreamItem({ id: itemId, turnId, label, delta, kind });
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
  return streamedToolOutputThreadStreamItem({ id: itemId, turnId, output: delta, fallbackLabel });
}

function matchingSourceItem(current: ThreadStreamItem | null, itemId: string): ThreadStreamItem | null {
  if (!current) return null;
  return current.id === itemId || current.sourceItemId === itemId ? current : null;
}

export const STREAMED_COMMAND_RUNNING_TEXT = "Command running";
export const STREAMED_MCP_PROGRESS_LABEL = "mcp progress";
const UNKNOWN_STREAMED_COMMAND_CWD = "(unknown)";

function streamedTextThreadStreamItem(params: {
  id: string;
  turnId: string;
  label: string;
  delta: string;
  kind: Extract<ThreadStreamItemKind, "tool" | "hook" | "reasoning">;
}): ThreadStreamItem {
  return {
    id: params.id,
    kind: params.kind,
    role: "tool",
    text: `${params.label}: ${params.delta}`,
    turnId: params.turnId,
    sourceItemId: params.id,
    provenance: { source: "appServer", channel: "notification", event: "streamingDelta", sourceItemId: params.id },
  };
}

function streamedToolOutputThreadStreamItem(params: {
  id: string;
  turnId: string;
  output: string;
  fallbackLabel: string;
}): ThreadStreamItem {
  return {
    id: params.id,
    kind: "tool",
    role: "tool",
    toolName: params.fallbackLabel,
    turnId: params.turnId,
    sourceItemId: params.id,
    provenance: { source: "appServer", channel: "notification", event: "streamingDelta", sourceItemId: params.id },
    output: params.output,
  };
}

export function streamedItemOutputThreadStreamItem(params: {
  id: string;
  turnId: string;
  output: string;
  kind: "command" | "fileChange";
  fallbackText: string;
}): ThreadStreamItem {
  const base = {
    id: params.id,
    role: "tool",
    turnId: params.turnId,
    sourceItemId: params.id,
    provenance: { source: "appServer", channel: "notification", event: "streamingDelta", sourceItemId: params.id },
    output: params.output,
    statusLabel: "Running",
    executionState: RUNNING_EXECUTION_STATE,
  } satisfies Partial<ThreadStreamItem>;
  if (params.kind === "fileChange") {
    return { ...base, kind: "fileChange", changes: [] };
  }
  return {
    ...base,
    kind: "command",
    commandTarget: { kind: "command", commandLine: params.fallbackText },
    command: params.fallbackText,
    cwd: UNKNOWN_STREAMED_COMMAND_CWD,
  };
}
