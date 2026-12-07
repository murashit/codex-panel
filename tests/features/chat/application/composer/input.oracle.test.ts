import { oracleProperty } from "@tanstack/oracles";
import { createInput } from "../../support/composer-input-fixture";
import { definition } from "./input.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/application/submission/input-claim.ts"],
  async driver(history, observe) {
    const { input, sessionActor } = createInput();
    input.setDraft("first message");
    const claim = await input.claimSubmission();

    observe("claim", [claim?.text, input.draft]);
    input.setDraft("next message");
    claim?.settle("accepted");
    observe("next", input.draft);
    const nextClaim = await input.claimSubmission();
    claim?.settle("failed");
    claim?.adoptPanelTarget("obsolete");
    observe("owner", [sessionActor.getSnapshot().context.inputClaim !== null, nextClaim?.isCurrent(), input.draft]);
    input.setDraft("later message");
    nextClaim?.settle(history);
    observe("settled", input.draft);
  },
});
