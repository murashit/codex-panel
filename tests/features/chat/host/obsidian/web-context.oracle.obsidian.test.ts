// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import type * as obsidian from "obsidian";
import { expect, vi } from "vitest";
import { readWebUrl } from "../../../../../src/features/chat/host/obsidian/web-context.obsidian";
import { deferred } from "../../../../support/async";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { htmlToMarkdown, requestUrl, setupWebContextMocks } from "./web-context.fixture";
import { definition } from "./web-context.model";

setupWebContextMocks();

oracleProperty({
  ...definition,
  owns: ["src/features/chat/host/obsidian/web-context.obsidian.ts"],
  async driver(history, observe) {
    requestUrl.mockClear();
    htmlToMarkdown.mockClear();
    const response = deferred<obsidian.RequestUrlResponse>();
    requestUrl.mockReturnValue(
      Object.assign(response.promise, {
        arrayBuffer: response.promise.then((page) => page.arrayBuffer),
        json: response.promise.then((page) => page.json),
        text: response.promise.then((page) => page.text),
      }),
    );
    let current = true;
    const reading = readWebUrl(
      {
        resolveFileReference: () => null,
        viewWindow: () => window,
        isCurrent: () => current,
      },
      "https://example.com/article",
      "",
      emptyComposerInputSnapshot(),
    );

    await vi.waitFor(() => expect(requestUrl).toHaveBeenCalled());
    current = history;
    response.resolve({
      headers: {},
      json: {},
      arrayBuffer: new ArrayBuffer(0),
      status: 200,
      text: "<article>Readable article</article>",
    });
    const outcome = await reading.then(
      (value) => value.input.filter((item) => item.type === "additionalContext").map((item) => item.kind),
      () => "rejected",
    );
    observe("completed", outcome);
    if (!current) observe("converted after retirement", htmlToMarkdown.mock.calls.length > 0);
  },
});
