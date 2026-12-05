import { mkdir, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export async function writeReport(file, report) {
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, `${JSON.stringify(report, null, 2)}\n`);
  console.log(file);
}
