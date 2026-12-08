// @vitest-environment jsdom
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
  owns: ["src/features/chat/host/obsidian/selection-binding.obsidian.ts"],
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
    fixture.provider.dispose();
    observe("disposed", painting());
    if (history) {
      secondForeground = true;
      fixture.setOtherView();
      observe("surviving", painting());
    }
    second.dispose();
    observe("closed", painting());
  },
});
