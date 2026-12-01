import type { ReasoningEffort } from "../../domain/runtime/catalog";

export interface SelectionRewriteRuntimeSettings {
  rewriteSelectionModel: string | null;
  rewriteSelectionEffort: ReasoningEffort | null;
}

export type SelectionRewriteProgress = { type: "reasoning" } | { type: "preview"; text: string };

export class SelectionRewriteOutputError extends Error {
  constructor(
    message: string,
    readonly rawText: string | null,
  ) {
    super(message);
    this.name = "SelectionRewriteOutputError";
  }
}

export interface SelectionRewritePortRequest {
  prompt: string;
  runtimeSettings: SelectionRewriteRuntimeSettings;
  onProgress(event: SelectionRewriteProgress): void;
  signal: AbortSignal;
}

export type GenerateSelectionRewrite = (request: SelectionRewritePortRequest) => Promise<string>;
