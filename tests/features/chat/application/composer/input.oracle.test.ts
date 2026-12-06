import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { createInput } from "../../support/composer-input-fixture";
import { expectedHistory } from "./input.model";

oracleProperty({
  id: "composer.draft-claim",
  owns: ["src/features/chat/application/submission/input-claim.ts"],
  law: {
    statement: "Only the current claim may restore text. Failed current submissions restore the claimed text ahead of subsequent typing.",
    authority: "Composer draft ownership and recovery contract",
    limits: "Two claims and a stale settle between them.",
  },
  histories: ["accepted", "failed"] as const,
  model: expectedHistory,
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
    observe("owner", [sessionActor.getSnapshot().context.inputClaim !== null, nextClaim?.isCurrent()]);
    input.setDraft("later message");
    nextClaim?.settle(history);
    observe("settled", input.draft);
  },
  check: (_, trace, expected) => differs("trace", "composer.draft-claim", trace, expected) ?? pass,
  calibrations: [
    {
      name: "old claim clears newer draft",
      law: "composer.draft-claim",
      history: { enumerated: 0 },
      corrupt: (t) => [...t.slice(0, -1), { checkpoint: "settled", value: "first message" }],
    },
  ],
});
