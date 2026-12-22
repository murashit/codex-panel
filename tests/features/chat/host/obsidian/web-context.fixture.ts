import * as obsidian from "obsidian";
import { beforeEach, type MockInstance, vi } from "vitest";

export let requestUrl: MockInstance<typeof obsidian.requestUrl>;

export function setupWebContextMocks() {
  beforeEach(() => {
    requestUrl = vi.spyOn(obsidian, "requestUrl");
    requestUrl.mockResolvedValue({
      headers: {},
      json: {},
      arrayBuffer: new ArrayBuffer(0),
      status: 200,
      text: "<html><head><title>Example</title></head><body><nav>Account and subscriptions</nav><article><p>Readable article</p></article></body></html>",
    });
  });
}
