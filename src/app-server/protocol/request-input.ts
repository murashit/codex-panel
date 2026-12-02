import type { CodexInputItem } from "../../domain/input/input";
import { splitUtf8Context, truncateUtf8, utf8ByteLength } from "../../domain/text/text";
import type { AdditionalContextEntry as AppServerAdditionalContextEntry } from "../../generated/app-server/v2/AdditionalContextEntry";
import type { TurnStartParams } from "../../generated/app-server/v2/TurnStartParams";
import type { UserInput } from "../../generated/app-server/v2/UserInput";

type AppServerUserInput = Extract<UserInput, { type: "text" | "image" | "localImage" | "skill" }>;
type AppServerUserInputImageDetail = NonNullable<Extract<UserInput, { type: "image" }>["detail"]>;
export type AppServerTurnInput = Pick<TurnStartParams, "input"> & { additionalContext: Record<string, AppServerAdditionalContextEntry> };

const ADDITIONAL_CONTEXT_PART_BODY_MAX_BYTES = 2_800;
const ADDITIONAL_CONTEXT_MAX_PARTS = 8;
const ADDITIONAL_CONTEXT_TRUNCATION_NOTICE = "\n\n[Context truncated by Codex Panel: remaining content omitted.]";

export function appServerTurnInputFromCodexInput(input: readonly CodexInputItem[], submissionId: string): AppServerTurnInput {
  const additionalContext: Record<string, AppServerAdditionalContextEntry> = {};
  const contexts = input.filter(
    (item): item is Extract<CodexInputItem, { type: "additionalContext" }> =>
      item.type === "additionalContext" && Boolean(item.key) && Boolean(item.value),
  );
  if (contexts.length > ADDITIONAL_CONTEXT_MAX_PARTS) {
    throw new Error(`Too many additional context sources (${String(contexts.length)}).`);
  }
  let extraParts = ADDITIONAL_CONTEXT_MAX_PARTS - contexts.length;
  for (const [contextIndex, item] of contexts.entries()) {
    const id = `${contextIdPart(submissionId)}.${String(contextIndex).padStart(2, "0")}`;
    const source = contextIdPart(item.key);
    const parts = boundedContextParts(item.value, 1 + extraParts);
    const partCount = parts.length;
    extraParts -= partCount - 1;
    parts.forEach((part, partIndex) => {
      const key = [
        "codex_panel",
        id,
        source,
        `part_${String(partIndex + 1).padStart(2, "0")}_of_${String(partCount).padStart(2, "0")}`,
      ].join(".");
      additionalContext[key] = {
        kind: item.kind,
        value: [`Codex Panel context part ${String(partIndex + 1)}/${String(partCount)}.`, `Source: ${source}`, "", part].join("\n"),
      };
    });
  }
  return {
    input: input.flatMap(appServerUserInputItemFromCodexInputItem),
    // An empty map retires the previous prompt's context when this input is delivered.
    additionalContext,
  };
}

function boundedContextParts(value: string, maxParts: number): string[] {
  const { parts, includedBytes } = splitUtf8Context(value, ADDITIONAL_CONTEXT_PART_BODY_MAX_BYTES, maxParts);
  const last = parts.at(-1);
  if (last !== undefined && includedBytes < utf8ByteLength(value)) {
    const contentBudget = ADDITIONAL_CONTEXT_PART_BODY_MAX_BYTES - utf8ByteLength(ADDITIONAL_CONTEXT_TRUNCATION_NOTICE);
    parts[parts.length - 1] = truncateUtf8(last, contentBudget) + ADDITIONAL_CONTEXT_TRUNCATION_NOTICE;
  }
  return parts;
}

function appServerUserInputItemFromCodexInputItem(item: CodexInputItem): AppServerUserInput[] {
  switch (item.type) {
    case "text":
      return [{ type: "text", text: item.text, text_elements: [] }];
    case "image":
      return [{ type: "image", url: item.url, ...appServerImageDetailProp(item.detail) }];
    case "localImage":
      return [{ type: "localImage", path: item.path, ...appServerImageDetailProp(item.detail) }];
    case "skill":
      return [{ type: "skill", name: item.name, path: item.path }];
    case "fileReference":
      return [];
    case "additionalContext":
      return [];
  }
}

function appServerImageDetailProp(detail: Extract<CodexInputItem, { type: "image" | "localImage" }>["detail"]): {
  detail?: AppServerUserInputImageDetail;
} {
  return detail === undefined ? {} : { detail };
}

function contextIdPart(value: string): string {
  const safe = value.replace(/[^A-Za-z0-9_.-]/g, "_").slice(0, 120);
  return safe || "context";
}
