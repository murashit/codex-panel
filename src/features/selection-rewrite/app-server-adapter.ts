import { type EphemeralStructuredTurnRunner, structuredStringOutput } from "../../app-server/services/ephemeral-structured-turn";
import { SelectionRewriteOutputError, type SelectionRewritePort, type SelectionRewritePortRequest } from "./port";
import { SELECTION_REWRITE_DEVELOPER_INSTRUCTIONS, SELECTION_REWRITE_SERVICE_NAME } from "./prompt";

const SELECTION_REWRITE_TIMEOUT_MS = 120_000;

const REWRITE_OUTPUT = structuredStringOutput("replacementText");

export interface AppServerSelectionRewriteAdapterOptions {
  codexPath: string;
  cwd: string;
  runner: EphemeralStructuredTurnRunner;
}

export function createAppServerSelectionRewriteAdapter(options: AppServerSelectionRewriteAdapterOptions): SelectionRewritePort {
  return {
    generate: (request) => runAppServerSelectionRewrite(options, request),
  };
}

async function runAppServerSelectionRewrite(options: AppServerSelectionRewriteAdapterOptions, request: SelectionRewritePortRequest) {
  let preview = "";
  const lastAgentText = await options.runner({
    codexPath: options.codexPath,
    cwd: options.cwd,
    serviceName: SELECTION_REWRITE_SERVICE_NAME,
    developerInstructions: SELECTION_REWRITE_DEVELOPER_INSTRUCTIONS,
    prompt: request.prompt,
    outputSchema: REWRITE_OUTPUT.schema,
    timeoutMs: SELECTION_REWRITE_TIMEOUT_MS,
    serverRequestRejectionMessage: "Selection rewrite does not handle server requests.",
    exitedMessage: "Selection rewrite app-server exited.",
    timedOutMessage: "Timed out while rewriting the selection.",
    abortMessage: "Selection rewrite cancelled.",
    signal: request.signal,
    runtimeSettings: {
      model: request.runtimeSettings.rewriteSelectionModel,
      effort: request.runtimeSettings.rewriteSelectionEffort,
    },
    onProgress: (event) => {
      if (event.type === "reasoning-activity") {
        request.onActivity("reasoning");
        return;
      }
      preview = `${preview}${event.delta}`;
      request.onActivity("writing");
      request.onPreview(preview);
    },
  });
  const replacementText = REWRITE_OUTPUT.read(lastAgentText);
  if (replacementText === null)
    throw new SelectionRewriteOutputError("Codex did not return a valid selection rewrite response.", lastAgentText);
  return { replacementText };
}
