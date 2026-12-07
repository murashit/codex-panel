import { setImmediate as settle } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { createActor } from "xstate";
import { selectionRewriteMachine } from "../../../src/features/selection-rewrite/machine";
import type { SelectionRewritePortRequest } from "../../../src/features/selection-rewrite/port";
import { deferred } from "../../support/async";
import { definition } from "./rewrite-session.model";

oracleProperty({
  ...definition,
  owns: ["src/features/selection-rewrite/machine.ts"],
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
});
