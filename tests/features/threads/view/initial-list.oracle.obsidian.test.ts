// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { expect, vi } from "vitest";
import { deferred } from "../../../support/async";
import { installObsidianDomShims } from "../../../support/dom";
import { threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { definition } from "./initial-list.model";
import { setupView, threadsHost, threadsView } from "./view.fixture";

installObsidianDomShims();
setupView();

oracleProperty({
  ...definition,
  owns: ["src/features/threads/view/session.ts"],
  async driver(titles, observe) {
    const initial = deferred<ReturnType<typeof threadListRecord>[]>();
    const { catalog } = threadCatalogFixture(() => initial.promise);
    const view = await threadsView(threadsHost({ threadCatalog: catalog }));
    const root = view.containerEl;
    const snapshot = () => ({
      loading: root.querySelector('[role="status"]')?.textContent === "Loading threads...",
      empty: root.textContent.includes("No threads"),
      titles: [...root.querySelectorAll(".codex-panel-threads__row-title")].map((row) => row.textContent),
    });
    await vi.waitFor(() => expect(snapshot().loading).toBe(true));
    observe("pending", snapshot());
    initial.resolve(titles.map((name, index) => threadListRecord({ id: String(index), name })));
    await vi.waitFor(() => expect(root.querySelector('[role="status"]')).toBeNull());
    observe("resolved", snapshot());
  },
});
