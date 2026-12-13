import { statSync } from "node:fs";
import validateLinks from "remark-validate-links";
import { visit } from "unist-util-visit";
import pkg from "../../package.json" with { type: "json" };

function validateCommands() {
  return (tree, file) => {
    visit(tree, ["inlineCode", "code"], (node) => {
      if (node.type === "code" && !["sh", "bash", "shell"].includes(node.lang)) return;
      for (const line of node.value.split("\n")) {
        const script = line.match(/^\s*npm\s+run\s+(\w[\w:.-]*)(?:\s|$)/)?.[1];
        if (script && !Object.hasOwn(pkg.scripts, script))
          file.message(`Unknown npm script "${script}". Use a script listed in package.json.`, node);
        const path = line.match(/^\s*(?:node|bash|sh)\s+((?:\.\/)?scripts\/(?:[\w-]+\/)*[\w.-]+)(?:\s|$)/)?.[1];
        if (path && !statSync(new URL(`../../${path}`, import.meta.url), { throwIfNoEntry: false })?.isFile())
          file.message(`Cannot run "${path}". Point the command to an existing script file.`, node);
      }
    });
  };
}

export default { plugins: [[validateLinks, { repository: false }], validateCommands] };
