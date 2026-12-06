import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { panelDisplay } from "./state-selector.fixture";
import { expectedHistory } from "./state-selector.model";

oracleProperty({
  id: "display.observer-lifetime",
  owns: ["src/features/chat/host/shell/panel-display.ts"],
  law: {
    statement: "A late subscriber receives the current draft and then only distinct updates until it unsubscribes.",
    authority: "Panel display subscriptions",
    limits: "Subscription before or after the first update, followed by detachment.",
  },
  histories: [true, false],
  model: expectedHistory,
  async driver(history, observe) {
    const { actor, display } = panelDisplay();
    const drafts: string[] = [];
    const set = (draft: string) => actor.send({ type: "composer.draft-set", draft });
    if (history) {
      observe("before subscribing", display.composer.value.draft);
      set("first");
    }
    const unsubscribe = display.composer.subscribe((view) => drafts.push(view.draft));
    if (!history) set("first");
    set("first");
    set("second");
    unsubscribe();
    set("retired");
    observe("delivered", drafts);
  },
  check: (_, trace, expected) => differs("trace", "display.observer-lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "detached subscriber received update",
      law: "display.observer-lifetime",
      history: { enumerated: 0 },
      corrupt: (trace) =>
        trace.map((entry) =>
          entry.checkpoint === "delivered" && Array.isArray(entry.value) ? { ...entry, value: [...entry.value, "retired"] } : entry,
        ),
    },
  ],
});
