// @vitest-environment jsdom
/**
 * Desktop notifications follow the workspace focus at each approval and turn completion.
 *
 * ```ts
 * actor.send(approval) // → one notification when enabled and working outside Obsidian
 * actor.send(completion) // → silence when editing another note in Obsidian
 * ```
 *
 * A second approval can arrive after the user switches applications while the first
 * is still pending. Count calls to the desktop API before and after switching.
 */
import { oracleProperty } from "@tanstack/oracles";
import { desktopNotifications } from "./desktop-notifications.fixture";
import { normalizeSettings } from "../../../../../src/settings/preferences";
import { appServerApprovalRequest } from "../../../../../src/features/chat/app-server/inbound/server-request-adapter";
import { commandApprovalRequestFixture } from "../../../../support/server-requests";
import { installObsidianDomShims } from "../../../../support/dom";
import { createSessionThread } from "../../support/activation-event";
import { sessionRuntimeFixture } from "./runtime.fixture";
import { definition } from "./desktop-notifications.model";

installObsidianDomShims();
oracleProperty({
  ...definition,
  check: definition.check,
  owns: [
    "src/features/chat/application/state/data-transitions.ts",
    "src/features/chat/host/session/desktop-notifications.obsidian.ts",
    "src/settings/preferences.ts#normalizeSettings",
  ],
  async driver({ enabled, focused, returned }, observe) {
    const settings = normalizeSettings({ desktopNotifications: enabled });
    const { runtime, sessionActor: actor } = sessionRuntimeFixture({
      environment: { plugin: { settings: () => settings }, obsidian: { isForeground: () => false } },
    });
    const { hasFocus, banners } = desktopNotifications();
    hasFocus.mockReturnValue(focused);
    try {
      createSessionThread(actor);
      actor.send({ type: "turn.started", threadId: "thread", turnId: "turn" });
      for (const id of [1, 2]) {
        const approval = appServerApprovalRequest(commandApprovalRequestFixture(id));
        if (!approval) throw new Error("Expected approval");
        actor.send({ type: "request.approval-queued", approval });
        observe(id === 1 ? "first approval" : "second approval", banners.length);
        hasFocus.mockReturnValue(returned);
      }
      for (const requestId of [1, 2]) actor.send({ type: "request.resolved", requestId });
      actor.send({ type: "turn.completed", turnId: "turn", outcome: "completed", turnItems: [] });
      observe("completion", banners.length);
    } finally {
      await runtime.dispose(() => undefined);
    }
  },
});
