import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { connect, targets, until } from "./desktop-driver.mjs";
import { assistantMessage, startModelFixture } from "./model-fixture.mts";

const vault = "/tmp/Vault";
const profile = "/tmp/profile";
const plugins = `${vault}/.obsidian`;
await mkdir(process.env.HOME, { recursive: true });
await mkdir(process.env.XDG_RUNTIME_DIR, { mode: 0o700 });
await mkdir(profile);
await mkdir(plugins, { recursive: true });
const minimal = process.env.PANEL_THEME === "Minimal";
if (minimal) await cp("/opt/Minimal", `${plugins}/themes/Minimal`, { recursive: true });
await writeFile(
  `${plugins}/appearance.json`,
  JSON.stringify({
    theme: process.env.PANEL_MODE === "light" ? "moonstone" : "obsidian",
    cssTheme: minimal ? "Minimal" : "",
  }),
);
await cp("/opt/panel", `${plugins}/plugins/codex-panel`, { recursive: true });
await writeFile(`${plugins}/plugins/codex-panel/data.json`, JSON.stringify({ scrollThreadFromComposerEdges: true }));
await writeFile(`${plugins}/community-plugins.json`, JSON.stringify(["codex-panel"]));
await writeFile(
  `${profile}/obsidian.json`,
  JSON.stringify({ vaults: { "123456789abcdeff": { path: vault, ts: Date.now(), open: true } }, updateDisabled: true }),
);
const probe = process.argv[2] ?? join(import.meta.dirname, "desktop.mjs");
const scenario = process.env.PANEL_SCENARIO ?? "all";
if (!["all", "settings", "composer", "navigation", "popout", "archive"].includes(scenario)) throw Error("Unknown scenario " + scenario);
const restart = !process.argv[2] && (scenario === "all" || scenario === "settings");
const fixture = await defaultModel();
try {
  if ((await runDesktop([], restart, fixture?.env)) && restart) await runDesktop(["--after-restart"], false, fixture?.env);
} finally {
  await fixture?.close();
}

function defaultModel() {
  if (process.argv[2] || scenario === "settings") return;
  return startModelFixture("/tmp/codex-fixture", (body) => {
    const request = JSON.stringify(body.input?.findLast((item) => item.role === "user") ?? "");
    if (request.includes("Desktop smoke interrupt this response")) return null;
    if (body.text?.format?.schema) {
      const rewrite = JSON.stringify(body.text.format.schema).includes('"replacementText"');
      return assistantMessage(JSON.stringify(rewrite ? { replacementText: "updated passage" } : { title: "Desktop smoke conversation" }));
    }
    if (request.includes("Desktop smoke continuation")) {
      const history = JSON.stringify(body.input);
      return assistantMessage(
        history.includes("Desktop smoke conversation") && history.includes("The desktop fixture is ready.")
          ? "Continued the restored conversation.\n\n[[Reply target|Open the reply note]]"
          : "The previous conversation is missing.",
      );
    }
    return assistantMessage("The desktop fixture is ready.");
  });
}

async function runDesktop(args, restart, modelEnv) {
  await rm(`${profile}/DevToolsActivePort`, { force: true });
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
    { stdio: "inherit", env: { ...process.env, ...modelEnv } },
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
    const check = spawn(process.execPath, [probe, ...args], { stdio: "inherit" });
    const deadline = setTimeout(() => check.kill("SIGKILL"), 100000);
    let status, signal;
    try {
      [status, signal] = await once(check, "exit");
    } finally {
      clearTimeout(deadline);
    }
    if (status === 0) {
      if (restart) {
        const browser = await connect(await (await fetch(`${process.env.PANEL_CDP}/json/version`)).json());
        try {
          browser.requestQuitWithoutWaitingForReply();
          await until(() => app.exitCode !== null || app.signalCode !== null);
          if (app.exitCode !== 0) throw Error(`Obsidian did not exit cleanly: ${app.exitCode ?? app.signalCode}`);
        } finally {
          browser.close();
        }
      }
      return true;
    }
    process.exitCode = status ?? 1;
    if (signal) console.error("Desktop probe exited with", signal);
    try {
      const page = (await targets()).find((page) => page.type === "page" && page.url.startsWith("app://obsidian.md/"));
      if (page) {
        const socket = await connect(page);
        try {
          const screenshot = await socket.call("Page.captureScreenshot", {});
          await writeFile("/tmp/obsidian.png", Buffer.from(screenshot.data, "base64"), { flag: "r+" });
        } finally {
          socket.close();
        }
      }
    } catch (error) {
      console.error("Failed to capture Obsidian screenshot", error);
    }
    return false;
  } finally {
    app.kill();
  }
}
