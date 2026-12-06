// @vitest-environment jsdom

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { type App, Modal } from "obsidian";
import { vi } from "vitest";
import { confirmForkDiscard } from "../../../../../src/features/chat/host/composer/confirm-fork-discard.obsidian";
import { expectedHistory } from "./fork-discard.model";

oracleProperty({
  id: "fork.discard-consent",
  owns: ["src/features/chat/host/composer/confirm-fork-discard.obsidian.ts"],
  law: {
    statement: "Only the explicit discard action authorizes loss of the draft. Closing always releases the dialog contents.",
    authority: "Draft preservation when returning to the source thread",
    limits: "Dismissal and both dialog buttons.",
  },
  histories: ["close", "keep", "discard"],
  model: expectedHistory,
  async driver(history, observe) {
    const open = vi.spyOn(Modal.prototype, "open");
    try {
      const result = confirmForkDiscard({} as App);
      const modal = open.mock.contexts.at(-1);
      if (!(modal instanceof Modal)) throw new Error("Dialog did not open");
      if (history === "close") modal.close();
      else {
        const label = history === "keep" ? "Keep editing" : "Discard and return";
        const matches = Array.from(modal.contentEl.querySelectorAll("button")).filter((button) => button.textContent === label);
        const [action] = matches;
        if (!action || matches.length !== 1) throw new Error(`Expected one button named ${label}`);
        action.click();
      }
      observe("closed", [await result, modal.contentEl.childElementCount]);
    } finally {
      open.mockRestore();
    }
  },
  check: (_, trace, expected) => differs("trace", "fork.discard-consent", trace, expected) ?? pass,
  calibrations: [
    {
      name: "dismissal discarded draft",
      law: "fork.discard-consent",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "closed", value: [true, 0] }],
    },
  ],
});
