import { fromMarkdown } from "mdast-util-from-markdown";
import { describe, expect, it } from "vitest";
import { codexThreadIdFromHref, threadReferenceMarkdown } from "../../../src/domain/threads/links";
import { panelThreadFixture } from "../../support/panel-thread";

describe("Codex thread deep links", () => {
  it("round-trips a thread id with URL and Markdown delimiters", () => {
    const id = ")a(/?# %[]あ😀";
    const markdown = threadReferenceMarkdown(panelThreadFixture({ id, name: "Thread" }));
    const paragraph = fromMarkdown(markdown).children[0];
    const link = paragraph?.type === "paragraph" ? paragraph.children[0] : undefined;
    expect(codexThreadIdFromHref(link?.type === "link" ? link.url : "")).toBe(id);
  });

  it.each(["https://example.com", "codex://threads/", "codex://threads/a/b", "codex://threads/a?view=1"])(
    "rejects a non-thread or decorated href: %s",
    (href) => {
      expect(codexThreadIdFromHref(href)).toBeNull();
    },
  );

  it("rejects malformed encoding and excessively long thread ids", () => {
    expect(codexThreadIdFromHref("codex://threads/%E0%A4%A")).toBeNull();
    const longestId = "x".repeat(160);
    expect(codexThreadIdFromHref(`codex://threads/${longestId}`)).toBe(longestId);
    expect(codexThreadIdFromHref(`codex://threads/${longestId}x`)).toBeNull();
  });

  it("keeps Markdown syntax in the title literal", () => {
    const name = "[Plan] \\ Notes *emphasis* `code` <tag>";
    const markdown = threadReferenceMarkdown(panelThreadFixture({ id: "thread-1", name }));
    expect(fromMarkdown(markdown).children).toMatchObject([
      { type: "paragraph", children: [{ type: "link", url: "codex://threads/thread-1", children: [{ type: "text", value: name }] }] },
    ]);
  });

  it("does not split an emoji at the title boundary", () => {
    const title = `${"a".repeat(92)}😀tail`;

    expect(threadReferenceMarkdown(panelThreadFixture({ id: "thread-1", name: title }))).toBe(
      `[${"a".repeat(92)}😀...](codex://threads/thread-1)`,
    );
  });
});
