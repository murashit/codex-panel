// @vitest-environment jsdom
import { describe, expect, it, vi } from "vitest";
import { readWebUrl } from "../../../../../src/features/chat/host/obsidian/web-context.obsidian";
import { deferred } from "../../../../support/async";
import { emptyComposerInputSnapshot } from "../../support/composer-input";
import { requestUrl, setupWebContextMocks } from "./web-context.fixture";

setupWebContextMocks();

const reader = { resolveFileReference: () => null, viewWindow: () => window, isCurrent: () => true };

describe("web context reader", () => {
  it("cancels before converting a response for a closed view", async () => {
    let current = true;
    const reading = readArticle({ isCurrent: () => current });
    expect(requestUrl).toHaveBeenCalledOnce();
    current = false;
    await expect(reading).rejects.toThrow("Web import cancelled.");
  });

  it("attaches fetched Markdown as untrusted context while preserving prepared message input", async () => {
    const inputSnapshot = {
      ...emptyComposerInputSnapshot(),
      attachments: [{ kind: "image" as const, name: "Sketch.png", path: "Files/Sketch.png", marker: "[[Files/Sketch.png]]" }],
    };
    const resolveFileReference = (target: string) => (target === "Alpha" ? { name: "Alpha", path: "Notes/Alpha.md" } : null);

    const result = await readWebUrl(
      { ...reader, resolveFileReference },
      "https://example.com/article",
      "  Summarize [[Alpha]] [[Files/Sketch.png]]  ",
      inputSnapshot,
    );

    expect(requestUrl).toHaveBeenCalledWith(expect.objectContaining({ url: "https://example.com/article" }));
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
          value: expect.stringContaining("Notes/Alpha.md"),
        },
        { type: "fileReference", name: "Sketch.png", path: "Files/Sketch.png" },
        { type: "localImage", path: "Files/Sketch.png" },
      ],
    });
  });

  it("preserves exponents and logical operators in web context", async () => {
    requestUrl.mockResolvedValue({
      headers: {},
      json: {},
      arrayBuffer: new ArrayBuffer(0),
      status: 200,
      text: "<article><p>The limit is 10<sup>3</sup> requests.</p><table><tr><th>Condition</th></tr><tr><td>x || y</td></tr></table></article>",
    });

    const { input } = await readArticle();
    const context = input.find((part) => part.type === "additionalContext");
    expect(context).toMatchObject({ value: expect.stringContaining("10<sup>3</sup>") });
    expect(context).toMatchObject({ value: expect.stringContaining("x \\|\\| y") });
  });

  it("rejects HTTP error responses", async () => {
    requestUrl.mockResolvedValue({ headers: {}, json: {}, arrayBuffer: new ArrayBuffer(0), status: 400, text: "Error" });

    await expect(readArticle()).rejects.toThrow("Web request failed for https://example.com/article (HTTP 400).");
  });

  it("rejects empty converted content", async () => {
    requestUrl.mockResolvedValue({ headers: {}, json: {}, arrayBuffer: new ArrayBuffer(0), status: 200, text: "<body></body>" });

    await expect(readArticle()).rejects.toThrow("No readable web content found for https://example.com/article");
  });

  it.each(["file:///tmp/article.html", "https://user:secret@example.com/article"])(
    "rejects unsupported URL %s before fetching",
    async (url) => {
      await expect(readWebUrl(reader, url, "", emptyComposerInputSnapshot())).rejects.toThrow(`Unsupported web URL: ${url}`);
      expect(requestUrl).not.toHaveBeenCalled();
    },
  );

  it("rejects web requests that do not respond before the timeout", async () => {
    vi.useFakeTimers();
    const response = deferred<never>();
    requestUrl.mockReturnValue(
      Object.assign(response.promise, { arrayBuffer: response.promise, json: response.promise, text: response.promise }),
    );
    const reading = readArticle();
    await Promise.all([
      expect(reading).rejects.toThrow("Web request timed out for https://example.com/article."),
      vi.advanceTimersByTimeAsync(30_000),
    ]);
  });
});

function readArticle(options: Partial<Parameters<typeof readWebUrl>[0]> = {}) {
  return readWebUrl({ ...reader, ...options }, "https://example.com/article", "", emptyComposerInputSnapshot());
}
