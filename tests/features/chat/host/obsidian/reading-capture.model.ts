// Reading view supplies the visible quote, not the note's underlying editor selection.
// A preview redraw may replace the DOM while leaving that quote valid; changing the note itself may not.
import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

const events = ["preview redraw", "note modified", "explicit deselection", "crossing selection", "file switch"] as const;
interface History {
  capture: "mouse" | "keyboard";
  event: (typeof events)[number];
}
const original = { path: "Alpha.md", text: "First visible passage" };

export const definition = {
  id: "selection.reading-capture",
  law: {
    statement:
      "A Reading-view quote survives focusing Panel and redrawing the same note. Changing or switching the note, clearing the selection or selecting across the note boundary retires it. Only a fresh selection in the current note replaces it.",
    authority: "README @selection and Reading-view source ownership",
    limits:
      "Mouse and keyboard capture, deselection and cross-boundary selection in two notes; redraw, modification and file switch before a fresh quote.",
  },
  histories: (["mouse", "keyboard"] as const).flatMap((capture) => events.map((event) => ({ capture, event }))),
  model: (h) => [
    { checkpoint: "selected", value: original },
    { checkpoint: "in Panel", value: original },
    { checkpoint: "after change", value: h.event === "preview redraw" ? original : null },
    { checkpoint: "fresh selection", value: { path: h.event === "file switch" ? "Beta.md" : "Alpha.md", text: "Second visible passage" } },
  ],
  check: (_, trace, expected) => differs("reference", "selection.reading-capture", trace, expected) ?? pass,
  calibrations: [
    {
      name: "redrawing the preview loses the chosen excerpt",
      law: "selection.reading-capture",
      history: { enumerated: 0 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "after change" ? { ...entry, value: null } : entry)),
    },
    {
      name: "modifying a note keeps offering a stale excerpt",
      law: "selection.reading-capture",
      history: { enumerated: 1 },
      corrupt: (trace) => trace.map((entry) => (entry.checkpoint === "after change" ? { ...entry, value: original } : entry)),
    },
  ],
} satisfies OracleDefinition<History>;
