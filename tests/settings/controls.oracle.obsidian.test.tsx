// @vitest-environment jsdom

import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { render } from "preact";
import { act } from "preact/test-utils";
import { ObsidianCommitTextInput } from "../../src/settings/ui/controls.obsidian";
import { installObsidianDomShims } from "../support/dom";
import { expectPresent } from "../support/expect-present";
import { expectedHistory } from "./controls.model";

installObsidianDomShims();
oracleProperty({
  id: "settings.focused-input",
  owns: ["src/settings/ui/controls.obsidian.tsx"],
  law: {
    statement: "A focused native input preserves the unsaved draft across external changes; unmount releases its commit listeners.",
    authority: "Settings editing contract",
    limits: "Both blur and Enter commit; IME composition and stale events after unmount.",
  },
  histories: ["blur", "enter"],
  model: expectedHistory,
  async driver(history, observe) {
    const host = document.body.appendChild(document.createElement("div"));
    const committed: string[] = [];
    const show = (value: string) =>
      act(() =>
        render(
          <ObsidianCommitTextInput value={value} placeholder="Path" normalizeValue={(s) => s.trim()} onCommit={(s) => committed.push(s)} />,
          host,
        ),
      );
    try {
      await show("old");
      const input = expectPresent(host.querySelector("input"));
      input.focus();
      input.value = " draft ";
      await show("external");
      input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", isComposing: true }));
      observe("editing", [input.value, [...committed]]);
      input.dispatchEvent(history === "blur" ? new Event("blur") : new KeyboardEvent("keydown", { key: "Enter" }));
      observe("commit", [input.value, [...committed]]);
      await act(() => render(null, host));
      input.value = "retired";
      input.dispatchEvent(new Event("blur"));
      observe("retired", committed);
    } finally {
      await act(() => render(null, host));
      host.remove();
    }
  },
  check: (_, trace, expected) => differs("trace", "settings.focused-input", trace, expected) ?? pass,
  calibrations: [
    {
      name: "external update replaces focused draft",
      law: "settings.focused-input",
      history: { enumerated: 0 },
      corrupt: (t) => t.map((v) => (v.checkpoint === "editing" ? { ...v, value: ["external", []] } : v)),
    },
  ],
});
