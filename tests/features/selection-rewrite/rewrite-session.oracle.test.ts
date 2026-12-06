import { setImmediate as settle } from "node:timers/promises";
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { createActor } from "xstate";
import { selectionRewriteMachine } from "../../../src/features/selection-rewrite/machine";
import type { SelectionRewritePortRequest } from "../../../src/features/selection-rewrite/port";
import { deferred } from "../../support/async";
import { expectedRewrite, type Result } from "./rewrite-session.model";

const outcomes: Result[] = ["success", "failure"];
oracleProperty({
  id: "rewrite.generation",
  owns: ["src/features/selection-rewrite/machine.ts"],
  law: {
    statement: "Only the current generation supplies preview and final text. Each retry starts a fresh attempt after success or failure.",
    authority: "README selection rewrite and retry workflow",
    limits: "Two attempts, including late progress from each settled attempt.",
  },
  histories: outcomes.flatMap((first) => outcomes.map((second) => [first, second])),
  model: expectedRewrite,
  async driver(results, observe) {
    let gate = deferred<string>();
    const requests: SelectionRewritePortRequest[] = [];
    const position = { line: 0, ch: 0 };
    const actor = createActor(selectionRewriteMachine, {
      input: {
        generateRewrite: (request) => {
          requests.push(request);
          return gate.promise;
        },
        runtimeSettings: () => ({ rewriteSelectionModel: null, rewriteSelectionEffort: null }),
        input: {
          filePath: "note.md",
          originalText: "old",
          noteText: "old",
          selectionOffsets: { from: 0, to: 3 },
          targetRange: { from: position, to: { line: 0, ch: 3 } },
        },
      },
    }).start();
    function record(checkpoint: string) {
      const { value, context } = actor.getSnapshot();
      observe(checkpoint, [value, context.streamText, context.proposal?.replacementText ?? null]);
    }
    try {
      for (const [index, result] of results.entries()) {
        gate = deferred<string>();
        actor.send({ type: "generate", instruction: "revise" });
        requests[index]?.onProgress({ type: "preview", text: String(index) });
        requests[index - 1]?.onProgress({ type: "preview", text: "stale" });
        record("progress");
        if (result === "success") gate.resolve(`replacement ${index}`);
        else gate.reject(new Error("retry"));
        await settle();
        requests[index]?.onProgress({ type: "preview", text: "late" });
        record("settlement");
      }
    } finally {
      actor.stop();
    }
  },
  check: (_, trace, expected) => differs("rewrite", "generation", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired generation overwrites preview",
      law: "generation",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v, i) => (i === 2 ? { ...v, value: ["generating", "stale", null] } : v)),
    },
  ],
});
