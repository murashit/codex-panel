// @vitest-environment jsdom
/**
 * Heading suggestions and the sent reference must use the same note that Obsidian resolves.
 *
 * ```ts
 * provider.headingTarget("Plan") // → only the resolved Plan note supplies headings
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import type { App } from "obsidian";
import { VaultNoteCandidateProvider } from "../../../../../src/features/chat/host/obsidian/vault-note-candidate-provider.obsidian";
import { TFile } from "../../../../mocks/obsidian";
import { createInput } from "../../support/composer-input-fixture";
import { definition } from "./wikilink-headings.model";

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/application/composer/suggestions.ts#wikiLinkHeadingCompletion",
    "src/features/chat/host/obsidian/vault-note-candidate-provider.obsidian.ts#VaultNoteCandidateProvider.headingTarget",
    "src/features/chat/host/obsidian/vault-note-candidate-provider.obsidian.ts#VaultNoteCandidateProvider.resolveFileReference",
  ],
  driver(folder, observe) {
    const files = ["A/Plan.md", "B/Plan.md"].map((path) => Object.assign(new TFile(path), { stat: { mtime: 1 } }));
    const app = {
      vault: { on: () => {}, getFiles: () => files },
      workspace: { on: () => {}, getLastOpenFiles: () => [] },
      metadataCache: {
        on: () => {},
        fileToLinktext: (file: TFile) => file.path.slice(0, -3),
        getFirstLinkpathDest: (target: string) =>
          files.find((file) => file.path === (target === "Plan" ? `${folder}/Plan.md` : `${target}.md`)) ?? null,
        getFileCache: (file: TFile) => ({ headings: [{ heading: `Section ${file.path[0]}`, level: 1 }] }),
      },
    } as unknown as App;
    const provider = new VaultNoteCandidateProvider(app);
    const { edit, input, sessionActor, insertFirstSuggestion, prepareInput, dispose } = createInput({ noteCandidateProvider: provider });
    try {
      edit("[[Plan#");
      const choices = sessionActor.getSnapshot().context.composer.suggestions;
      observe(
        "headings",
        choices.map((choice) => choice.display),
      );
      if (choices.length) {
        insertFirstSuggestion();
        observe(
          "sent files",
          prepareInput(input.draft).input.flatMap((item) => (item.type === "fileReference" ? [item.path] : [])),
        );
      }
    } finally {
      dispose();
      provider.dispose();
    }
  },
});
