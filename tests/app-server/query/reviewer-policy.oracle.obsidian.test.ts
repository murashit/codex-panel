// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ClientRequestParams } from "../../../src/app-server/connection/rpc-messages";
import {
  composerElement,
  connectedClient,
  openedChatView,
  setupViewConnectionHarness,
  submitComposerByEnter,
} from "../../features/chat/host/view-connection-harness";
import { changeInputValue } from "../../support/dom";
import { definition } from "./reviewer-policy.model";

setupViewConnectionHarness();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/query/metadata-queries.ts",
    "src/features/chat/application/runtime/settings-commands.ts#setAutoReview",
    "src/app-server/services/runtime-metadata.ts#readAllowedApprovalsReviewers",
    "src/app-server/services/runtime-metadata.ts#readEffectiveConfig",
  ],
  async driver({ control, allowed }, observe) {
    const update = vi.fn(async (_params: ClientRequestParams<"thread/settings/update">) => ({}));
    const view = await openedChatView(
      connectedClient({
        "config/read": vi.fn(async (raw: unknown) => ({
          config: { approvals_reviewer: (raw as ClientRequestParams<"config/read">).cwd === "/vault" ? "user" : "auto_review" },
          layers: null,
        })),
        "configRequirements/read": vi
          .fn()
          .mockResolvedValue({ requirements: { allowedApprovalsReviewers: allowed ? ["user", "auto_review"] : ["user"] } }),
        "thread/settings/update": vi.fn().mockImplementation(update),
      }),
    );
    try {
      await view.surface.activateThread("thread-1", { focus: false });
      const shield = () => view.containerEl.querySelector('[data-icon="shield"].codex-panel__composer-meta-trigger');
      if (control === "shield") shield()?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      else {
        const input = composerElement(view);
        changeInputValue(input, "/auto-review");
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await submitComposerByEnter(view);
      }
      await new Promise<void>((resolve) => setImmediate(resolve));
      observe("reviewer selection", {
        updates: update.mock.calls.map(([{ threadId, approvalsReviewer }]) => ({ threadId, approvalsReviewer })),
        active: shield()?.classList.contains("is-active"),
      });
    } finally {
      await view.onClose();
    }
  },
});
