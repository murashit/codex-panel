// @vitest-environment jsdom
/**
 * Only the foreground panel paints a retained editor selection. Releasing a background selection cannot
 * clear it.
 *
 * ```ts
 * provider.retainSelectionEmphasis(selection) // → the highlight follows panel ownership
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { VaultComposerContextReferenceProvider } from "../../../../../src/features/chat/host/obsidian/vault-composer-context-reference-provider.obsidian";
import { installObsidianDomShims } from "../../../../support/dom";
import { cleanups, editorFixture, setupVaultComposerContextReferenceProvider } from "./vault-composer-context-reference-provider.fixture";
import { definition } from "./vault-composer-context-reference-provider.model";

installObsidianDomShims();

setupVaultComposerContextReferenceProvider();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/host/obsidian/selection-binding.obsidian.ts",
    "src/features/chat/host/obsidian/vault-composer-context-reference-provider.obsidian.ts#VaultComposerContextReferenceProvider.retainSelectionEmphasis",
    "src/features/chat/host/obsidian/vault-composer-context-reference-provider.obsidian.ts#VaultComposerContextReferenceProvider.dispose",
    "src/features/chat/host/obsidian/vault-composer-context-reference-provider.obsidian.ts#VaultComposerContextReferenceProvider.syncSelectionEmphasisVisibility",
  ],
  async driver(history, observe) {
    const fixture = editorFixture();
    let secondForeground = false;
    const second = new VaultComposerContextReferenceProvider(fixture.app, () => secondForeground);
    cleanups.push(() => second.dispose());
    const painting = () =>
      [...fixture.view.containerEl.querySelectorAll(".codex-panel-selection-emphasis")].map((element) => element.textContent);
    fixture.cm.dispatch({ selection: { anchor: 0, head: 5 } });
    const firstRetained = fixture.provider.retainSelectionEmphasis(fixture.provider.contextReferences().selection);
    fixture.cm.dispatch({ selection: { anchor: 6, head: 10 } });
    const secondRetained = second.retainSelectionEmphasis(second.contextReferences().selection);

    observe("captured", [!!firstRetained, !!secondRetained]);
    fixture.panel.focus();
    fixture.setActive(null);
    observe("first", painting());
    secondForeground = true;
    fixture.setOtherView();
    observe("second", painting());
    secondForeground = false;
    fixture.setActive(null);
    observe("first again", painting());
    if (history === "close background" || history === "release background") {
      secondRetained?.setEnabled(false);
      observe("background hidden", painting());
      secondRetained?.setEnabled(true);
      observe("background enabled", painting());
      if (history === "close background") second.dispose();
      else secondRetained?.release();
      observe("background gone", painting());
      firstRetained?.setEnabled(false);
      observe("foreground hidden", painting());
      firstRetained?.setEnabled(true);
      observe("foreground enabled", painting());
      fixture.provider.dispose();
    } else {
      fixture.provider.dispose();
      observe("disposed", painting());
      if (history === "refocus survivor") {
        secondForeground = true;
        fixture.setOtherView();
        observe("surviving", painting());
      }
    }
    second.dispose();
    observe("closed", painting());
  },
});
