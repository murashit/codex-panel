import assert from "node:assert/strict";

import { useObsidian, resetProfile } from "../run-desktop.mjs";
import { test as base } from "vitest";
import { beginDiagnostics, diagnose } from "../desktop-driver.mjs";
import { connectPanel, seedTagNotes, startConversation } from "../desktop.mjs";

async function reset({ evaluate }) {
  await evaluate(`(async () => {
    app.setting.close();
    document.querySelectorAll(".notice").forEach(notice => notice.remove());
    for (const type of ["codex-panel-view", "codex-threads-view", "markdown"]) {
      app.workspace.detachLeavesOfType(type);
    }
    await app.plugins.disablePlugin("codex-panel");
    app.saveLocalStorage("codex-panel:secret-environment", []);
    await app.workspace.revealLeaf(app.workspace.getLeavesOfType("file-explorer")[0]);
    for (const item of [...app.vault.getRoot().children]) {
      if (!["Tag sample.md", "Tag variant.md"].includes(item.path)) await app.vault.delete(item, true);
    }
  })()`);
  await resetProfile();
  await evaluate('app.plugins.enablePlugin("codex-panel")');
  assert.ok(await evaluate('Boolean(app.commands.commands["codex-panel:open-panel"])'), "Panel registered its commands");
}

export const test = base.extend({
  vault: [process.env.PANEL_VAULT, { scope: "worker" }],
  obsidian: [useObsidian, { scope: "worker" }],
  desktop: async ({ task, obsidian }, use) => {
    beginDiagnostics(task.name.replaceAll(/[^a-z0-9]+/gi, "-"));
    try {
      if (obsidian.used) await reset(obsidian.source);
      obsidian.used = true;
      await use(obsidian);
    } finally {
      if (task.result?.state === "fail") await diagnose(obsidian.source);
    }
  },
  panel: async ({ desktop }, use) => {
    await connectPanel(desktop.source);
    await seedTagNotes(desktop.source.evaluate);
    await use(desktop.source);
  },
  conversation: async ({ panel }, use) => {
    await use({ source: panel, originalThread: await startConversation(panel) });
  },
});
