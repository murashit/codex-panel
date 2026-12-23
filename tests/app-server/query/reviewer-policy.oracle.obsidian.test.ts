// @vitest-environment jsdom
/**
 * The shield and slash command respect the same reviewer restrictions. A thread override takes precedence
 * over the vault default.
 *
 * ```ts
 * submitComposer(host) // → a forbidden /auto-review switch leaves the reviewer unchanged
 * ```
 */
import { setImmediate as nextTask } from "node:timers/promises";
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import type { ClientRequestParams } from "../../../src/app-server/connection/rpc-messages";
import {
  composerElement,
  connectedClient,
  openedChatView,
  resumedThread,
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
    "src/app-server/protocol/runtime-config.ts#runtimeConfigSnapshotFromAppServerConfig",
    "src/domain/runtime/settings.ts#approvalsReviewerOrNull",
    "src/features/chat/domain/runtime/resolution.ts#resolveAutoReview",
    "src/features/chat/ui/composer/presentation.ts#composerStatus",
    "src/features/chat/application/runtime/settings-commands.ts#setAutoReview",
    "src/app-server/services/runtime-metadata.ts#readAllowedApprovalsReviewers",
    "src/app-server/services/runtime-metadata.ts#readEffectiveConfig",
  ],
  async driver({ control, allowed, configured, override }, observe) {
    const update = vi.fn(async (_params: ClientRequestParams<"thread/settings/update">) => ({}));
    const view = await openedChatView(
      connectedClient({
        "thread/resume": vi.fn().mockResolvedValue({ ...resumedThread("thread-1"), approvalsReviewer: override }),
        "config/read": vi.fn(async (raw: unknown) => ({
          config: { approvals_reviewer: (raw as ClientRequestParams<"config/read">).cwd === "/vault" ? configured : null },
          layers: null,
        })),
        "configRequirements/read": vi.fn().mockResolvedValue({ requirements: { allowedApprovalsReviewers: allowed } }),
        "thread/settings/update": vi.fn().mockImplementation(update),
      }),
    );
    try {
      if (override !== null) await view.surface.activateThread("thread-1", { focus: false });
      else await view.surface.connect();
      const shield = () => view.containerEl.querySelector('[data-icon="shield"].codex-panel__composer-meta-trigger');
      observe("initial reviewer", shield()?.classList.contains("is-active"));
      if (control === "shield") shield()?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true }));
      else {
        const input = composerElement(view);
        changeInputValue(input, "/auto-review");
        input.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
        await submitComposerByEnter(view);
      }
      await nextTask();
      observe("reviewer selection", {
        updates: update.mock.calls.map(([{ threadId, approvalsReviewer }]) => ({ threadId, approvalsReviewer })),
        active: shield()?.classList.contains("is-active"),
      });
    } finally {
      await view.onClose();
    }
  },
});
