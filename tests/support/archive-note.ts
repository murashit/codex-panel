import { fromMarkdown } from "mdast-util-from-markdown";

export function savedMessages(markdown: string) {
  const body = markdown.replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/u, "");
  return fromMarkdown(body).children.flatMap((block) =>
    block.type === "paragraph" ? [block.children.map((node) => (node.type === "text" ? node.value : "")).join("")] : [],
  );
}
