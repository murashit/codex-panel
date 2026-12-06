// @vitest-environment jsdom
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { act } from "preact/test-utils";
import { vi } from "vitest";
import { GoalPanel } from "../../../../../src/features/chat/ui/goal/goal";
import { renderUiRoot, unmountUiRoot } from "../../../../../src/shared/ui/preact-root.dom";
import { installObsidianDomShims } from "../../../../support/dom";
import { threadGoalFixture as goal } from "../../../../support/thread-goal";
import { actions } from "./goal.fixture";
import { expectedHistory } from "./goal.model";

installObsidianDomShims();

oracleProperty({
  id: "goal.widget-lifetime",
  owns: ["src/features/chat/ui/goal/goal.tsx"],
  law: {
    statement: "Removing the host retires pointer actions before the next Preact effect flush.",
    authority: "Goal editing and expansion widget lifetime",
    limits: "Both editing and expanded read-only presentations.",
  },
  histories: [true, false],
  model: expectedHistory,
  async driver(history, observe) {
    const editing = history;
    const parent = document.createElement("div");
    document.body.appendChild(parent);
    const callbacks = actions();
    try {
      await act(async () => {
        renderUiRoot(
          parent,
          <GoalPanel
            goal={goal()}
            actions={callbacks}
            sendShortcut={() => "enter"}
            readOnly={false}
            editor={editing ? { objectiveDraft: "Draft" } : null}
            objectiveExpanded={!editing}
          />,
        );
      });
      parent.replaceChildren();
      // A host rebuild must retire callbacks before Preact's next effect flush.
      document.dispatchEvent(new Event("pointerdown", { bubbles: true }));
      observe("retired", [
        vi.mocked(callbacks.onCancelEditing).mock.calls.length,
        vi.mocked(callbacks.onObjectiveExpandedChange).mock.calls.length,
      ]);
    } finally {
      await act(async () => unmountUiRoot(parent));
      parent.remove();
    }
  },
  check: (_, trace, expected) => differs("trace", "goal.widget-lifetime", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired callback dismissed draft",
      law: "goal.widget-lifetime",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "retired", value: [1, 0] }],
    },
  ],
});
