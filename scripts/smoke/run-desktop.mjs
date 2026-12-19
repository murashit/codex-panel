import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { cp, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { connect, targets, until, diagnose, beginDiagnostics } from "./desktop-driver.mjs";
import { assistantMessage, startModelFixture } from "./model-fixture.mts";

const profile = "/tmp/profile";
const home = "/tmp/codex-fixture";
const plugin = "/tmp/Vault/.obsidian/plugins/codex-panel";

function writeSettings() {
  return writeFile(plugin + "/data.json", JSON.stringify({ scrollThreadFromComposerEdges: true }));
}

export async function resetProfile() {
  const old = home + "-previous";
  await rm(old, { recursive: true, force: true });
  await rename(home, old);
  await mkdir(home);
  await writeSettings();
  await cp(old + "/config.toml", home + "/config.toml");
}

export async function useObsidian({ vault }, use) {
  if (vault !== "/tmp/Vault") throw Error("Run via npm run test:desktop in the isolated container");
  const plugins = `${vault}/.obsidian`;
  await mkdir(process.env.HOME, { recursive: true });
  await mkdir(process.env.XDG_RUNTIME_DIR, { mode: 0o700, recursive: true });
  await mkdir(profile, { recursive: true });
  await cp("/opt/panel", plugin, { recursive: true });
  await writeSettings();
  await writeFile(`${plugins}/community-plugins.json`, JSON.stringify(["codex-panel"]));
  await writeFile(
    `${profile}/obsidian.json`,
    JSON.stringify({ vaults: { "123456789abcdeff": { path: vault, ts: Date.now(), open: true } }, updateDisabled: true }),
  );

  const model = await defaultModel();
  const session = { used: false, restart };
  let app;
  async function start() {
    app = await runDesktop(model.env);
    session.source = await openPanelVault();
  }
  async function restart() {
    await saveCoverage(session.source, "");
    const browser = await connect(await (await fetch(process.env.PANEL_CDP + "/json/version")).json());
    try {
      browser.requestQuitWithoutWaitingForReply();
      await until(() => app.exitCode !== null || app.signalCode !== null);
      if (app.exitCode !== 0) throw Error("Obsidian did not exit cleanly");
    } finally {
      browser.close();
      session.source.close();
    }
    await start();
  }
  try {
    beginDiagnostics("startup");
    await start();
    await use(session);
    await saveCoverage(session.source, "-restart");
  } finally {
    session.source?.close();
    app?.kill();
    await model.close();
  }
}

async function openPanelVault() {
  const page = await until(async () => (await targets()).find((t) => t.type === "page" && t.url.startsWith("app://obsidian.md/")));
  const source = await connect(page);
  try {
    await verifyVault(source);
    return source;
  } catch (error) {
    await diagnose(source);
    source.close();
    throw error;
  }
}

async function verifyVault(source) {
  await until(() => source.evaluate("window.app?.workspace?.layoutReady"));
  assert.equal(await source.evaluate("app.vault.adapter.getBasePath()"), process.env.PANEL_VAULT);
  let trustClicked = false;
  await until(async () => {
    if (await source.evaluate('Boolean(app.commands.commands["codex-panel:open-panel"])')) return true;
    if (!trustClicked) {
      trustClicked = await source.evaluate(`(() => {
        const trust = [...document.querySelectorAll("button:enabled")].find(el => el.textContent.trim() === "Trust author and enable plugins");
        trust?.click();
        return Boolean(trust);
      })()`);
    }
    return false;
  });
}

async function saveCoverage(source, suffix) {
  if (!process.env.PANEL_COVERAGE_FILE) return;
  const coverage = await source.evaluate("globalThis.__panelCoverage");
  assert.ok(coverage && Object.keys(coverage).length, "Missing instrumented Panel coverage");
  await writeFile(process.env.PANEL_COVERAGE_FILE + suffix + ".json", JSON.stringify(coverage));
}

function defaultModel() {
  return startModelFixture(home, (body) => {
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

async function runDesktop(modelEnv) {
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
    await once(app, "spawn");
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
    return app;
  } catch (error) {
    app.kill();
    throw error;
  }
}
