import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fromMarkdown } from "mdast-util-from-markdown";
import { parseVersion } from "../version.mjs";

const categories = ["Breaking Changes", "Compatibility", "Features & Changes", "Bug Fixes"];

export function validateNotes(body, repository, previous, tag) {
  if (!parseVersion(previous) || !parseVersion(tag) || previous === tag)
    throw new Error("Expected distinct previous and final release tags");
  const comparison = `[Full Changelog](https://github.com/${repository}/compare/${previous}...${tag})`;
  const lines = (body ?? "").replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  if (lines.at(-1) !== comparison || lines.at(-2) !== "") throw new Error(`End release notes with a blank line and ${comparison}`);
  if (lines.length === 3 && lines[0] === "No user-facing changes.") return;

  const blocks = fromMarkdown(lines.join("\n")).children;
  const footer = blocks.pop();
  if (footer?.type !== "paragraph" || footer.position.start.line !== lines.length) throw new Error("Expected a standalone comparison link");
  if (!blocks.length) throw new Error("Missing release summary");
  let last = -1;
  for (let i = 0; i < blocks.length; i += 2) {
    const heading = blocks[i];
    const start = heading.position.start.line;
    const category = categories.findIndex((name) => lines[start - 1] === `## ${name}`);
    if (heading.type !== "heading" || category <= last) throw new Error(`Expected an ordered release category at line ${start}`);
    last = category;
    const list = blocks[i + 1];
    if (lines[start] !== "" || list?.type !== "list" || list.ordered)
      throw new Error(`Expected a blank line and bullets after ${categories[last]}`);
    for (const item of list.children) {
      const line = item.position.start.line;
      if (!/^- \S/.test(lines[line - 1]) || !item.children.length || item.children.some((block) => block.type !== "paragraph")) {
        throw new Error(`Expected a text entry starting with '- ' at line ${line}`);
      }
    }
  }
}

if (import.meta.main) {
  const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
  const tag = JSON.parse(git("show", "HEAD:manifest.json")).version;
  const base = git("rev-parse", "origin/main");
  if (git("show", "-s", "--format=%P", "HEAD") !== base || git("show", "-s", "--format=%s", "HEAD") !== `chore(release): ${tag}`) {
    throw new Error(`Expected one chore(release): ${tag} commit directly on fetched origin/main`);
  }
  const { homepage } = JSON.parse(git("show", "HEAD:package.json"));
  validateNotes(readFileSync(0, "utf8"), new URL(homepage).pathname.slice(1), git("describe", "--tags", "--abbrev=0", base), tag);
}
