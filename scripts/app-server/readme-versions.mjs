import { fromMarkdown } from "mdast-util-from-markdown";
import { visit } from "unist-util-visit";
import { parseVersion } from "../version.mjs";

export function readmeVersions(markdown) {
  const versions = new Map();
  visit(fromMarkdown(markdown), "link", (link) => {
    if (link.url !== "manifest.json" && link.url !== "src/app-server/compatibility.json") return;
    const [label] = link.children;
    if (label?.type !== "text" || link.children.length !== 1 || !parseVersion(label.value)) return;
    if (versions.has(link.url)) {
      throw new Error(`Expected a single version link to ${link.url} in README.md`);
    }
    versions.set(link.url, label);
  });
  return versions;
}
