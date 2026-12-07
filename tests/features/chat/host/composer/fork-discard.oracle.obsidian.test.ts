// @vitest-environment jsdom

import { oracleProperty } from "@tanstack/oracles";
import { type App, Modal } from "obsidian";
import { vi } from "vitest";
import { confirmForkDiscard } from "../../../../../src/features/chat/host/composer/confirm-fork-discard.obsidian";
import { definition } from "./fork-discard.model";

oracleProperty({
  ...definition,
  owns: ["src/features/chat/host/composer/confirm-fork-discard.obsidian.ts"],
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
});
