import { oracleProperty } from "@tanstack/oracles";
import { panelDisplay } from "./state-selector.fixture";
import { definition } from "./state-selector.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/host/shell/panel-display.ts"],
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
});
