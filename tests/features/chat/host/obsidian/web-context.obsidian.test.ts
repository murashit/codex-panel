// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { readWebUrl } from "../../../../../src/features/chat/host/obsidian/web-context.obsidian";
import { deferred } from "../../../../support/async";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { htmlToMarkdown, requestUrl, setupWebContextMocks } from "./web-context.fixture";

setupWebContextMocks();

describe("web context reader", () => {
  it("attaches fetched Markdown as untrusted context while preserving prepared message input", async () => {
    const inputSnapshot = {
      ...emptyComposerInputSnapshot(),
      attachments: [{ kind: "image" as const, name: "Sketch.png", path: "Files/Sketch.png", marker: "[[Files/Sketch.png]]" }],
    };
    const resolveFileReference = (target: string) => (target === "Alpha" ? { name: "Alpha", path: "Notes/Alpha.md" } : null);

    const result = await readWebUrl(
      {
        resolveFileReference,
        viewWindow: () => window,
      },
      "https://example.com/article",
      "  Summarize [[Alpha]] [[Files/Sketch.png]]  ",
      inputSnapshot,
    );

    expect(requestUrl).toHaveBeenCalledWith({ url: "https://example.com/article", method: "GET", throw: false });
    expect(result).toEqual({
      text: "https://example.com/article Summarize [[Alpha]] [[Files/Sketch.png]]",
      input: [
        { type: "text", text: "https://example.com/article Summarize [[Alpha]] [[Files/Sketch.png]]" },
        {
          type: "additionalContext",
          key: "codex_panel_web_context",
          kind: "untrusted",
          value: "Web page context for the current user input:\nSource: https://example.com/article\nTitle: Example\n\nReadable article",
        },
        { type: "fileReference", name: "Alpha", path: "Notes/Alpha.md" },
        {
          type: "additionalContext",
          key: "codex_panel_obsidian_context",
          kind: "untrusted",
          value: "Obsidian references for the current user input:\n- [[Alpha]] -> Notes/Alpha.md",
        },
        { type: "fileReference", name: "Sketch.png", path: "Files/Sketch.png" },
        { type: "localImage", path: "Files/Sketch.png" },
      ],
    });
  });

  it("rejects HTTP error responses", async () => {
    requestUrl.mockResolvedValue({ headers: {}, json: {}, arrayBuffer: new ArrayBuffer(0), status: 400, text: "Error" });

    await expect(readArticle()).rejects.toThrow("Web request failed for https://example.com/article (HTTP 400).");

    expect(htmlToMarkdown).not.toHaveBeenCalled();
  });

  it("rejects empty converted content", async () => {
    htmlToMarkdown.mockReturnValue("  \n");

    await expect(readArticle()).rejects.toThrow("No readable web content found for https://example.com/article");
  });

  it.each(["file:///tmp/article.html", "https://user:secret@example.com/article"])(
    "rejects unsupported URL %s before fetching",
    async (url) => {
      await expect(
        readWebUrl({ resolveFileReference: () => null, viewWindow: () => window }, url, "", emptyComposerInputSnapshot()),
      ).rejects.toThrow(`Unsupported web URL: ${url}`);
      expect(requestUrl).not.toHaveBeenCalled();
    },
  );

  it("rejects web requests that do not respond before the timeout", async () => {
    vi.useFakeTimers();
    try {
      const response = deferred<never>();
      requestUrl.mockReturnValue(
        Object.assign(response.promise, { arrayBuffer: response.promise, json: response.promise, text: response.promise }),
      );
      const reading = readWebUrl(
        {
          resolveFileReference: () => null,
          viewWindow: () => window,
          requestTimeoutMs: 10,
        },
        "https://example.com/article",
        "",
        emptyComposerInputSnapshot(),
      );
      await Promise.all([
        expect(reading).rejects.toThrow("Web request timed out for https://example.com/article."),
        vi.advanceTimersByTimeAsync(10),
      ]);
    } finally {
      vi.useRealTimers();
    }
  });
});

function readArticle() {
  return readWebUrl(
    { resolveFileReference: () => null, viewWindow: () => window },
    "https://example.com/article",
    "",
    emptyComposerInputSnapshot(),
  );
}
