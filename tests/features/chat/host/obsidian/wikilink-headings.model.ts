import { differs, pass } from "@tanstack/oracles";
import type { OracleDefinition } from "../../../../support/oracle-definition";

type Destination = "A" | "B" | null;

export const definition = {
  id: "composer.wikilink-headings",
  law: {
    statement:
      "For a wikilink with a heading separator, the composer offers headings only from the note Obsidian resolves. Accepting a heading sends a reference to that note. An unresolved target offers no headings.",
    authority:
      "With A/Plan.md and B/Plan.md, typing `[[Plan#` and choosing a heading must agree with [Obsidian’s link resolution](https://docs.obsidian.md/Reference/TypeScript+API/MetadataCache/getFirstLinkpathDest), even if the vault lists the other note first.",
    limits:
      "Two same-named notes with one distinct heading each. The short name resolves to either file or neither. Resolution stays fixed through submission.",
  },
  histories: ["A", "B", null] as const,
  model: (folder: Destination) =>
    folder === null
      ? [{ checkpoint: "headings", value: [] }]
      : [
          { checkpoint: "headings", value: [`Section ${folder}`] },
          { checkpoint: "sent files", value: [`${folder}/Plan.md`] },
        ],
  check: (_, trace, expected) => differs("wikilink", "destination", trace, expected) ?? pass,
  calibrations: [
    {
      name: "first listed note supplies the headings",
      history: { enumerated: 1 },
      law: "destination",
      corrupt: (trace) => trace.map((step) => (step.checkpoint === "headings" ? { ...step, value: ["Section A"] } : step)),
    },
    {
      name: "accepting a heading sends the other file",
      history: { enumerated: 1 },
      law: "destination",
      corrupt: (trace) => trace.map((step) => (step.checkpoint === "sent files" ? { ...step, value: ["A/Plan.md"] } : step)),
    },
    {
      name: "an unresolved name falls back to a basename match",
      history: { enumerated: 2 },
      law: "destination",
      corrupt: () => [{ checkpoint: "headings", value: ["Section A"] }],
    },
  ],
} satisfies OracleDefinition<Destination>;
