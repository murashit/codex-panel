import { spawn, spawnSync } from "node:child_process";
import { cp, mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect, targets, until } from "./desktop.mjs";

const vault = "/tmp/Vault";
const profile = "/tmp/profile";
const plugins = `${vault}/.obsidian`;
await mkdir(process.env.HOME, { recursive: true });
await mkdir(process.env.XDG_RUNTIME_DIR, { mode: 0o700 });
await mkdir(profile);
await mkdir(plugins, { recursive: true });
await cp("/opt/panel", `${plugins}/plugins/codex-panel`, { recursive: true });
await writeFile(`${plugins}/plugins/codex-panel/data.json`, JSON.stringify({ scrollThreadFromComposerEdges: true }));
await writeFile(`${plugins}/community-plugins.json`, JSON.stringify(["codex-panel"]));
await writeFile(
  `${profile}/obsidian.json`,
  JSON.stringify({ vaults: { "123456789abcdeff": { path: vault, ts: Date.now(), open: true } }, updateDisabled: true }),
);
const app = spawn(
  "/opt/obsidian/obsidian",
  [
    "--no-sandbox",
    "--disable-gpu",
    "--ozone-platform=x11",
    "--enable-logging=stderr",
    `--user-data-dir=${profile}`,
    "--remote-debugging-port=0",
    "--remote-debugging-address=127.0.0.1",
  ],
  { stdio: "inherit" },
);
try {
  const port = await until(async () => {
    if (app.exitCode !== null || app.signalCode) throw Error("Obsidian exited during startup");
    try {
      return Number((await readFile(`${profile}/DevToolsActivePort`, "utf8")).split("\n")[0]);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
  });
  const listeners = (await readFile("/proc/net/tcp", "utf8"))
    .split("\n")
    .map((line) => line.trim().split(/\s+/))
    .filter((row) => row[3] === "0A" && parseInt(row[1].split(":")[1], 16) === port);
  if (listeners.length !== 1 || !listeners[0][1].startsWith("0100007F:")) throw Error("Expected loopback debug port");
  process.env.PANEL_CDP = `http://127.0.0.1:${port}`;
  process.env.PANEL_VAULT = vault;
  const check = spawnSync(process.execPath, [process.argv[2] ?? join(import.meta.dirname, "desktop.mjs")], {
    stdio: "inherit",
    timeout: 100000,
  });
  if (check.status !== 0) {
    process.exitCode = check.status ?? 1;
    if (check.error) console.error(check.error);
    try {
      const page = (await targets()).find((page) => page.type === "page" && page.url.startsWith("app://obsidian.md/"));
      if (page) {
        const socket = await connect(page);
        try {
          const screenshot = await socket.call("Page.captureScreenshot", {});
          await writeFile("/tmp/obsidian.png", Buffer.from(screenshot.data, "base64"));
        } finally {
          socket.close();
        }
      }
    } catch (error) {
      console.error("Failed to capture Obsidian screenshot", error);
    }
  }
} finally {
  app.kill();
}
