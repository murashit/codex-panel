// @vitest-environment jsdom
/**
 * Permissions and usage windows update independently. Each successful read replaces that resource's
 * previous values.
 *
 * ```ts
 * queries.refreshAppServerMetadata() // → a failed permission read leaves the usage meter free to update
 * ```
 */
import { oracleProperty } from "@tanstack/oracles";
import { vi } from "vitest";
import {
  composerElement,
  connectedClient,
  openedChatView,
  requiredButton,
  setupViewConnectionHarness,
} from "../../features/chat/host/view-connection-harness";
import { changeInputValue } from "../../support/dom";
import { appServerRateLimit } from "./metadata-refresh.fixture";
import { definition } from "./metadata-refresh.model";

setupViewConnectionHarness();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/app-server/protocol/runtime-metrics.ts#rateLimitSnapshotFromAccountRateLimitsResponse",
    "src/app-server/query/metadata-queries.ts",
    "src/app-server/services/runtime-metadata.ts#readAccountRateLimits",
    "src/features/chat/application/slash-commands/suggestions.ts#permissionProfileOverrideSuggestions",
    "src/features/chat/ui/runtime/status.ts#rateLimitSummary",
    "src/features/chat/ui/toolbar/toolbar.tsx#RateLimitPanel",
    "src/features/chat/host/shell/display-resources.ts#observePermissionProfilesProbe",
    "src/features/chat/host/shell/display-resources.ts#observeRateLimitsResource",
  ],
  async driver(failure, observe) {
    let round = 0;
    vi.useFakeTimers();
    const client = connectedClient({
      "permissionProfile/list": vi.fn(async () => {
        if (round === 1 && failure === "permissions") throw new Error("Permissions offline");
        return {
          data: [
            { id: [":first", ":second", ":third"][round], description: null, allowed: true },
            { id: ":blocked", description: null, allowed: false },
          ],
          nextCursor: null,
        };
      }),
      "account/rateLimits/read": vi.fn(async () => {
        if (round === 1 && failure === "limits") throw new Error("Limits offline");
        return {
          rateLimits: {
            ...appServerRateLimit([17, 43, 62][round] ?? 0),
            secondary: round === 2 ? null : { usedPercent: round === 0 ? 29 : 51, windowDurationMins: 10_080, resetsAt: null },
            individualLimit: {
              used: ["$9", "$37", "$54"][round],
              limit: "$100",
              remainingPercent: [91, 63, 46][round],
              resetsAt: 1_800_000_000,
            },
          },
          rateLimitsByLimitId: null,
        };
      }),
    });
    const view = await openedChatView(client);
    try {
      await view.surface.connect();
      requiredButton(view.containerEl, ".codex-panel__status-menu-toggle").click();
      const composer = composerElement(view);
      composer.focus();
      changeInputValue(composer, "/permissions :");
      for (const checkpoint of ["initial display", "partial refresh", "recovered"]) {
        if (round > 0) {
          const refresh = [...view.containerEl.querySelectorAll<HTMLElement>(".codex-panel__status-panel-item")].find(
            (item) => item.textContent === "Refresh",
          );
          refresh?.click();
        }
        await vi.advanceTimersByTimeAsync(1);
        const choices = [...view.containerEl.querySelectorAll(".codex-panel__suggestion-label")].map((item) => item.textContent);
        const usage = Object.fromEntries(
          [...view.containerEl.querySelectorAll(".codex-panel__limit-panel-row")].map((row) => [
            row.querySelector(".codex-panel__limit-panel-label")?.textContent,
            row.querySelector(".codex-panel__limit-panel-value")?.textContent,
          ]),
        );
        observe(checkpoint, { choices, usage });
        round++;
      }
    } finally {
      await view.onClose();
      vi.useRealTimers();
    }
  },
});
