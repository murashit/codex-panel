// @vitest-environment jsdom
import { differs, oracleProperty, pass } from "@tanstack/oracles";
import type * as obsidian from "obsidian";
import { readWebUrl } from "../../../../../src/features/chat/host/obsidian/web-context.obsidian";
import { deferred } from "../../../../support/async";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { htmlToMarkdown, requestUrl, setupWebContextMocks } from "./web-context.fixture";
import { expectedHistory } from "./web-context.model";

setupWebContextMocks();

oracleProperty({
  id: "web.import-ownership",
  owns: ["src/features/chat/host/obsidian/web-context.obsidian.ts"],
  law: {
    statement:
      "Only an import belonging to the current view can supply prepared input. Cancellation before response suppresses conversion.",
    authority: "Composer web import contract",
    limits: "Timely response or view invalidation before settlement.",
  },
  histories: [true, false],
  model: expectedHistory,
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
  check: (_, trace, expected) => differs("trace", "web.import-ownership", trace, expected) ?? pass,
  calibrations: [
    {
      name: "retired view receives web context",
      law: "web.import-ownership",
      history: { enumerated: 1 },
      corrupt: () => [{ checkpoint: "completed", value: [["untrusted"], 1, 1] }],
    },
  ],
});
