// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { act } from "preact/test-utils";
import { vi } from "vitest";
import { GoalPanel } from "../../../../../src/features/chat/ui/goal/goal";
import { renderUiRoot, unmountUiRoot } from "../../../../../src/shared/ui/preact-root.dom";
import { installObsidianDomShims } from "../../../../support/dom";
import { threadGoalFixture as goal } from "../../../../support/thread-goal";
import { actions } from "./goal.fixture";
import { definition } from "./goal.model";

installObsidianDomShims();

oracleProperty({
  ...definition,
  owns: ["src/features/chat/ui/goal/goal.tsx"],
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
});
