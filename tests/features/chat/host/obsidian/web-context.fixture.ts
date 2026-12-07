import * as obsidian from "obsidian";
import { beforeEach, type MockInstance, vi } from "vitest";

export let requestUrl: MockInstance<typeof obsidian.requestUrl>;

export let htmlToMarkdown: MockInstance<typeof obsidian.htmlToMarkdown>;

export function setupWebContextMocks() {
  beforeEach(() => {
    requestUrl = vi.spyOn(obsidian, "requestUrl");
    htmlToMarkdown = vi.spyOn(obsidian, "htmlToMarkdown");
    requestUrl.mockResolvedValue({
      headers: {},
      json: {},
      arrayBuffer: new ArrayBuffer(0),
      status: 200,
      text: "<html><head><title>Example</title></head><body><nav>Account and subscriptions</nav><article><p>Readable article</p></article></body></html>",
    });
    htmlToMarkdown.mockImplementation(
      (html) => (typeof html === "string" ? new DOMParser().parseFromString(html, "text/html").body : html).textContent?.trim() ?? "",
    );
  });
}
