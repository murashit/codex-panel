// @vitest-environment jsdom
import { oracleProperty } from "@tanstack/oracles";
import type * as obsidian from "obsidian";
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
      (error: Error) => error.message,
    );
    observe("completed", [outcome, requestUrl.mock.calls.length, htmlToMarkdown.mock.calls.length]);
  },
});
