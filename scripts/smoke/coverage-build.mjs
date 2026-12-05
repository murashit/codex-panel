import { readFile } from "node:fs/promises";
import path from "node:path";
import esbuild from "esbuild";
import instrument from "istanbul-lib-instrument";

export const coveragePlugin = {
  name: "panel-coverage",
  setup(build) {
    build.onLoad({ filter: /[/\\]src[/\\].*\.tsx?$/ }, async ({ path: filename }) => {
      const relative = path.relative(process.cwd(), filename).split(path.sep).join("/");
      if (!relative.startsWith("src/") || relative.startsWith("src/generated/")) return;
      const loader = filename.endsWith(".tsx") ? "tsx" : "ts";
      const compiled = await esbuild.transform(await readFile(filename, "utf8"), {
        loader,
        sourcefile: path.basename(relative),
        sourcemap: "external",
        jsx: "automatic",
        jsxImportSource: "preact",
        target: "es2022",
      });
      const instrumenter = instrument.createInstrumenter({ esModules: true, coverageVariable: "__panelCoverage" });
      return { contents: instrumenter.instrumentSync(compiled.code, relative, JSON.parse(compiled.map)), loader: "js" };
    });
  },
};
