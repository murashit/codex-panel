// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import { act } from "preact/test-utils";
import { vi } from "vitest";
import { deferred } from "../../../support/async";
import { installObsidianDomShims } from "../../../support/dom";
import { threadCatalogFixture, threadListRecord } from "../../../support/thread-catalog";
import { definition } from "./initial-list.model";
import { setupView, threadsHost, threadsView } from "./view.fixture";

installObsidianDomShims();
setupView();

oracleProperty({
  ...definition,
  check: definition.check,
  owns: ["src/features/threads/view/session.ts"],
  async driver(titles, observe) {
    const initial = deferred<ReturnType<typeof threadListRecord>[]>();
    const { catalog } = threadCatalogFixture(() => initial.promise);
    const refresh = vi.spyOn(catalog, "refreshActiveThreads");
    const view = await threadsView(threadsHost({ threadCatalog: catalog }));
    const root = view.containerEl;
    const snapshot = () => ({
      loading: /loading/i.test(root.querySelector('[role="status"]')?.textContent ?? ""),
      empty: !!root.querySelector(".codex-panel-threads__empty"),
      titles: [...root.querySelectorAll(".codex-panel-threads__row-title")].map((row) => row.textContent),
    });
    observe("pending", snapshot());
    await act(async () => {
      initial.resolve(titles.map((name, index) => threadListRecord({ id: String(index), name })));
      await refresh.mock.results[0]?.value;
    });
    observe("resolved", snapshot());
  },
});
