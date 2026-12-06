// @vitest-environment jsdom
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import { act } from "preact/test-utils";
import { expect, vi } from "vitest";
import { notices } from "../../../mocks/obsidian";
import { deferred, waitForAsyncWork } from "../../../support/async";
import { installObsidianDomShims } from "../../../support/dom";
import { setupView, threadsHost, threadsView } from "./view.fixture";
import { expectedHistory } from "./view.model";

installObsidianDomShims();

setupView();

oracleProperty({
  id: "threads.view-notification",
  owns: ["src/features/threads/view/session.ts", "src/features/threads/view/view.obsidian.ts"],
  law: {
    statement: "A navigation failure can notify the owning open view only. Closing it suppresses a later failure.",
    authority: "Execution context and view ownership",
    limits: "Thread or new panel navigation with two failures and a close between.",
  },
  histories: ["thread", "new-panel"],
  model: expectedHistory,
  async driver(history, observe) {
    const target = history;
    notices.length = 0;
    const pending = deferred<void>();
    const navigate = vi.fn().mockRejectedValueOnce(new Error("Could not open panel")).mockReturnValueOnce(pending.promise);
    const host = threadsHost(target === "thread" ? { openThreadInAvailableView: navigate } : { openNewPanel: navigate });
    const view = await threadsView(host);
    await view.refresh();
    const selector = target === "thread" ? ".codex-panel-threads__row-main" : '[aria-label="Open new panel"]';
    view.containerEl.querySelector<HTMLElement>(selector)?.click();
    await waitForAsyncWork(() => {
      expect(notices).toEqual(["Could not open panel"]);
    });
    view.containerEl.querySelector<HTMLElement>(selector)?.click();
    await view.onClose();
    await act(async () => pending.reject(new Error("Closed view navigation failed")));
    const other = target === "thread" ? host.openNewPanel : host.openThreadInAvailableView;
    observe("notices", [navigate.mock.calls.length, vi.mocked(other).mock.calls.length, [...notices]]);
  },
  check: (_, trace, expected) => differs("trace", "threads.view-notification", trace, expected) ?? pass,
  calibrations: [
    {
      name: "late view error displayed",
      law: "threads.view-notification",
      history: { enumerated: 0 },
      corrupt: () => [{ checkpoint: "notices", value: [2, 0, ["Could not open panel", "Closed view navigation failed"]] }],
    },
  ],
});
